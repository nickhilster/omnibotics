---
id: OM-1
title: "De-Claude-first the app: provider-neutral shell (UI first)"
status: In Progress
statusType: started
priority: high
labels: [epic, ui]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:20.285Z"
updatedAt: "2026-12-22T17:07:00.845Z"
startedAt: "2026-12-22T16:38:39.162Z"
completedAt: null
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

Epic. The app still behaves and presents as a Claude tool with other providers bolted on: the core normalized model is named ClaudeSession, the only settings/MCP editor is Claude-only, and navigation/defaults are Claude-first. Strip the Claude-first behaviour and framing so every supported provider gets equal, clear choices in a provider-neutral shell. This round is UI first: navigation, settings surfaces, naming and defaults a user sees. Inherited constraints stay: read-only SQLite access, allowlisted resume commands, trash-first deletes, path confinement.

## Comments

### CLI — 2026-12-22T16:38:38.837Z
## Phase A audit — remaining Claude-first surfaces (2026-12-22, code-verified)

Nik's fork test drive confirmed OM-2/OM-4/OM-7 work, but de-Clauding is not complete. Inventory of what is still Claude-first:

**Settings information architecture**
- The settings view (`settingsManager`) is named "Claude Code Settings" on every surface — sidebar Library row, collapsed rail, header tab, page title, ⌘K palette, phone tab bar — via `PLACE_NAMES.settingsManager = common.place.claudeCodeSettings`, pinned by an upstream owner decision (2026-10-17) in `placeNames.invariant.test.tsx`. The app has no "Settings" home of its own.
- Inside `UnifiedSettingsManager`, the app-level cards (Appearance, Providers) were stacked ON TOP of the Claude Code settings.json editor (scope sidebar + editor pane). The page's toolbar (Settings Diagnostics, Refresh) and the `SettingsScopeLine` ("Editing: User ~/.claude/settings.json") describe the Claude editor, yet head the whole page.
- Claude-only sections sit at app level in the same stack: Custom Claude Directories, Claude.ai Exports, WSL (Claude scan source). Session Resume Arguments is genuinely multi-provider (per-CLI args) and stays app-level.

**Provider scan/choose discoverability**
- The Providers surface exists only inside that settings page (plus a gear-menu link). In the main browsing UI there is no persistent Providers entry: the project tree offers discovery only inside the filter dropdown (`ProjectListMenu` → "Find other providers"), the folder selector, and the no-projects empty state. Once projects are added, none of those paths surface — Nik could not find scan/choose at all in the main UI.

**Startup defaults**
- `DEFAULT_PROVIDER_ID = "claude"` (`src/utils/providers.ts`) seeds `activeProviders`, and is the fallback in `detectProviders`, `ProjectTree.selectableProviderIds`, `metadataSlice.removeClaudeAiExport`, and `SessionResumeSection` ("Default fallback to Claude Code").
- `initializeApp` never runs the broad detector (upstream design: "Provider discovery is intentionally not part of startup"). Startup resolves the Claude folder (`get_claude_folder_path` / saved `claudePath`) and gates the whole app on it: with no Claude folder and no previously-discovered provider, startup throws `CLAUDE_FOLDER_NOT_FOUND` into a Claude folder picker — even if Codex/OpenCode data is sitting on the machine. Other providers restore only from persisted `discoveredProviderIds` (i.e. only if the user once found the buried discovery action).
- No persisted last-used provider exists in `UserSettings` (TS + Rust mirror each other: `discoveredProviderIds`, `disabledProviderIds`, no last-used field).

**Global copy (en locale)**
- Empty state: until a discovery has run, the no-projects screen is Claude-only copy (`session.noProjects.claudeTitle/claudeDescription/claudeHint`: "Other assistants … are searched only when you ask"), and even the neutral branch renders the Claude path in a code block under "Claude Code history is read from:" (`session.noProjects.description`).
- The app-preferences gear menu's first item is the Claude folder action (`common.settings.changeFolder` → folder picker for the Claude data folder) — a Claude-specific tool presented as the top app preference.
- Genuinely Claude-specific copy that stays: the Claude settings editor's own strings (model/language descriptions), the folder picker's copy, `session.boardNotSupported` (the board really is Claude-only), the Archive's "(Claude only)" label.

**Deliberately out of scope for this pass**
- Internal naming: the normalized model is still `ClaudeSession` / `ClaudeProject`, backend commands like `get_claude_folder_path`, and the `claudePath` state field. Renaming the core model is a separate, riskier refactor (OM-6 territory), not a UI-first change.

Sub-tickets: OM-19 (settings IA), OM-20 (scan/choose discoverability), OM-21 (startup neutrality), OM-22 (global copy).

### CLI — 2026-12-22T17:07:00.845Z
Phase B landed 2026-12-22 (local commits on feat/human-layer, nothing pushed): OM-19 settings IA inversion (422f0b0d) — settings place renamed to 'Settings' in all 5 locales, area switch splits app Settings (Appearance, Providers, Session Resume) from the Claude Code provider page (editor, scope line, Custom Claude Directories, claude.ai Exports, WSL), Claude row in Providers deep-links to it. OM-20 provider discoverability (64c5ab7c) — always-visible Providers button in the Projects header (enabled+detected count) and collapsed rail opening ProvidersDialog from any state; Scan/Re-scan label is state-aware; toggles grouped under a plain choose heading. OM-21 startup neutrality (a81fef77) — persisted lastUsedProviderId (TS + Rust mirror), detection/restore lead with it and fall back to it instead of Claude; initializeApp probes other providers once when there is no Claude folder and nothing configured, so the Claude folder picker gates only machines with no provider data at all. OM-22 copy pass (87b9da60) — neutral post-discovery empty state (no Claude path presented as the history source, hint points to Providers), Providers leads the gear menu ahead of Claude's Change Folder. Verification: frontend build (tsc + vite) green; 218 vitest tests across settings/providers/project-tree/startup/invariants green; cargo metadata module tests 17/17. Deliberately left for later: internal ClaudeSession/ClaudeProject naming and get_claude_folder_path/claudePath state (OM-6 territory); getProviderId's missing-provider-means-Claude data convention (backend leaves provider unset on Claude projects); SessionResumeSection's Claude editor fallback. OM-1 stays In Progress: the remaining de-Claude depth is the internal naming pass and any surfaces found in the next test drive.
