# Live activity

## Decision

Omnibotics implements a native, read-only adapter for the normalized
[agent-activity](https://github.com/nickhilster/agent-activity) contract.
The source inspected was `session_activity.py` in the local checkout. The
adapter runs in the existing Rust process and returns keys, provider, title,
project, state, activity, evidence, timestamps and a bounded reason code.
It does not launch Python or depend on the dashboard UI. Desktop and WebUI
share the collector. Claude status queries use a short-lived CLI process.
The adapter is independently implemented and may diverge from the source.
Changes to the upstream contract should be reviewed explicitly.

## Evidence and limits

- Codex uses the read-only thread index and bounded rollout lifecycle records.
  A started turn is working for up to 120 seconds after the last lifecycle
  signal. Completion, abortion and errors remain distinct. A running process
  alone proves nothing about a turn.
- Codex `request_user_input` calls are correlated with their matching
  `function_call_output` and cleared at turn boundaries. The view reports
  the request while its blocking status remains unconfirmed. Question text
  and answers are never retained in the activity model. These inferred
  pending requests do not produce desktop notifications.
- An optional desktop setting registers observation-only Codex hooks in
  `$CODEX_HOME/hooks.json` or `~/.codex/hooks.json`. Registration requires
  confirmation and preserves other hooks. Review the commands in Codex
  `/hooks` before they run. The hook records session and turn identifiers,
  a tool-name hash, an event ID and a timestamp in the app's local data
  directory. It emits no approval decision. Matching tool completion or
  turn termination retires the record. Requests expire after 120 seconds.
  A request can be automatically reviewed or handled by another hook, so
  its outcome remains unconfirmed. Some granular permission requests bypass
  `PermissionRequest` entirely. The hook runs on matching Codex events while
  registered, even when desktop notifications are off.
- Claude uses response stop metadata and recent user-turn markers as a
  fallback. When the Claude CLI is available, the documented
  [`claude agents --json --all` interface](https://code.claude.com/docs/en/agent-view#read-session-state-from-a-script)
  supplies session state and explicit waiting reasons. A permission prompt
  means approval is requested, and input needed means input is requested.
  Other blocked states are labelled as general attention. Conflicting
  reports are unconfirmed. A live observation is labelled with its
  observation time, which can differ from the time the request began.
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
- No persisted approval-request signal has been verified for the other
  providers. The view reports an unknown waiting reason when it cannot
  establish one. Approval decisions remain in the provider's own tool.

The Claude adapter runs the locally installed CLI without a shell, with fixed
arguments, a four-second timeout, a 2 MiB output limit and a 30-second cache.
It retains only session identifiers, working directories and status fields.
Unavailable or incompatible CLI output falls back to the transcript metadata.
For background states without a live process, the last transcript time bounds
freshness. The view reports CLI availability separately. No provider settings
are changed.

The toolbar opens Live activity. Project grouping uses the recorded working
directory and links through the existing provider session reader when a
matching project and session exist. A missing project remains visible as
unknown. Opening a session does not send a turn.

The open dialog polls every 10 seconds while visible. Opt-in desktop
notifications poll every 15 seconds while the main app is open. Codex
completions and observed approval requests use fresh event keys. Claude completions and attention requests
require a recently observed change in provider-reported state. A newly seen
waiting or completed session is baselined, and missing evidence cannot
generate a transition. Quiet mode suspends polling. Notifications use fixed
text and contain no session title or transcript. There is no notification for
inferred attention, stale evidence, or aborted turns. The WebUI does not send
OS notifications.

The adapter reads at most 384 KiB per rollout, caches only projected lifecycle
metadata by file metadata, and bounds discovery and row counts. It never emits
prompts, tool output or transcript bodies. Titles are limited to short,
single-line provider metadata. Provider databases are opened read-only.
History paths are confined to provider session roots and symlinks are refused.
No actions are performed on provider sessions.
