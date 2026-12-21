---
id: OM-2
title: "Provider management UX: clear add / remove / enable for agents and IDEs"
status: Done
statusType: completed
priority: high
labels: [ui]
assignee: null
createdBy: null
project: Omnilogue (TeamBotics fork)
milestone: null
initiative: null
cycle: null
parent: null
createdAt: "2026-12-21T20:51:20.553Z"
updatedAt: "2026-12-21T22:20:51.312Z"
startedAt: null
completedAt: "2026-12-21T22:20:51.312Z"
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

Adding or removing a coding agent or IDE is hard to find and inconsistent across platforms. On dell-nik (Linux) there was no visible way to add Codex or other providers at all; on zen-nik (Windows) the only affordance was a single Scan button. Design a visible Providers surface: the full list of supported agents/IDEs, detected vs not detected, and per-provider add / remove / enable controls, identical in structure on every platform.

## Comments

### CLI — 2026-12-21T22:20:51.068Z
Shipped (commits 75982c92 backend + ccd05663 frontend). New Providers section in the Settings Manager (app-level card, first in the stack) and a Providers item in the header gear menu (openSettingsSection('providers') + switchToSettings), so it is findable two ways. Lists all 35 providers from PROVIDER_IDS — not just detected ones — each with status Detected / Found, no sessions yet / Not detected and the detected base path. Opening the section with no detection result runs a plain detect_providers; Re-scan runs the existing discoverProviders (persist discovered ids + rescan projects). Enable/disable per provider persists as disabledProviderIds in user settings (Rust UserSettings field added mirroring discoveredProviderIds, roundtrip test included). Wiring is through the existing filtering: setProviderEnabled updates activeProviders, detectProviders and the startup restore keep disabled providers out of it, and ProjectTree excludes disabled providers from selectableProviderIds and hard-excludes them in matchesProviderFilter (even under 'all providers selected'). The slice refuses to switch off the last enabled detected provider. Verification: tsc -b + vite build pass, eslint clean on touched files; vitest — ProvidersSection 4/4, providerSlice 7/7 (incl. 4 new disabled-provider cases), projectSlice scan 80-test batch, GlobalSearchModal 127, UnifiedSettingsManager suites — all green.
