# CodexSidecar → Omnilogue Fork: Feature Inventory & Port Plan

Status: DRAFT for Nik's approval (2026-12-22). Read-only research output.
Source read: **nickhilster/CodexSidecar** (private; the product repo behind the
Microsoft Store app, live 2026-12-12 — not `codexsidecar-releases`, which holds
release assets only), cloned at commit **`2f09074a9966f328482dea6e1395da8bc120b406`**
(2026-12-11 tree, HEAD "docs: plan usage-informed session tags").
Target: Omnilogue (TeamBotics Fork), `feat/human-layer` @ `33199730`.

Architecture in one line: CodexSidecar is a Tauri 2 shell whose Rust side owns
lifecycle, a SQLite task catalogue, and an in-progress encrypted-sync stack,
fronting a bundled Node service (`server.mjs`, loopback + per-launch token) that
does the Codex data work and brokers a **live Codex app-server agent**
(`lib/codex-app-server.mjs`). It is Codex-only; the fork is the 35-provider
generalization of the same "sidecar for the human" idea.

---

## 1. The permissions model — the capability jump (read this first)

Omnilogue today is a **read-mostly observer**. Its entire write/exec surface is:
allowlisted same-provider resume launches (`resume.rs`), session rename, trash-first
delete, Claude-only session move, and its own app-owned archives/settings. It
**cannot run an agent, cannot ask an agent to do anything, and has no concept of
approving an agent action** — there is nothing to approve.

CodexSidecar crosses that line, with a disciplined model wrapped around the crossing:

1. **It hosts a live agent.** The console spawns the user's installed Codex CLI as
   an app-server (`codex app-server --listen stdio://`, JSON-RPC over stdio, fixed
   argv, no network listener, no credential handling — it rides the user's existing
   Codex account). The user chats with it in a dedicated window; it can also resume
   a prior Sidecar thread (`thread/start` / `thread/resume`).
2. **Scope is fixed before the agent runs, not negotiated after.** The chat thread's
   cwd is pinned to one workspace; every turn runs with `sandbox: workspace-write`,
   `approvalPolicy: on-request`, `default_permissions: :workspace`. The agent
   physically cannot write outside the sandbox without asking, and asking is where
   Sidecar's mediation begins.
3. **Sidecar mediates every permission request the agent raises** (the
   `server-request` handler in `server.mjs`):
   - `item/commandExecution/requestApproval` → **auto-declined, always.** A command
     asking to expand beyond the workspace sandbox is treated as a scope violation,
     with a user-facing explanation. Sidecar never lets an approval dialog become a
     privilege-escalation path.
   - `item/fileChange/requestApproval` → paths are checked against the workspace;
     any path outside → auto-decline. All-inside → surfaced to the human in the chat
     UI as an approval card (paths + reason) with **allow-once or decline**. There is
     no "always allow."
   - Any other request type → protocol-rejected (`-32601`) with an explanation.
   - New turns are blocked (HTTP 409) while an approval is pending — the human is
     never raced.
4. **The same approve-the-exact-thing discipline governs Sidecar's own automation**
   (task presets, §2.6): a task first builds a **snapshot** (metadata-only, SHA-256
   digested, credential-pattern preflight that blocks release on a match); the human
   reviews the *exact* sessions/paths; approval revalidates that every target still
   matches its reviewed version (source `updatedAt`, lstat version) and fails closed
   if anything changed underneath; applying produces a **receipt** in a versioned
   SQLite task catalogue (digests + outcome, never full prompts or contents).
5. **Its read side is equally permissioned.** Session DB opened read-only; cleanup
   candidates are an allowlist of classified temp/cache categories, moved to a
   reversible **quarantine** with restore receipts — never deleted; credentials are
   excluded by denylist, not merely hidden; artifact previews are bounded,
   MIME-allowlisted, link-rejecting, one-file-at-a-time explicit requests.
6. **Even its AI curation is permissioned** (`lib/session-curation.mjs`): ephemeral
   thread, `sandbox: read-only`, `approvalPolicy: never`, all server requests
   rejected — the reviewing model gets *no* tools and *no* action authority; it
   returns a proposal (summary + archive suggestion) that a human approves as a
   separate exact batch before anything happens.

**The one-sentence version for the fork:** CodexSidecar turns "an agent wants to
do X" into a scoped, human-approved, receipted event. Omnilogue's safety posture
(read-only stores, allowlists, trash-first) is the same philosophy on the read
side; Sidecar extends it across the execution line. Porting this model — not any
single feature — is what "supercharge with permissions" means.

---

## 2. Feature inventory (implemented in the source read, with evidence)

