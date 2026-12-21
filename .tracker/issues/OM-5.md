---
id: OM-5
title: "Branding: Omnilogue display name across app and installers"
status: Done
statusType: completed
priority: medium
labels: [branding]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:21.154Z"
updatedAt: "2026-12-21T20:51:34.390Z"
startedAt: null
completedAt: "2026-12-21T20:51:34.390Z"
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

DONE — commit 97fab080. Upstream renamed the project to Omnilogue at v2.0 but the Tauri productName still presented "Claude Code History Viewer" to users (Windows installer name, Start Menu / app-list entry, macOS bundle name, Linux desktop entry). productName in src-tauri/tauri.conf.json is now "Omnilogue"; the pinning config tests were updated. Bundle identifier and Cargo binary name deliberately unchanged — see the rename-depth ticket.

## Comments

### CLI — 2026-12-21T20:51:34.076Z
Completed on feat/human-layer in commit 97fab080 (Brand the app as Omnilogue in Tauri product name). Frontend build and config tests verified at the time of the fix.
