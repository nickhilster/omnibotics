# Permissions mediation — design of record (OM-26)

Status: DESIGN OF RECORD, landed with the Rust mediation layer
(`src-tauri/src/mediation.rs`) and the task & receipt catalogue (OM-27,
`src-tauri/src/task_catalogue.rs`). No live agent execution exists in this
phase: nothing spawns an agent, opens a listener, or routes a running feature
through the mediator. OM-29/OM-30/OM-31 consume this layer later.

Aligned with CodexSidecar's `server.mjs` server-request handler and
`docs/codexsidecar-port-plan.md` §1, §4 F2/F3, §5 step 1 (source read at
Sidecar `2f09074`).

## Scope model

- A **scope is fixed before a run starts**: one workspace root (an absolute
  path) plus the fixed rule set below. The scope is created once, is
  immutable for the life of a run, and is never widened by a request, an
  approval, or model output.
- Path checks are lexical first: candidates are normalized (`.`/`..`
  resolved lexically, relative paths resolved against the root) and must
  remain inside the root. Any existing path component that is a symlink is
  treated as indirection and fails the check — a symlinked escape is an
  outside path.
- There is no API to change the root, add roots, or persist an allowance.

## Request taxonomy

| Request | Kind in code |
|---|---|
| Command-execution approval (`item/commandExecution/requestApproval`) | `MediationRequest::CommandExecution` |
| File-change approval (`item/fileChange/requestApproval`) | `MediationRequest::FileChange { paths, reason }` |
| Everything else (any other method) | `MediationRequest::Other { method }` |

## Decision rules (Sidecar's exact rule set)

1. **Command-execution → AUTO-DECLINE, always.** An approval must never
   become a privilege-escalation path; no human override exists.
2. **File-change → every path checked against the scope root.** Any path
   outside (including `..` traversal and detectable symlink indirection), or
   an empty path list → AUTO-DECLINE. All paths inside → **PENDING HUMAN
   DECISION**, resolvable only as **ALLOW-ONCE** or **DECLINE**. There is no
   always-allow variant anywhere in the type system: `HumanDecision` has
   exactly two variants and `resolve` accepts only that type.
3. **Any other request type → REJECTED** — a protocol-style rejection
   (code `-32601`, as in Sidecar), which is a distinct outcome from a
   decline: the request was not understood/supported, not refused on merits.
4. **Pending-approval blocking rule:** while any approval is pending, new
   turn submissions are BLOCKED. `Mediator::can_submit_turn()` returns
   `false` and callers must honour it (Sidecar returns HTTP 409 in the same
   situation). Resolving (allow-once or decline) or an auto-decision unblocks.
5. **Allow-once is consumed by use:** resolving removes the pending entry; a
   second resolve of the same approval id fails. An approval id can never be
   replayed.
6. **Every decision is auditable:** auto-declines, rejections, pendings
   resolved allow-once/decline are recorded as mediation events (paths +
   outcome + reason, never file contents) in the OM-27 catalogue
   (`mediation_events` table) when the mediator is constructed with a
   catalogue, and always in the mediator's in-memory event log.

## How later tickets consume this layer

- **OM-29 (agent pane):** constructs one `Scope` from the selected project
  (fixed at thread start) and one `Mediator`; every app-server
  server-request is translated into a `MediationRequest` and passed to
  `Mediator::mediate`; turn submission checks `can_submit_turn()` first.
- **OM-30 (permission UX):** renders `PendingApproval { id, paths, reason }`
  as an approval card; the card's buttons call `resolve(id, AllowOnce)` /
  `resolve(id, Decline)` — those are the only two resolutions that exist.
  Auto-declines/rejections are surfaced as explanations, not cards.
- **OM-31 (curation):** runs with no mediation surface at all (read-only /
  never, per the port plan); any request it somehow raises goes through the
  same mediator and therefore hits rules 1–3 unchanged.

## Non-goals for this phase

No agent process, no network listener, no UI, no wiring into existing
features. The fork's existing safety posture (read-only provider stores,
allowlisted launches) is untouched.
