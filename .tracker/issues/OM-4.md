---
id: OM-4
title: "UI scale: default density assumes a 4K display"
status: Done
statusType: completed
priority: medium
labels: [ui]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:20.954Z"
updatedAt: "2026-12-21T22:30:16.104Z"
startedAt: null
completedAt: "2026-12-21T22:30:16.104Z"
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

On the Zenbook display the UI rendered so small that Nik had to zoom far out to see the actual interface; the default density appears tuned for a 4K developer monitor. Add a UI zoom / scale setting, respect OS display scaling, and choose a default that is readable at 1080p-class resolutions without manual adjustment.

## Comments

### CLI — 2026-12-21T22:30:15.850Z
Implemented (commit f5a11147): persisted UI scale setting (uiScale, 80–150% in 10% steps) in the settings slice, saved via settingsSync like fontScale and synced across windows. Applied through the webview zoom — ZoomController.setLevel added to src/commands/zoom.ts; useAppInitialization seeds it at startup and re-applies live on change (desktop only). The existing View-menu / Ctrl-Cmd +/-/0 zoom steps now continue from the seeded level. Control lives in the new Appearance section (OM-7). Tests: zoom controller setLevel (4 new), settingsSlice uiScale (4 new) — green.
