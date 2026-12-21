---
id: OM-3
title: "Bug: Scan on Windows fails to detect Claude Code"
status: Done
statusType: completed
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
updatedAt: "2026-12-21T22:20:44.478Z"
startedAt: null
completedAt: "2026-12-21T22:20:44.478Z"
canceledAt: null
linearUrl: null
gitBranchName: null
---

## Description

On zen-nik (Windows), the Scan button ran and did not find Claude Code, even though Claude Code is installed and heavily used on that machine. Investigate the Windows detection paths (install locations, PATH resolution, config/session directories) and make detection match a real installed Claude Code. Add a regression check if the codebase has a place for one.

## Comments

### CLI — 2026-12-21T22:20:44.266Z
Step 0 machine check (zenbook-win, read-only SSH, 2026-12-21): CLAUDE_CONFIG_DIR is NOT set (user + machine + process env all empty) — the hypothesized mechanism does not explain this machine. Actual state: claude.exe IS installed (C:\Users\nick_\.local\bin\claude.exe), ~/.claude exists with real Claude state (settings.json, cache/changelog.md, a .claude.json backup, empty sessions/ and state/ dirs) but NO projects/ dir and zero .jsonl transcripts; ~/.claude.json is 483 bytes (no project history). Codex on the same machine has ~/.codex/sessions with 18 rollouts — the providers Nik saw in the sidebar were Codex's. Root cause: providers::claude::detect() required ~/.claude/projects specifically, so an installed, launched Claude Code with no stored session yet reported 'not found'. Fix (commit 018c24c6): detection resolves CLAUDE_CONFIG_DIR first like CODEX_HOME/GEMINI_HOME already did (existing dir, ~ expanded, relative ignored; scanner already honoured it, the provider detector did not), get_base_path uses the same resolution, and availability now means the config dir holds Claude state — projects/ OR settings.json. 8/8 module tests pass (env set/unset x projects/settings/empty/missing, stale + relative env fallback). commands::project 29/29 and commands::session 375/375 (single-threaded; the session rename tests flake in parallel from a pre-existing SandboxHome env race, unrelated code path).
