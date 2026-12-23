# Cross-Provider Session Handoff — Audit & Implementation Spec

Status: DRAFT for Nik's review (2026-12-22). Read-only research output; no code or tracker changes accompany this spec.
Scope: the Omnilogue (TeamBotics Fork) on branch `feat/human-layer` (HEAD `33199730`).

---

## 1. Audit verdict: handoff does not exist today

Verified in the current fork code (not just upstream). A tree-wide search for
handoff/hand-off across `src/` and `src-tauri/src/` returns only unrelated hits
(diff formatting, a provider-internal state sync). Nothing in the session context
menu, the command palette, or the session commands moves a session's *work* from
one provider to another.

### What exists today (the pieces handoff must build on)

| Capability | Where | Notes |
|---|---|---|
| **Resume (same provider only)** | `src-tauri/src/commands/session/resume.rs`; `getResumeCommand` in `src/utils/providers.ts` | Allowlisted terminal launch for 7 command shapes covering 6 tools: `claude --resume`, `codex resume`, `copilot --resume=`, `forge conversation resume`, `kimi -r` / `kimi -S`, `vibe --resume`. Backend validates the exact prefix + session-id charset (`[A-Za-z0-9_-]+`) and an existing absolute cwd before spawning a terminal. This is the fork's only process-launch capability, and it is deliberately narrow. |
| **Copy Resume Command** | Session context menu (`SessionContextMenu.tsx`) | Puts the same-provider resume command on the clipboard. Fail-closed on session-id charset. |
| **Export** | `src/services/export/` (`markdownExporter.ts`, `htmlExporter.ts`, `jsonExporter.ts`); archive JSON export in `src-tauri/src/commands/archive.rs::export_session` | Full transcript export to Markdown / HTML / JSON for a human reader. No machine-consumable "continue this elsewhere" packaging, no git/working-state capture. |
| **Move session (Claude → Claude)** | `src-tauri/src/commands/session/move_session.rs` | Relocates a Claude session file between project folders *within* Claude's own store so `/resume` finds it under another cwd. Refuses active/recently-written sessions. Same-provider only; the closest existing analogue to handoff, and proof the codebase already thinks in "session portability" terms. |
| **Copy path / open folder** | Project & session context menus | Manual escape hatches only. |
| **Session metadata already parsed** | `src-tauri/src/models/session.rs` (incl. `GitWorktreeInfo`), project tree | cwd, git branch/worktree grouping, files-touched and message data are already extracted for display — the raw material of a handoff package mostly exists. |

### What handoff needs that none of the above provides

1. A **portable context package**: a digest of the session (not just a transcript
   dump) that a *different* tool's agent can pick up cold.
2. A **delivery mechanism** into the target tool: today the app can only launch a
   terminal with an allowlisted *resume* command for the *same* session id. There
   is no "start a new session in tool B, seeded with context" path.
3. **Provenance**: a marker in the target session recording where the work came
   from, so the chain stays auditable in both tools.

---

## 2. Definition

