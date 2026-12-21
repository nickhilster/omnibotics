---
id: OM-1
title: "De-Claude-first the app: provider-neutral shell (UI first)"
status: Todo
statusType: unstarted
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
updatedAt: "2026-12-21T20:51:20.285Z"
startedAt: null
completedAt: null
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

Epic. The app still behaves and presents as a Claude tool with other providers bolted on: the core normalized model is named ClaudeSession, the only settings/MCP editor is Claude-only, and navigation/defaults are Claude-first. Strip the Claude-first behaviour and framing so every supported provider gets equal, clear choices in a provider-neutral shell. This round is UI first: navigation, settings surfaces, naming and defaults a user sees. Inherited constraints stay: read-only SQLite access, allowlisted resume commands, trash-first deletes, path confinement.
