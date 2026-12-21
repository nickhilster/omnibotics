---
id: OM-3
title: "Bug: Scan on Windows fails to detect Claude Code"
status: Todo
statusType: unstarted
priority: high
labels: [bug]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:20.750Z"
updatedAt: "2026-12-21T20:51:20.750Z"
startedAt: null
completedAt: null
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

On zen-nik (Windows), the Scan button ran and did not find Claude Code, even though Claude Code is installed and heavily used on that machine. Investigate the Windows detection paths (install locations, PATH resolution, config/session directories) and make detection match a real installed Claude Code. Add a regression check if the codebase has a place for one.
