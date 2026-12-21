---
id: OM-8
title: Dropdown menus don't scroll (settings options off-screen)
status: Done
statusType: completed
priority: high
labels: [bug, ui]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:21.738Z"
updatedAt: "2026-12-21T20:51:34.877Z"
startedAt: null
completedAt: "2026-12-21T20:51:34.877Z"
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

DONE — commit 3afaa378. The shared dropdown primitives styled menus overflow-hidden with no max-height, so any menu taller than the window (the header gear menu stacks 8+ groups; the app minimum height is 400px) rendered its lower items off-screen with no scroll path. Both primitives now cap at the Radix available-height variable and scroll internally. This bug is also why the Theme control was unreachable.

## Comments

### CLI — 2026-12-21T20:51:34.647Z
Completed on feat/human-layer in commit 3afaa378 (Cap dropdown menu height at the available viewport and scroll). Frontend build and targeted tests verified at the time of the fix.
