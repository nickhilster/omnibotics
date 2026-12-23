/**
 * Split-view panes (OM-43; design of record: `docs/split-view-note.md`).
 *
 * A pane holds a tab id — nothing more. There is one live store and the
 * active tab IS it, so exactly one pane (the focused one, whose tab is the
 * active tab) renders a live screen; the other panes render their tab's
 * snapshot (`TabDocument`). Pane state is window-session layout only: it
 * lives in a standalone store (`layouts/shell/usePaneStore.ts`), never in
 * `tabs.v2` and never persisted.
 *
 * Everything here is pure: the pane-list operations (open, close, focus,
 * cap, divider widths) and the pruning of panes whose tab went away.
 */

/** At most this many panes side by side (OM-43 spec). */
export const MAX_PANES = 3;

/** A pane never gets narrower than this fraction of the split row. */
export const MIN_PANE_FRACTION = 0.15;

export interface PaneState {
  /** Tab ids, left to right. No duplicates; a tab has at most one pane. */
  tabIds: string[];
  /** The pane that is (or was last) live: its tab is the active tab. */
  focusedIndex: number;
  /** Pane widths as fractions of the row, same length as `tabIds`, summing to 1. */
  widths: number[];
}

export const EMPTY_PANES: PaneState = { tabIds: [], focusedIndex: 0, widths: [] };

/** Split is on screen only with at least two panes. */
export const isSplitVisible = (state: PaneState): boolean => state.tabIds.length >= 2;

/** Equal widths for `count` panes. */
export function equalWidths(count: number): number[] {
  return count <= 0 ? [] : Array.from({ length: count }, () => 1 / count);
}

const clampIndex = (index: number, count: number): number =>
  count <= 0 ? 0 : Math.min(count - 1, Math.max(0, index));

/** Renormalize widths to sum to 1, keeping at least the minimum per pane. */
function normalize(widths: number[]): number[] {
  if (widths.length === 0) return [];
  const floored = widths.map((w) => Math.max(MIN_PANE_FRACTION, Number.isFinite(w) ? w : 0));
  const total = floored.reduce((a, b) => a + b, 0);
  return floored.map((w) => w / total);
}

/**
 * "Open in split" for tab `tabId`, from a strip whose active tab is
 * `activeTabId` (the note's decision):
 *
 * - no panes yet: the panes start as `[activeTabId]`, then the rule below;
 * - the tab already has a pane: that pane is focused, nothing is added;
 * - at the cap: nothing changes (the menu item is disabled in this state —
 *   `canOpenInSplit` — so this is only a guard);
 * - otherwise the pane is inserted right of the focused pane. Focus does
 *   not move: the user keeps working in the live pane.
 */
export function openInSplit(state: PaneState, tabId: string, activeTabId: string): PaneState {
  const base = state.tabIds.length > 0 ? state : { tabIds: [activeTabId], focusedIndex: 0, widths: [1] };
  const existing = base.tabIds.indexOf(tabId);
  if (existing !== -1) return { ...base, focusedIndex: existing };
  if (base.tabIds.length >= MAX_PANES) return base;
  if (tabId === activeTabId && base.tabIds.length === 1) return base;
  const at = base.focusedIndex + 1;
  const tabIds = [...base.tabIds.slice(0, at), tabId, ...base.tabIds.slice(at)];
  return { tabIds, focusedIndex: base.focusedIndex, widths: equalWidths(tabIds.length) };
}

/** Whether "Open in split" can add a pane for `tabId` (not at cap, or already shown). */
export function canOpenInSplit(state: PaneState, tabId: string): boolean {
  return state.tabIds.includes(tabId) || state.tabIds.length < MAX_PANES;
}

/**
 * The split toggle: off → on with `[activeTabId, the next tab in strip
 * order]` (or just `[activeTabId]` when it is the only tab); on → off
 * (panes discarded, the single view is restored).
 */
export function toggleSplit(state: PaneState, stripOrder: readonly string[], activeTabId: string): PaneState {
  if (state.tabIds.length > 0) return EMPTY_PANES;
  const next = stripOrder.find((id) => id !== activeTabId);
  const tabIds = next ? [activeTabId, next] : [activeTabId];
  return { tabIds, focusedIndex: 0, widths: equalWidths(tabIds.length) };
}

/** Focus pane `index` (clamped). Its tab becomes the active one — the caller activates it. */
export function focusPane(state: PaneState, index: number): PaneState {
  return { ...state, focusedIndex: clampIndex(index, state.tabIds.length) };
}

/**
 * Close the pane at `index`. Focus returns to its right neighbour, else
 * its left one (the `neighbourAfterClose` rule for tabs). Closing down to
 * one pane exits split mode entirely (the empty state). The tab itself is
 * never closed.
 */
export function closePane(state: PaneState, index: number): PaneState {
  if (index < 0 || index >= state.tabIds.length) return state;
  const tabIds = state.tabIds.filter((_, i) => i !== index);
  if (tabIds.length < 2) return EMPTY_PANES;
  const focusedIndex =
    index < state.focusedIndex
      ? state.focusedIndex - 1
      : Math.min(index, tabIds.length - 1);
  return { tabIds, focusedIndex, widths: equalWidths(tabIds.length) };
}

/**
 * Move the divider after pane `dividerIndex` by `delta` (a fraction of the
 * row; positive widens the left pane). Both neighbours keep at least
 * `MIN_PANE_FRACTION`; the other panes are untouched.
 */
export function resizePane(state: PaneState, dividerIndex: number, delta: number): PaneState {
  const widths = [...state.widths];
  if (dividerIndex < 0 || dividerIndex >= widths.length - 1 || !Number.isFinite(delta)) return state;
  const left = widths[dividerIndex]!;
  const right = widths[dividerIndex + 1]!;
  const pair = left + right;
  const nextLeft = Math.min(pair - MIN_PANE_FRACTION, Math.max(MIN_PANE_FRACTION, left + delta));
  widths[dividerIndex] = nextLeft;
  widths[dividerIndex + 1] = pair - nextLeft;
  return { ...state, widths: normalize(widths) };
}

/** Set one pane's width fraction directly (a drag's absolute position). */
export function setPaneWidth(state: PaneState, dividerIndex: number, leftFraction: number): PaneState {
  if (dividerIndex < 0 || dividerIndex >= state.widths.length - 1) return state;
  return resizePane(state, dividerIndex, leftFraction - state.widths[dividerIndex]!);
}

/**
 * Drop panes whose tab no longer exists (a tab closed from the strip).
 * Focus clamps onto a surviving pane; dropping below two panes keeps the
 * remaining pane listed (the toggle can still turn split off), it just
 * stops rendering as a split.
 */
export function prunePanes(state: PaneState, existingTabIds: ReadonlySet<string>): PaneState {
  if (state.tabIds.every((id) => existingTabIds.has(id))) return state;
  const focusedId = state.tabIds[state.focusedIndex];
  const tabIds = state.tabIds.filter((id) => existingTabIds.has(id));
  if (tabIds.length === 0) return EMPTY_PANES;
  const focusedIndex = focusedId ? Math.max(0, tabIds.indexOf(focusedId)) : clampIndex(state.focusedIndex, tabIds.length);
  return { tabIds, focusedIndex, widths: equalWidths(tabIds.length) };
}
