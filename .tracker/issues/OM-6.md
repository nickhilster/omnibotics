---
id: OM-6
title: "Rename depth decision: binary + package name migration"
status: Todo
statusType: unstarted
priority: medium
labels: [decision]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:21.355Z"
updatedAt: "2026-12-23T15:56:45.566Z"
startedAt: null
completedAt: null
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

The Cargo binary/package name (claude-code-history-viewer, which also drives the .deb package name) and the bundle identifier (com.claude.history-viewer) still carry the pre-rename name. Renaming the bundle identifier moves the app-data directory / WebView profile and would orphan existing users settings, so this needs a migration plan (data-dir carry-over or dual-read) plus an explicit decision from Nik before any change. The fork release identity ticket feeds from this decision.

## Comments

### CLI — 2026-12-21T22:30:23.207Z
Decision taken for the fork line (2026-12-21, commit b36c9b66): the fork takes its OWN bundle identifier — app.teambotics.omnilogue-fork (was com.claude.history-viewer) — so fork builds install alongside upstream installs with a separate data dir/WebView profile and never share or clobber upstream state. The upstream-compatibility question (whether the fork should ever migrate upstream users' data) stays open and is NOT answered by this change. Still open on this ticket: the binary/package name (claude-code-history-viewer) is unchanged, so the .deb package name still derives from it; renaming the binary remains a separate migration decision.

### CLI — 2026-12-23T15:56:45.566Z
Rebrand boundary confirmed by the Omnibotics rename (Nik 2026-12-23, commit 04c1ea39): the DISPLAY layer is fully renamed (productName, in-app name, installer/Start Menu naming -> 'Omnibotics'), while the identity layer is deliberately untouched — bundle identifier stays app.teambotics.omnilogue-fork (data dir / WebView profile / settings continuity across the rename), and the Cargo binary/package name stays claude-code-history-viewer (so the .deb package name is unchanged). The binary/package rename remains this ticket's open item and still needs its own migration decision; the display rename neither needs nor performs it.