| # | Feature | Evidence | What it does |
|---|---|---|---|
| F1 | **Embedded agent chat via Codex app-server** | `lib/codex-app-server.mjs`; `server.mjs` `/api/chat/*` (start/resume/send/interrupt/approval/events SSE) | Create/resume a Codex thread, stream turns into the console, interrupt; prompts sent only on explicit user submit. |
| F2 | **Permission mediation for agent actions** | `server.mjs` `server-request` handler (~L588); `docs/SECURITY.md` | §1.3 above: auto-decline scope expansion, human allow-once for in-scope file changes, reject everything else. |
| F3 | **Task presets with snapshot→approve→apply→receipt** | `docs/TASK_PRESETS.md`; `server.mjs` `/api/tasks/prepare|record`, organize/cleanup apply routes; Rust `src-tauri/src/catalogue.rs` | Presets (review agent context, organize sessions, review cleanup, find session): metadata snapshot + digests, credential preflight, exact-target approval with revalidation, SQLite receipt catalogue, user-deletable history. |
| F4 | **AI session curation** | `lib/session-curation.mjs`; `/api/curation/*` | User-started review: bounded transcript (512K cap, tool outputs excluded), deterministic secret redaction before/after, ephemeral read-only model pass → editable summary + archive proposal; archiving is a separate exact-batch approval executed via app-server. |
| F5 | **Reversible quarantine cleanup** | `server.mjs` `/api/quarantine`, `/api/restore`; README | Classified candidates (aged temp files, old plugin backups, stale catalog caches); preview; move to `data/quarantine/<batch-id>`; restore to original path; sessions/DBs/credentials/tools/artifacts excluded by rule. |
| F6 | **Inventory + live watcher** | `server.mjs` scan + `inventoryWatcher` (`fs.watch`, revision/invalidation tracking); `/api/items`, `/api/inventory-watcher` | Full `.codex` metadata inventory (names/sizes/mtimes/categories only), Simple-mode highlights, Advanced paginated/filterable view; watcher invalidates changed roots and flags task snapshots gone stale. |
| F7 | **Session catalogue & organization (Sidecar-owned state)** | `catalogue.rs` (rusqlite, read-only `state_5.sqlite` reads); `/api/sessions`, `/api/session-organization` | Search/paginate Codex sessions without editing Codex's DB; pins and collection labels (bulk ≤100) stored in Sidecar's own `review-state.json`/catalogue; deep link into Codex desktop. |
| F8 | **Memory visibility** | `/api/memory`, `/api/memory/content` | Lists `.codex/memories` Markdown; contents shown only on explicit Read, as plain text; per-session memory-mode signals reported with uncertainty labels. |
| F9 | **Artifact library** | `/api/artifacts*`; `lib/artifact-origin.mjs` | Browse `generated_images`/`visualizations`/`attachments`: gallery, filters, bounded previews, origin classification (Uploaded/Generated/Unknown from session evidence), Keep labels, confirmed quarantine. |
| F10 | **Loopback service hardening** | `server.mjs`; `docs/SECURITY.md` | 127.0.0.1 only, Host/Origin validation, per-launch token (desktop bridge: ephemeral port + token, Rust-spawned, killed on exit), no telemetry, no cloud. |
| F11 | **Encrypted cross-device sync (in progress)** | `src-tauri/src/sync.rs`, `sync_crypto.rs`, `sync_store.rs`, `onedrive*.rs`; `docs/CROSS_DEVICE_SYNC_*`, `ONEDRIVE_*` | Versioned allowlisted wire contract (pins, memory capsules; ciphertext-only envelope, size caps); OneDrive auth + record list/read commands exist in Rust. **Not wired into the app** (`sync.rs` is `allow(dead_code)`, gated on CS-35 approval). |
| F12 | **Onboarding tutorial hub** | `docs/ONBOARDING_TUTORIAL_*`; `/api/tutorial-progress*` | Resumable task-based walkthroughs, progress stored locally, no implicit reads/prompts/actions. |
| F13 | **PWA companion (shell + spec)** | `public/manifest.webmanifest`, `sw.js` (shell-only caching); `docs/MOBILE_PWA_*` | Installable shell exists; phone access deliberately **blocked** until a secure paired transport exists (CS-27 gate) — plain LAN HTTP explicitly rejected for private data. |
| F14 | **Simple / Advanced modes** | README; PRODUCT FR-07 | One saved mode value drives nav/views; Simple surfaces the safe common paths, Advanced exposes full inventory/evidence. |

