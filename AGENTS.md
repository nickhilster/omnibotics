# AGENTS.md — TeamBotics fork of Omnilogue

This repository is the **TeamBotics fork** of [jhlee0409/omnilogue](https://github.com/jhlee0409/omnilogue) (MIT; upstream branding and credit stay intact). Upstream's own contributor guidance lives in `CLAUDE.md` and remains authoritative for the inherited codebase — this file only adds the fork's local routing.

## Routing

- TeamBotics is the global front door: for company rules, capability discovery, and estate questions, start from the Teambotics repository and consult Hangar before proposing new tooling.
- This file is the local entry point; repo-specific facts below outrank memory or summaries.
- Init adoption is reconcilable, not one-time: before substantial work, check current Teambotics/Hangar state for newly applicable or superseded capabilities.

## Fork state

- Product layer work happens on `feat/human-layer`; see `LAYER-PLAN.md` (local planning doc) for the build order.
- Upstream sync goes through a `sync/upstream` staging branch, never straight into the layer branch.
- **Nothing is posted upstream (issue, PR, or comment) without Nik's explicit go for that specific item.** Nothing is pushed without his word.
- Upstream's safety posture is a hard constraint: read-only SQLite access, allowlisted resume commands, trash-first deletes, path confinement.

## Work tracking

- TrackerBuddy (`.tracker/`) is the repo-local tracker — adopted 2026-12-21 via `trackerbuddy adopt --apply`, doctor PASS. Work items live there (prefix `OM`); do not hand-edit tracker records — use the `trackerbuddy` CLI (declared as a devDependency), and treat `.tracker/board.html` as generated.

## Verification

- Frontend: `pnpm build` (runs `tsc -b && vite build`), `pnpm test` (vitest), `pnpm lint`.
- Package manager is pnpm (see `CLAUDE.md`).
