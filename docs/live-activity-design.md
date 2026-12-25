# Live activity

## Decision

Omnibotics implements a native, read-only adapter for the normalized
[agent-activity](https://github.com/nickhilster/agent-activity) contract.
The source inspected was `session_activity.py` in the local checkout. The
adapter runs in the existing Rust process and returns keys, provider, title,
project, state, activity, evidence, timestamps and a bounded reason code.
It does not launch Python or depend on the dashboard UI. This keeps the
desktop and WebUI on the same collector, with no second process to supervise.
The adapter is independently implemented and may diverge from the source.
Changes to the upstream contract should be reviewed explicitly.

## Evidence and limits

- Codex uses the read-only thread index and bounded rollout lifecycle records.
  A started turn is working for up to 120 seconds after the last lifecycle
  signal. Completion, abortion and errors remain distinct. A running process
  alone proves nothing about a turn.
- Claude uses response stop metadata and recent user-turn markers. An ended
  response is observable; other recent records do not establish an active
  turn or an approval request.
- Hermes uses a matching unexpired turn lease for working status. Session
  metadata alone establishes only recent or ended state. Unmatched leases
  cannot create a session.
- Claude currently scans the default projects folder. Hermes scans the root
  store selected by `HERMES_HOME` or the platform default. Additional Claude
  folders and named Hermes profiles are outside this adapter's current coverage.
- Evidence older than 120 seconds has a stale reason. The view includes up to
  64 rows from the last hour, plus matching current Hermes leases. A missing
  or incompatible store is shown as unavailable. Claude discovery is capped
  at 20,000 entries and reports partial coverage when capped.
- No persisted approval-request signal has been verified for these sources.
  The view reports an unknown waiting reason when it cannot establish one.
  Approval decisions remain in the provider's own tool.

The toolbar opens Live activity. Project grouping uses the recorded working
directory and links through the existing provider session reader when a
matching project and session exist. A missing project remains visible as
unknown. Opening a session does not send a turn.

The open dialog polls every 10 seconds while visible. Opt-in desktop
notifications poll every 15 seconds while the main app is open, with a
baseline on enable and a deduplication key per explicit fresh Codex completion.
Quiet mode suspends polling. Notifications use fixed text and contain no
session title or transcript. There is no notification for inferred attention,
stale evidence, or aborted turns. The WebUI does not send OS notifications.

The adapter reads at most 384 KiB per rollout, caches only projected lifecycle
metadata by file metadata, and bounds discovery and row counts. It never emits
prompts, tool output or transcript bodies. Titles are limited to short,
single-line provider metadata. Provider databases are opened read-only.
History paths are confined to provider session roots and symlinks are refused.
No actions are performed on provider sessions.
