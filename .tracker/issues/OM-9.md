---
id: OM-9
title: "Agent-discoverable install: llms.txt, winget, terminal route for the desktop app"
status: Todo
statusType: unstarted
priority: medium
labels: [distribution]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:21.948Z"
updatedAt: "2026-12-21T20:51:21.948Z"
startedAt: null
completedAt: null
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

For a product whose audience runs agents, the install surface is human-only. Exists today: Homebrew cask for the macOS desktop app, a curl|sh one-liner that installs only the server build, Flatpak for Linux, and a human downloads page. Missing: any llms.txt or agent-readable install doc, winget/scoop/chocolatey manifests, and any terminal route to the Windows desktop app — an agent on Windows must fetch the NSIS installer from GitHub Releases by hand. Build the agent surface: llms.txt with machine-executable install recipes per platform, a winget manifest, and a documented terminal install for the desktop app.
