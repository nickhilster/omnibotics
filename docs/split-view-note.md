# Split view (OM-43) — architecture note

Design of record for the split-view implementation. Written from the code as
of Phase B (`a192196d`), before any implementation.

## How places work today

- **Place** (`src/navigation/place.ts`): the one answer to "where is the
  user?" — a `View` plus the project/session context it keeps.
  `selectPlace` (navigationSlice) joins the store's `view`,
  `selectedProject`, `selectedSession` and `analyticsTab`.
- **VIEW_REGISTRY** (`src/layouts/shell/viewRegistry.ts`): one entry per
  `View` — the screen component, its frame, icon, title key and content
  header. `AppLayout` picks the screen via `screenOf(computed)` and renders
  exactly **one** entry in the shell's single view panel
  (`ShellLayout`'s `main` slot).
- **Tabs** (`src/navigation/documents.ts`, `tabs.ts`, `documentSlice`):
  a tab is a `TabDocument` — a place snapshot plus its own subagent stack,
  scroll anchor, target and **its own back/forward history**
  (`TabDocument.history`). There is **one live store** (plan §3): the
  active tab *is* the live store. `activateTab` saves the outgoing tab from
  the live store (`documentFromLive`), then rehydrates the incoming tab
  through `navigate`. Non-active tabs exist only as snapshots.
  `openInNewTab` always creates the new tab right after the active one and
  makes it active (Phase B finding).
- **Place history**: the live store's `placeHistory` belongs to the active
  tab (`stateScope.ts`: `document` scope). It is saved into
  `TabDocument.history` on switch and restored on activation. Back/forward
  therefore already works per tab — through the single live store.
- **Tab strip** (`src/layouts/shell/TabStrip.tsx`): rendered only at `md`
  and up (`hidden md:flex`; `AppLayout` passes it only when `!isMobile`).
  The phone's tab affordance is `MobileTabsButton` + the `BottomTabBar`
  (`src/components/mobile/BottomTabBar.tsx`), whose selected tab is
  `activeMobileTab(place)` — a projection of the single live place.

## The pane model

The single-live-store fact decides the model. A second simultaneously
*live* screen would need a second store, which plan §3 forbids and this
ticket does not fund. So:

- **A pane holds a tab id** (`src/navigation/panes.ts`, pure state;
  `src/layouts/shell/usePaneStore.ts`, a small standalone zustand store —
  deliberately *not* a `FullAppStore` slice, so no `stateScope`
  classification is needed: panes are window layout, not tab state).
  Pane state: `tabIds: string[]` (left→right, no duplicates, max
  `MAX_PANES = 3`), `focusedIndex`, and `widths: number[]` (fractions
  summing to 1).
- **The focused pane is the live one.** Its tab is the store's
  `activeDocumentId`; it renders the real screen (the exact node the shell
  renders today). Every other pane renders its tab's **snapshot**: the
  registry icon and screen title for `doc.view`, the tab label (the same
  `tabLabel` projection the strip uses), project and session names, and
  its saved history depth. That snapshot is exactly what the tab model
  already keeps current — it is refreshed every time the tab is left.
- **Focusing a pane activates its tab** through the existing
  `activateTab` pipeline (save outgoing, rehydrate incoming). Clicking a
  snapshot pane, or its "show live" action, focuses it. Focusing never
  creates or destroys tabs; the tab strip remains the only source of tabs.
- **Per-pane active-tab state** is therefore: each pane names one tab;
  exactly one pane — the focused one — is live at a time. A tab appears in
  at most one pane. When the active tab changes outside the panes (strip
  click, ⌘-tab cycling), focus follows it if it has a pane; otherwise the
  panes are left as they are and the focused pane is the one the user last
  focused (its snapshot shows while the live screen belongs to a tab with
  no pane — the live screen then renders in the focused pane's slot only
  when that pane's tab becomes active again; until then split collapses
  visually to the live single view — see "Layout" below).
- **Place history stays per tab, unchanged.** No pane-level history is
  introduced: back/forward acts on the focused (live) tab's
  `placeHistory`, exactly as today. Snapshot panes display their tab's
  saved history depth but offer no history controls.
- **Invocation.**
  - Tab context menu (new, on the strip) → **"Open in split"**: adds a
    pane to the right of the focused pane showing that tab; if the tab
    already has a pane, it focuses that pane instead. Focus does **not**
    move: the user keeps working in the live pane, the new pane is a
    reference snapshot until clicked. At the 3-pane cap the item is
    **disabled** (with the cap in its label via the existing tabs-limit
    wording pattern) — no silent replacement/eviction.
  - **Split toggle in the tab bar**: turns split on with panes
    `[active tab, next tab]` (or just `[active tab]` when only one tab
    exists), and off again (panes discarded, single view restored).
- **Closing a pane** (its × button) removes it and returns focus to its
  right neighbour, else its left one — the same rule as
  `neighbourAfterClose` for tabs. If the closed pane was the focused/live
  one, its neighbour is activated through `activateTab`. Closing down to
  one pane exits split mode. Closing a pane never closes the tab.
- **Layout**: split renders inside the shell's existing view panel, so
  the header, content header, inspector and status bar keep describing
  the focused (live) place. When split is on but the active tab has no
  pane, the live single view renders as today (no snapshot panes beside
  a screen they don't describe).

## Phone stays single-view

`isMobile` is `useIsMobile()` — `matchMedia("(max-width: 767px)")`
(`src/hooks/useIsMobile.ts`, Tailwind's `md` breakpoint). Both split
invocations live in the tab strip, which phones never render, and
`AppLayout` renders the split layout only when `!isMobile`. Below `md`
the `BottomTabBar` projects the one live place exactly as today; pane
state, if any, is simply not rendered and resumes on a wider window.

## Persistence

Pane widths are **in-memory per window session** (the pane store is not
persisted). The ticket asks for "per window session" remembering: the
repo's persisted homes are cross-session by design — settings via
`saveSetting`/`settings.json` (settingsSlice) and `inspector.v1` in
localStorage (inspectorSlice) both survive restarts and are shared
window preferences, so neither is a natural home for state whose stated
lifetime is one window session. Pane membership and focus are likewise
session-only; a relaunch starts single-view, as a fresh window does
today (issue #656's later-windows rule).

## Density and scale

No special-casing. Panes render inside the app root, under the same
`documentElement`: OM-23 density is the root `density-comfortable` class
toggled by `useAppInitialization`, and UI scale (OM-4) is the webview
zoom plus `--app-font-scale`. Snapshot panes and dividers use the same
Tailwind token classes as the tab strip, so both apply automatically —
verified by rendering the split layout inside the shell, not by adding
pane-level density/scale code.
