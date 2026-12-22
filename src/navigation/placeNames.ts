/**
 * Place names: one name per place (plan F4a, D17; audit G-MC2, V-GS1).
 *
 * Every surface that names a place reads its key from here: the sidebar
 * Library rows and rail, the header's view tabs, the content title and tab
 * titles (`VIEW_REGISTRY`), the palette's "Open …" commands and the phone tab
 * bar. A place reached at another scope keeps the same noun with the scope
 * after it ("Analytics" / "Analytics · All projects") instead of a second
 * name ("Global Statistics" vs "Global Overview").
 *
 * A place has its one name on the phone too. A long name ("Analytics · All
 * projects") is the tab bar's layout problem (the label may wrap to two
 * lines), never a reason for a shorter second name.
 */
import type { View } from "./place";

/**
 * Views that have no table name yet, and why. Every view is either here or in
 * `PLACE_NAMES` (`placeNames.invariant.test.tsx`).
 */
export const UNNAMED_VIEWS = {
  empty: "Not a place: the start screen asks the user to pick a session.",
} as const satisfies Partial<Record<View, string>>;

type NamedView = Exclude<View, keyof typeof UNNAMED_VIEWS>;

export const PLACE_NAMES = {
  conversation: "common.place.messages",
  analytics: "common.place.analytics",
  globalStats: "common.place.analyticsAllProjects",
  edits: "common.place.edits",
  /**
   * Parent decision (F4a): the full name everywhere, the phone tab included:
   * "Session board" / "세션 보드" / "セッションボード" / "会话面板" / "會話面板".
   */
  board: "common.place.board",
  archive: "common.place.archive",
  /**
   * Fork decision (OM-19, 2026-12-22) superseding the upstream owner
   * decision of 2026-10-17: the settings place is the app's own "Settings"
   * on every surface. The view now holds the app-level settings (Appearance,
   * Providers, resume arguments) with provider settings scoped under it;
   * Claude Code's editor is one provider page inside it, titled by
   * `CLAUDE_PROVIDER_SETTINGS_KEY` below. Not the app preferences gear
   * ("Settings…"), which remains a quick menu, not a place.
   */
  settingsManager: "common.place.settings",
} as const satisfies Record<NamedView, string>;

/**
 * The Claude Code provider settings page inside Settings (OM-19): the
 * settings.json editor and the Claude-only sections (custom directories,
 * claude.ai exports, WSL) live there, titled with Claude's own name — the
 * name the settings place itself carried before the fork's IA inversion.
 */
export const CLAUDE_PROVIDER_SETTINGS_KEY = "common.place.claudeCodeSettings" as const;

export type PlaceNameKey = (typeof PLACE_NAMES)[NamedView];

/** The i18n key of a place's one name. */
export const placeNameKey = <V extends NamedView>(view: V): (typeof PLACE_NAMES)[V] => PLACE_NAMES[view];
