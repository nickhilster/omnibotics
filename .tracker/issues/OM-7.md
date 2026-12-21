---
id: OM-7
title: "Theme discoverability: surface Light / Dark / System in Settings"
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
createdAt: "2026-12-21T20:51:21.547Z"
updatedAt: "2026-12-21T22:30:16.514Z"
startedAt: null
completedAt: "2026-12-21T22:30:16.514Z"
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

A full light/dark/system theme engine exists and the light theme is fully styled, but the only control was a radio submenu buried near the bottom of the header gear dropdown — effectively undiscoverable (and, before the dropdown scroll fix, sometimes off-screen entirely). Add an Appearance surface in Settings with the Light / Dark / System choice. The theme engine itself needs no work.

## Comments

### CLI — 2026-12-21T22:30:16.315Z
Implemented (commit 07d8466f): Appearance section in the Settings Manager (src/components/SettingsManager/sections/AppearanceSection.tsx), first app-level card, reachable via openSettingsSection('appearance'). Light / Dark / System segmented control wired straight to the existing ThemeProvider — no new theme state. The OM-4 UI scale control sits beside it. The gear-menu theme submenu is untouched and keeps working. Tests: AppearanceSection 4/4 green.
