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
updatedAt: "2026-12-21T20:51:21.355Z"
startedAt: null
completedAt: null
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

The Cargo binary/package name (claude-code-history-viewer, which also drives the .deb package name) and the bundle identifier (com.claude.history-viewer) still carry the pre-rename name. Renaming the bundle identifier moves the app-data directory / WebView profile and would orphan existing users settings, so this needs a migration plan (data-dir carry-over or dual-read) plus an explicit decision from Nik before any change. The fork release identity ticket feeds from this decision.