**Handoff** = the user selects a session in provider A and a target provider B;
the app assembles a handoff package from A's session and starts (or prepares) a
new session in B, in the same working directory, seeded with a context brief so
work continues in B without the user re-explaining it. The source session is
never modified. Handoff is a *forward* operation: B starts a fresh session that
knows A's history; it is not a conversion of A's session file into B's format
(no writes into B's session store — see §6).

## 3. The handoff package

A directory (default `~/Documents/Omnilogue Handoffs/<date>-<source>-to-<target>-<slug>/`,
user-configurable) containing:

- **`BRIEF.md`** — the context brief the target agent reads first. Sections:
  - Provenance header: source provider, source session id/title, source session
    file path, generated-at timestamp, fork version.
  - Goal & current state: what the session was trying to do and where it stopped
    (MVP: assembled from first/last user messages + session title; Full: optional
    model-generated digest, user-reviewed before delivery — see §7).
  - Working directory (absolute) and git state: repo root, branch, worktree path
    if any, `git status --porcelain` summary, HEAD commit.
  - Files touched in the source session (already extracted by the transcript
    parsers for edit/tool blocks), most-recent last.
  - Pending task state: last user instruction, any unfinished plan/todo items
    found in the transcript, and the final assistant message verbatim.
  - Pointers: "full transcript in `transcript.md` next to this file; resume the
    original with `<resume command>`".
- **`transcript.md`** — the existing Markdown exporter output, unmodified.
- **`handoff.json`** — machine-readable manifest: all of the above as fields
  (schema-versioned), so future tooling (and the target session's provenance
  lookup) doesn't have to parse Markdown.
- The brief instructs the receiving agent, in plain text at the top:
  *"You are continuing work handed off from \<provider A\>. Read this brief, then
  the linked transcript if needed. The working directory and git state below were
  captured at handoff time — verify before acting."* (Brief content is data for
  the target agent, labelled as untrusted-origin context, mirroring the
  source-labelling discipline in CodexSidecar's curation prompts.)

Redaction: before the package is written, run the deterministic credential-pattern
pass (the pattern set proven in CodexSidecar's `lib/session-curation.mjs`:
API-key/GitHub/AWS token shapes, private-key blocks, `key = value` secrets,
Bearer/cookie headers, credential file paths) over the brief and transcript copy.
Matches are replaced with `[credential-like value removed]` and counted in the
preview (§5). The source session file is never altered.

### Batch form (Phase 3)

A batch handoff (multiple sessions → one package, see §7 Phase 3 and the
decision in §8) is a minimal wrapper around the per-session layout above,
which stays unchanged. A batch package is one directory
`~/Documents/Omnilogue Handoffs/<date>-batch-<slug>/` containing:

- **`BATCH.md`** — the batch index brief: provenance (generated-at timestamp,
  fork version), the list of sessions in the batch (source provider, source
  session id, and title for each), and any shared context — a common cwd and
  git state (repo root, branch, HEAD) when the sessions share one, otherwise
  each session's own context stays in its per-session brief.
- **`sessions/<NN>-<source-provider>-<slug>/`** — one subfolder per session
  (`<NN>` is the zero-padded position in the batch), each holding that
  session's `BRIEF.md` + `transcript.md` exactly as the single-session layout
  above defines. A batch package has no top-level `BRIEF.md` or
  `transcript.md` of its own.
- **`handoff.json`** (top level, the batch's only manifest) — a
  machine-readable manifest with `kind: "batch"` and a `sessions` array: one
  entry per session carrying the same fields a single-session manifest
  carries, plus a `path` pointing at that session's subfolder (e.g.
  `sessions/01-claude-<slug>`).

Schema version: the batch manifest is distinguished by its `kind: "batch"`
discriminator and does **not** bump the schema version — each `sessions`
entry reuses the single-session manifest fields unchanged, so existing
single-session parsers keep working and only the top-level shape is new.

The redaction pass (§3) and the preview & confirm (§5) apply to the batch as
a whole: redaction runs over `BATCH.md` and every session's brief and
transcript copy, with the total count surfaced in the preview.

## 4. Delivery to the target — grounded in what the tools actually accept

The 6 resume-capable providers all expose a *new-session* CLI form alongside
resume; none of them accepts an imported foreign session file. So delivery is:
**write the package, then start the target's CLI in the session's cwd with the
brief as its opening context.** Three delivery modes, in order of preference:

1. **Launch with seeded prompt (MVP target).** Extend the resume allowlist
   pattern with a parallel, equally strict *launch* allowlist: fixed argv shapes
   per provider, e.g. `claude "<seed prompt>"`, `codex "<seed prompt>"`,
   `copilot -p "<seed prompt>"` (exact flags confirmed per provider at
   implementation time against the installed CLI's `--help`). The seed prompt is
   short and fixed-shape: it names the brief file path and instructs the agent to
   read it — the brief itself never travels through argv (length limits,
   shell-quoting risk). Session-id-style validation applies to any interpolated
   value; the brief path is shell-quoted by the existing resume.rs helpers.
2. **Clipboard + open terminal (fallback, and the only mode for providers
   without a verified seeded-launch form).** The app writes the package, copies
   the seed prompt to the clipboard, and opens a terminal in the cwd. The user
   pastes. This reuses the existing Copy Resume Command UX pattern.
3. **Package only.** Write the package and reveal it in the file manager. For
   GUI-only targets (Cursor/VS Code surfaces) and for users who want to inspect
   before anything launches.

Providers without any CLI new-session form are package-only targets in the MVP;
the target picker says so instead of pretending.

## 5. UX flow

1. **Entry points:** session context menu → "Hand off to…"; session toolbar
   button when a session is open; command palette ("Hand off session…").
   Disabled with an explanatory tooltip when the session has no cwd.
2. **Target picker:** lists providers grouped by delivery mode available
   (Launch / Clipboard / Package only), detected providers first; providers
   disabled in Settings → Providers are excluded. Same-provider handoff is
   allowed (fresh session, same tool — a legitimate "start clean with context"
   move) and labelled as such.
3. **Preview & confirm (required, no silent path):** shows target, delivery mode,
   cwd, git branch/status summary, files-touched count, transcript size,
   redaction count, and the full brief text (editable — the user owns what the
   next agent reads). Confirm writes the package and performs the chosen
   delivery. Nothing launches before this confirm.
4. **Provenance marker:** `handoff.json` + the brief header are the durable
   record. In the target tool, the seeded session's first exchange *is* the
   brief, so the origin is visible in B's own history. In the fork, the source
   session gains a local (app-owned state only) "handed off → \<provider\> at
   \<time\>" badge linking to the package folder. No marker is written into
   either tool's session store.

## 6. Safety

- **Read-only toward source data.** Package assembly reads the source session
  through the existing read-only provider parsers. No writes, moves, or renames
  in provider A's store (contrast `move_session`, which is same-store and
  user-initiated per-file).
- **No writes into the target's session store.** Delivery goes through the
  target's own CLI (its own session creation) or the clipboard/file system
  locations the user chose. The fork never fabricates a session file in B's
  format — formats are undocumented, version-fragile, and a corrupt write could
  break B's own resume.
- **Launch allowlist discipline preserved.** New launch shapes get the same
  treatment as `RESUME_COMMAND_PREFIXES`: exact prefixes, validated interpolated
  values, length caps, cwd must be an existing absolute directory. The WebUI
  server route inherits the same validation (the resume.rs comment documents why:
  the HTTP route forwards to a terminal shell).
- **Redaction before anything leaves the app** (§3), with the count surfaced in
  the preview — never silent.
- **Active-session caution:** if the source session was modified within the
  recent-write window (reuse the 120 s heuristic from `move_session.rs`), the
  preview warns the transcript may be incomplete; handoff still allowed (it is a
  copy, not a move).

## 7. Phasing

- **MVP (OM-11a):** package builder (brief from transcript structure, no model),
  redaction pass, target picker with delivery modes 2 & 3 (clipboard / package
  only), preview & confirm, provenance badge. No new process launches — ships
  inside the app's existing safety posture.
- **Phase 2 (OM-11b):** seeded launch (mode 1) for the providers whose CLI forms
  are verified on Nik's machines (expect Claude + Codex first), behind the new
  launch allowlist + tests mirroring resume.rs's.
- **Phase 3 (OM-11c):** optional model-generated digest for the brief's
  goal/state section (user-reviewed in preview; provider of the digest = user's
  choice, defaulting to the target tool via its own CLI in a read-only,
  approval-never configuration — the CodexSidecar curation pattern), batch
  handoff (multiple sessions → ONE package, ruled by Nik 2026-12-23 — see
  §3 batch form), and handoff history view.

## 8. Open questions for Nik

Decisions recorded 2026-12-22 (also on OM-11):

1. Package location default: `~/Documents/Omnilogue Handoffs/` vs inside the
   project directory (`.omnilogue/handoffs/`, travels with the repo) vs
   app-data only?
   **DECIDED:** default is `~/Documents/Omnilogue Handoffs/` (configurable).
2. Should the brief's seed instruction live as a file the agent reads (current
   design) — or should MVP also offer "paste full brief as first prompt" for
   tools whose file-reading is unreliable?
   **DECIDED:** brief-as-file is the primary seed; "paste full brief" is also
   offered in the preview.
3. Is same-provider handoff in scope for MVP, or cross-provider only?
   **DECIDED:** same-provider handoff is in scope for the MVP.
4. Digest generation in Phase 3: acceptable to spend the user's own configured
   model calls (CodexSidecar curation precedent), or keep handoff 100%
   deterministic/local forever?
   **DECIDED:** the model-digest capability is allowed to exist in Phase 3
   (OM-38) — opt-in per handoff, using the user's own configured model, with
   the digest always user-reviewed and editable in the preview before
   delivery. The deterministic brief remains the default. (Decided 2026-12-22
   after the fuller explanation; all five questions in this section are now
   decided.)
5. Does handoff need to exist in Server Mode (phone-initiated), or desktop-only
   for now?
   **DECIDED:** desktop-only for now; handoff becomes a first-class feature of
   the mobile companion when that is built (see OM-18).

### Further decisions

- Batch package semantics — **DECIDED (Nik, 2026-12-23): one package for
  many sessions.** A batch handoff is a single package wrapping the
  per-session packages (see §3 batch form), not one package per session
  under a single confirm. This resolves the ambiguity flagged on OM-38
  between §7's "multiple sessions → one package" and OM-38's original
  "one package per session" wording; the §3 batch form is the layout of
  record.