**Direction, not implemented** (do not port as if real): the dedicated "Sidecar
Agent" making proactive recommendations, cross-project tool broker, activity
viewer with screenshots (FR-14, specced only), usage-informed session tags
(FR-17, specced in `docs/SESSION_TAGS_SPEC.md`, HEAD commit is its plan).

**Notifications:** none found — no OS notifications anywhere; the chat UI's SSE
event stream is the only live signal. Stated plainly because it was asked:
Sidecar has no notification feature to port.

## 3. Map against the fork's current state

| Sidecar feature | Fork state | Gap |
|---|---|---|
| F1 agent chat | **Absent** | Fork launches terminals (resume) only; no in-app agent, no app-server client. |
| F2 permission mediation | **Absent** | No agent → nothing to mediate. The *philosophy* (allowlists, fail-closed validation in resume.rs) is present. |
| F3 task presets + receipts | **Absent** | Fork has no task/snapshot/receipt machinery; its actions are immediate per-item UI ops with confirm dialogs (cleanup preview-confirm is the nearest relative). |
| F4 AI curation | **Absent** | No model calls anywhere in the fork. |
| F5 quarantine cleanup | **Partial** | Fork: trash-first per-session delete + preview-confirm `clear_unavailable` for Claude/Codex/Cursor Agent only (OM-12 is generalizing). Sidecar adds: classification rationale, batch quarantine area, one-click restore, receipts. |
| F6 inventory + watcher | **Partial** | Fork inventories *sessions* across 35 providers deeply, but not the full state tree (caches/temp/artifacts), and has no classified "state health" view. |
| F7 session organization | **Partial** | Fork has favorites, rename, projects tree; no collections/labels layer of its own across providers (Sidecar's labels are its own state, incl. bulk-assign ≤100). |
| F8 memory visibility | **Absent** (OM-14 planned) | Fork's settings/MCP browsing is Claude-only; no cross-tool memory file browsing. |
| F9 artifact library | **Absent** | Fork renders media inside transcripts but has no cross-session artifact browser. |
| F10 service hardening | **Present (different shape)** | Fork's Server Mode already binds with token auth; Sidecar's per-launch ephemeral-port bridge is a desktop-mode pattern worth borrowing if the fork ever brokers processes from the web UI. |
| F11 encrypted sync | **Absent** | Fork has no sync. Sidecar's is itself unfinished/gated. |
| F12 tutorial hub | **Absent** | — |
| F13 PWA companion | **Partial** | Fork's Server Mode WebUI is already phone-maintained (OM-18 covers the companion direction); Sidecar contributes the *pairing-security gate* discipline, not code. |
| F14 simple/advanced | **Absent** | Fork has UI scale + themes (OM-4/OM-7), no density/mode split. (Nik's "comfortable" request, 2026-12-22, is adjacent and tracked separately in the UI round.) |

## 4. Per-feature port assessment

- **F2 permission-mediation pattern** — *Value: foundational.* It is the fork's
  permission story for everything below; port the *design* (scope fixed up front,
  scope-expansion auto-declined, allow-once human approval, pending-approval
  blocks new work) before any feature that needs it. Effort: design + a small
  mediation layer in Rust. Risk: low as design; becomes load-bearing, so get it
  right once. Upstream suitability: low (fork-defining layer; upstream is a
  viewer — offer later once proven, per the fork's contribute-back policy).
- **F1 agent chat via app-server** — *Value: the headline.* A "Sidecar Agent"
  pane in the fork: start/resume a thread with the user's own agent CLI as a
  subprocess over stdio, starting with Codex app-server (protocol already proven
  in Sidecar's 148-line adapter) and generalizing only where another tool exposes
  a comparable server mode. Effort: large (adapter, streaming UI, lifecycle,
  Windows .cmd shim handling). Risks: per-tool protocol divergence; process
  lifecycle on three OSes; this is the step that changes the fork's safety
  category — must land *with* F2, never before it. Upstream: no (too big a
  direction change to lead with; revisit after it ships in the fork).
- **F3 task presets + receipts** — *Value: high, and it generalizes the fork's
  existing one-off actions* (cleanup, handoff, bulk organization) into one
  auditable pattern Nik already trusts from Sidecar. Effort: medium (snapshot
  model, digest/revalidation, SQLite catalogue in the fork's own store). Risk:
  low; pure addition. Upstream: medium — the receipt pattern could interest
  upstream for its cleanup actions; offer the concept after fork-proven.
- **F4 AI curation** — *Value: high for the "keep the pond clean" job across 35
  providers* (Sidecar proves the redaction + no-authority-model + exact-batch
  approval recipe). Effort: medium once F1/F2 exist (it rides the app-server
  adapter in read-only/never mode). Risks: sending transcript content to the
  user's configured model must stay explicit-opt-in with the same warnings
  Sidecar shows. Upstream: low initially.
- **F5 quarantine model** — *Value: medium-high; strengthens OM-12/OM-13*
  (generalized + worktree cleanup) with classification rationale, a restore
  view, and receipts instead of plain trash. Effort: small-medium (fork already
  has trash-first delete + preview). Upstream: **high** — a clean, self-contained
  improvement to upstream's existing cleanup; a good early contribution candidate
  (still gated on Nik's per-item go, OM-16).
- **F8 memory visibility** — *Value: high; it IS OM-14* (cross-tool memory/config
  browsing). Sidecar contributes the interaction rules: metadata first, contents
  only on explicit Read, plain-text rendering, uncertainty labels. Effort:
  medium (per-provider memory locations). Upstream: medium-high (fits
  upstream's viewer mission).
- **F9 artifact library** — *Value: medium.* Cross-provider generated-file
  browsing is a natural console surface; Sidecar's bounded-preview and origin
  rules port directly. Effort: medium. Upstream: medium.
- **F7 collections/labels** — *Value: medium.* A fork-owned labels layer across
  all providers (Sidecar proves users want organization that isn't the tool's
  own pins). Effort: small-medium. Upstream: medium.
- **F6 state inventory** — *Value: medium.* A per-provider "state health" view
  (sizes, aged temp/cache classification) feeds F5. Effort: medium; per-provider
  rules needed. Upstream: low-medium.
- **F11 sync** — *Value: strategic but not now.* Sidecar's own sync is unwired
  and gated (CS-35); porting an unfinished design into a second repo doubles the
  surface. Recommendation: adopt the *wire contract discipline* (allowlisted,
  ciphertext-only) as a fork design note; defer implementation until Sidecar's
  lands or the fork needs it independently. Upstream: no.
- **F12 tutorial hub** — *Value: low-medium* for a power-user console; defer.
- **F13/F14** — no code port; F13's pairing gate informs OM-18, F14's mode idea
  is already surfacing in the fork's UI round (comfortable density).

## 5. Recommended porting sequence

1. **Permissions foundation first (F2 design + F3 machinery):** mediation rules
   and the snapshot→approve→receipt catalogue. Nothing executable lands before
   this — it is the fork's licence to cross the execution line safely.
2. **Quarantine upgrade (F5)** onto OM-12/OM-13 cleanup: quick, visible win that
   exercises the receipt machinery on file actions the fork already performs.
3. **Agent pane MVP (F1+F2):** Codex app-server only, one fixed workspace scope
   (the selected project), allow-once file-change approvals, command-expansion
   auto-decline — Sidecar's exact rule set, generalized UI.
4. **Curation (F4)** riding the agent pane's adapter in read-only/never mode,
   cross-provider, with Sidecar's redaction pass (which the handoff spec also
   reuses).
5. **Memory visibility (F8 = OM-14)** and **collections (F7)**, **artifacts
   (F9)**, **state inventory (F6)** as console-depth features.
6. **Sync (F11)** only when Sidecar's CS-35 gate resolves or the fork commits to
   its own design.

## 6. Proposed tickets (OM-26 onward, for Nik's approval — NOT filed)

- **OM-26** — Permissions foundation: scope/approval mediation design + Rust mediation layer (auto-decline scope expansion; allow-once approvals; pending approval blocks new turns).
- **OM-27** — Task & receipt catalogue: snapshot (digest + credential preflight), exact-target approval with revalidation, SQLite receipt store.
- **OM-28** — Quarantine & restore for cleanup: classified candidates, batch quarantine area, one-click restore, receipts (extends OM-12/OM-13).
- **OM-29** — Agent pane MVP: Codex app-server adapter (stdio JSON-RPC), thread start/resume, streaming chat UI, fixed workspace scope.
- **OM-30** — Agent permission UX: in-chat approval cards for in-scope file changes; explanations for auto-declined scope expansions.
- **OM-31** — Session curation: opt-in read-only model review with secret redaction, editable summaries, archive proposals, exact-batch approval.
- **OM-32** — Cross-provider collections & labels (fork-owned organization state, bulk assign).
- **OM-33** — Artifact library: cross-provider generated-file browser with bounded previews and origin labels.
- **OM-34** — Provider state inventory: per-provider state-tree sizes and aged temp/cache classification feeding cleanup.
- **OM-35** — Sync design note: adopt Sidecar's allowlisted ciphertext-only wire contract as the fork's starting point; implementation deferred pending CS-35.
