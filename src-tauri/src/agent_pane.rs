//! Agent pane (OM-29): a Codex app-server adapter whose every server
//! request is routed through the OM-26 mediator and receipted in the
//! OM-27 catalogue.
//!
//! The protocol follows CodexSidecar's adapter (`lib/codex-app-server.mjs`)
//! and chat handler (`server.mjs` `/api/chat/*` + the `server-request`
//! handler), source-read at Sidecar `2f09074` — see
//! `docs/codexsidecar-port-plan.md` §4 (F1/F2). Fixed argv
//! (`codex app-server --listen stdio://`), newline-delimited JSON-RPC over
//! stdio, no network listener; the subprocess rides the user's existing
//! Codex account.
//!
//! LIVE-VERIFICATION STATUS (Sidecar's own FR-09 caveat, inherited): these
//! chat/approval round-trips are source-implemented from the documented
//! protocol but have NOT been live-verified against a real Codex thread —
//! in Sidecar or here. Everything testable offline is unit-tested below;
//! the first live drive remains a separate verification step (OM-29 stays
//! open until it happens).
//!
//! Mediation wiring (docs/mediation-design.md): the session owns one
//! `Mediator` built on a `Scope` fixed to the chosen workspace before the
//! process starts. Server requests translate as:
//! - `item/commandExecution/requestApproval` → `CommandExecution`
//!   (auto-declined by rule 1; answered `{decision: "decline"}` at once)
//! - `item/fileChange/requestApproval` → `FileChange` with the paths from
//!   `params.changes[].path` (all-inside → parked until the human resolves
//!   allow-once/decline; any outside → auto-declined at once)
//! - anything else → `Other` (protocol-rejected, -32601)
//!
//! Receipts: approvals/decisions land in the catalogue's
//! `mediation_events` via the mediator itself; session and turn lifecycle
//! outcomes are recorded in the same table by `record_lifecycle`. Paths +
//! outcome + ids only — never message contents (OM-27's rule). The
//! catalogue's prepare/approve task machine is deliberately NOT used for
//! the session: it snapshots and drift-checks cleanup targets, which is
//! the wrong shape for a live workspace the agent is expected to change.

use crate::mediation::{
    HumanDecision, MediationOutcome, MediationRequest, Mediator, PendingApproval,
};
use crate::task_catalogue::{catalogue_path, Catalogue};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

/// Tauri event name the pane UI subscribes to.
pub const AGENT_PANE_EVENT: &str = "agent-pane-event";

/// Sidecar's send limit: a chat message is at most 20,000 characters.
pub const MAX_MESSAGE_CHARS: usize = 20_000;

// ---------------------------------------------------------------------------
// Protocol values (Sidecar's exact shapes)
// ---------------------------------------------------------------------------

/// `turn/start`'s sandboxPolicy: workspace-write confined to the scope
/// root, no network (Sidecar `chatSandboxPolicy()`).
pub fn sandbox_policy(workspace: &Path) -> Value {
    json!({
        "type": "workspaceWrite",
        "writableRoots": [workspace.to_string_lossy()],
        "networkAccess": false,
        "excludeTmpdirEnvVar": false,
        "excludeSlashTmp": false,
    })
}

/// `thread/start` params. No `model`: Sidecar hardcodes its own model, but
/// the fork rides the user's Codex configuration, so the field is omitted
/// and Codex applies the user's default.
pub fn thread_start_params(workspace: &Path) -> Value {
    json!({
        "cwd": workspace.to_string_lossy(),
        "serviceName": "omnibotics_agent_pane",
        "sandbox": "workspace-write",
        "approvalPolicy": "on-request",
        "config": { "default_permissions": ":workspace" },
    })
}

/// `thread/resume` params (Sidecar's shape, same model omission).
pub fn thread_resume_params(workspace: &Path, thread_id: &str) -> Value {
    json!({
        "threadId": thread_id,
        "cwd": workspace.to_string_lossy(),
        "sandbox": "workspace-write",
        "approvalPolicy": "on-request",
        "config": { "default_permissions": ":workspace" },
    })
}

/// `turn/start` params (Sidecar's shape).
pub fn turn_start_params(workspace: &Path, thread_id: &str, text: &str) -> Value {
    json!({
        "threadId": thread_id,
        "input": [{ "type": "text", "text": text }],
        "cwd": workspace.to_string_lossy(),
        "approvalPolicy": "on-request",
        "sandboxPolicy": sandbox_policy(workspace),
    })
}

/// The paths a file-change approval asks about: `params.changes[].path`.
pub fn file_change_paths(params: &Value) -> Vec<PathBuf> {
    params
        .get("changes")
        .and_then(Value::as_array)
        .map(|changes| {
            changes
                .iter()
                .filter_map(|c| c.get("path").and_then(Value::as_str))
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

/// A short label for a command-execution approval (the mediator records it
/// as the auto-decline's summary; it is never executed). Falls back to a
/// generic label when the params carry no command.
pub fn command_summary(params: &Value) -> String {
    match params.get("command") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join(" "),
        _ => "command execution".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Incoming message classification (Sidecar's #readLine, made testable)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    Response {
        id: i64,
        result: Result<Value, String>,
    },
    ServerRequest {
        id: i64,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
}

/// Classify one stdout line. `None` = not a protocol message (invalid JSON
/// or a shape with neither id nor method).
pub fn parse_line(line: &str) -> Option<Incoming> {
    let message: Value = serde_json::from_str(line).ok()?;
    let id = message.get("id").and_then(Value::as_i64);
    let method = message.get("method").and_then(Value::as_str);
    match (id, method) {
        (Some(id), None) => {
            if let Some(error) = message.get("error") {
                let msg = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("request failed")
                    .to_string();
                Some(Incoming::Response {
                    id,
                    result: Err(msg),
                })
            } else {
                Some(Incoming::Response {
                    id,
                    result: Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                })
            }
        }
        (Some(id), Some(method)) => Some(Incoming::ServerRequest {
            id,
            method: method.to_string(),
            params: message.get("params").cloned().unwrap_or(Value::Null),
        }),
        (None, Some(method)) => Some(Incoming::Notification {
            method: method.to_string(),
            params: message.get("params").cloned().unwrap_or(Value::Null),
        }),
        (None, None) => None,
    }
}

// ---------------------------------------------------------------------------
// Server-request routing through the mediator
// ---------------------------------------------------------------------------

/// What the adapter does with a server request after mediation.
#[derive(Debug, Clone, PartialEq)]
pub enum RpcReply {
    /// Answer the request now with this result value.
    Respond(Value),
    /// Protocol-reject the request now (distinct from a decline).
    Reject { code: i32, message: String },
    /// No answer yet: a human decision is pending (file-change approval).
    /// The mediator's approval id is the key the resolve command uses.
    Parked { approval_id: String },
}

/// Translate + mediate one server request. Auto-decisions answer at once;
/// an in-scope file change parks. Every outcome is recorded by the
/// mediator (in-memory log + catalogue when attached).
pub fn route_server_request(
    mediator: &mut Mediator,
    method: &str,
    params: &Value,
) -> (MediationOutcome, RpcReply) {
    let request = match method {
        "item/commandExecution/requestApproval" => MediationRequest::CommandExecution {
            summary: command_summary(params),
        },
        "item/fileChange/requestApproval" => MediationRequest::FileChange {
            paths: file_change_paths(params),
            reason: params
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        },
        other => MediationRequest::Other {
            method: other.to_string(),
        },
    };
    let outcome = mediator.mediate(request);
    let reply = match &outcome {
        MediationOutcome::AutoDeclined { .. } => {
            RpcReply::Respond(json!({ "decision": "decline" }))
        }
        MediationOutcome::Rejected { code, message } => RpcReply::Reject {
            code: *code,
            message: message.clone(),
        },
        MediationOutcome::Pending(approval) => RpcReply::Parked {
            approval_id: approval.id.clone(),
        },
    };
    (outcome, reply)
}

/// The app-server decision string for a human resolution: the protocol's
/// only two answers, mirroring the mediator's only two decisions.
pub fn decision_value(decision: HumanDecision) -> Value {
    match decision {
        HumanDecision::AllowOnce => json!({ "decision": "accept" }),
        HumanDecision::Decline => json!({ "decision": "decline" }),
    }
}

// ---------------------------------------------------------------------------
// UI events
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum AgentPaneEvent {
    Connection {
        connected: bool,
        error: Option<String>,
    },
    Delta {
        delta: String,
    },
    MessageComplete {
        text: String,
    },
    ToolStatus {
        title: String,
        status: String,
    },
    TurnStarted,
    TurnCompleted {
        status: String,
    },
    /// An in-scope file change awaits the human (OM-30 renders the card).
    Approval {
        approval: PendingApproval,
    },
    /// A request the mediator declined without asking (OM-30 explains it;
    /// never rendered as an askable card).
    AutoDeclined {
        kind: String,
        reason: String,
        message: String,
    },
    /// A request type the protocol layer rejected outright.
    Rejected {
        method: String,
        message: String,
    },
    ApprovalAnswered {
        id: String,
        decision: String,
    },
    Error {
        message: String,
    },
}

/// Translate a notification into a UI event (Sidecar's notification
/// mapping). `None` = a notification the pane does not surface.
pub fn notification_event(method: &str, params: &Value) -> Option<AgentPaneEvent> {
    match method {
        "item/agentMessage/delta" => Some(AgentPaneEvent::Delta {
            delta: params
                .get("delta")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        }),
        "item/completed" => {
            let item = params.get("item").cloned().unwrap_or(Value::Null);
            match item.get("type").and_then(Value::as_str) {
                Some("agentMessage") => {
                    let text = item
                        .get("text")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            item.get("content")
                                .and_then(Value::as_array)
                                .map(|parts| {
                                    parts
                                        .iter()
                                        .filter(|p| {
                                            p.get("type").and_then(Value::as_str) == Some("text")
                                        })
                                        .filter_map(|p| p.get("text").and_then(Value::as_str))
                                        .collect::<Vec<_>>()
                                        .join("")
                                })
                                .unwrap_or_default()
                        });
                    Some(AgentPaneEvent::MessageComplete { text })
                }
                Some("commandExecution") => Some(AgentPaneEvent::ToolStatus {
                    title: item
                        .get("command")
                        .and_then(Value::as_str)
                        .unwrap_or("Command completed")
                        .to_string(),
                    status: item
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("completed")
                        .to_string(),
                }),
                Some("fileChange") => Some(AgentPaneEvent::ToolStatus {
                    title: "File changes".to_string(),
                    status: item
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("completed")
                        .to_string(),
                }),
                _ => None,
            }
        }
        "turn/started" => Some(AgentPaneEvent::TurnStarted),
        "turn/completed" => Some(AgentPaneEvent::TurnCompleted {
            status: params
                .get("turn")
                .and_then(|t| t.get("status"))
                .and_then(Value::as_str)
                .unwrap_or("completed")
                .to_string(),
        }),
        "error" => Some(AgentPaneEvent::Error {
            message: params
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("Codex reported an error.")
                .to_string(),
        }),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// The app-server process client
// ---------------------------------------------------------------------------

type ResponseSink = mpsc::Sender<Result<Value, String>>;

/// A running `codex app-server` subprocess speaking newline JSON-RPC on
/// stdio. Requests are answered by the reader thread; server requests and
/// notifications are handed to the session's dispatch callback.
pub struct CodexServer {
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    pending: Mutex<HashMap<i64, ResponseSink>>,
    next_id: AtomicI64,
    stderr_tail: Arc<Mutex<String>>,
}

impl CodexServer {
    /// Spawn the server and start the reader thread. `on_incoming` runs on
    /// the reader thread for every server request / notification;
    /// `on_close` runs once when stdout ends (process exit or pipe break).
    pub fn spawn<F, C>(on_incoming: F, on_close: C) -> Result<Arc<Self>, String>
    where
        F: Fn(Incoming) + Send + 'static,
        C: Fn() + Send + 'static,
    {
        let (program, via_shell) = resolve_codex_command();
        let mut cmd = if via_shell {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(&program);
            c
        } else {
            Command::new(&program)
        };
        cmd.args(["app-server", "--listen", "stdio://"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("cannot start the Codex app-server ({program}): {e}"))?;
        let stdin = child.stdin.take().ok_or("app-server stdin unavailable")?;
        let stdout = child.stdout.take().ok_or("app-server stdout unavailable")?;
        let stderr = child.stderr.take().ok_or("app-server stderr unavailable")?;

        let stderr_tail = Arc::new(Mutex::new(String::new()));
        {
            let tail = Arc::clone(&stderr_tail);
            std::thread::Builder::new()
                .name("codex-app-server-stderr".into())
                .spawn(move || {
                    let mut reader = BufReader::new(stderr);
                    let mut buf = Vec::new();
                    loop {
                        buf.clear();
                        match reader.read_until(b'\n', &mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                if let Ok(mut t) = tail.lock() {
                                    t.push_str(&String::from_utf8_lossy(&buf));
                                    if t.len() > 2048 {
                                        let cut = t.len() - 2048;
                                        t.drain(..cut);
                                    }
                                }
                            }
                        }
                    }
                })
                .map_err(|e| format!("cannot start stderr reader: {e}"))?;
        }

        let server = Arc::new(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicI64::new(1),
            stderr_tail,
        });

        {
            let server_ref = Arc::clone(&server);
            std::thread::Builder::new()
                .name("codex-app-server-reader".into())
                .spawn(move || {
                    let mut reader = BufReader::new(stdout);
                    let mut line = String::new();
                    loop {
                        line.clear();
                        match reader.read_line(&mut line) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                let trimmed = line.trim();
                                if trimmed.is_empty() {
                                    continue;
                                }
                                match parse_line(trimmed) {
                                    Some(Incoming::Response { id, result }) => {
                                        server_ref.complete(id, result);
                                    }
                                    Some(other) => on_incoming(other),
                                    None => on_incoming(Incoming::Notification {
                                        method: "__protocol_error".to_string(),
                                        params: json!({ "message": "Codex app-server returned invalid JSON." }),
                                    }),
                                }
                            }
                        }
                    }
                    server_ref.fail_all("Codex app-server exited.");
                    on_close();
                })
                .map_err(|e| format!("cannot start app-server reader: {e}"))?;
        }
        Ok(server)
    }

    fn write_message(&self, message: &Value) -> Result<(), String> {
        let mut stdin = self.stdin.lock().map_err(|_| "app-server stdin poisoned")?;
        writeln!(stdin, "{message}").map_err(|e| format!("cannot write to app-server: {e}"))?;
        stdin
            .flush()
            .map_err(|e| format!("cannot flush app-server stdin: {e}"))
    }

    /// Send a request and wait for its response (Sidecar's timeouts:
    /// 45 s initialize, 60 s default — callers pass the value).
    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.pending
            .lock()
            .map_err(|_| "app-server pending map poisoned")?
            .insert(id, tx);
        if let Err(e) = self.write_message(&json!({ "id": id, "method": method, "params": params }))
        {
            if let Ok(mut p) = self.pending.lock() {
                p.remove(&id);
            }
            return Err(e);
        }
        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                if let Ok(mut p) = self.pending.lock() {
                    p.remove(&id);
                }
                Err(format!("Codex app-server request timed out: {method}"))
            }
        }
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.write_message(&json!({ "method": method, "params": params }))
    }

    /// Answer a server request (approval decisions land here).
    pub fn respond(&self, id: i64, result: Value) -> Result<(), String> {
        self.write_message(&json!({ "id": id, "result": result }))
    }

    /// Protocol-reject a server request.
    pub fn reject(&self, id: i64, code: i32, message: &str) -> Result<(), String> {
        self.write_message(&json!({ "id": id, "error": { "code": code, "message": message } }))
    }

    fn complete(&self, id: i64, result: Result<Value, String>) {
        if let Ok(mut pending) = self.pending.lock() {
            if let Some(tx) = pending.remove(&id) {
                let _ = tx.send(result);
            }
        }
    }

    fn fail_all(&self, message: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            for (_, tx) in pending.drain() {
                let _ = tx.send(Err(message.to_string()));
            }
        }
    }

    /// The last stderr output, control characters flattened (Sidecar's
    /// diagnostic tail), for surfacing spawn failures.
    pub fn diagnostic_stderr(&self) -> String {
        let raw = self
            .stderr_tail
            .lock()
            .map(|t| t.clone())
            .unwrap_or_default();
        let cleaned: String = raw
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        let trimmed = cleaned.trim();
        let tail: Vec<char> = trimmed.chars().rev().take(400).collect();
        tail.into_iter().rev().collect()
    }

    /// Terminate the subprocess (tree kill on Windows, as Sidecar does).
    pub fn stop(&self) {
        #[cfg(windows)]
        {
            let pid = self.child.lock().ok().map(|c| c.id());
            if let Some(pid) = pid {
                let _ = Command::new("taskkill.exe")
                    .args(["/pid", &pid.to_string(), "/t", "/f"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
        }
    }
}

/// Resolve the Codex command the way Sidecar does: `CODEX_CLI_PATH`,
/// then the Windows install locations, then plain `codex` on PATH.
/// Returns (program, needs `cmd /C` because it is a .cmd/.bat shim).
pub fn resolve_codex_command() -> (String, bool) {
    if let Ok(p) = std::env::var("CODEX_CLI_PATH") {
        let p = p.trim().to_string();
        if !p.is_empty() {
            let lower = p.to_ascii_lowercase();
            return (p, lower.ends_with(".cmd") || lower.ends_with(".bat"));
        }
    }
    #[cfg(windows)]
    {
        if let Some(found) = resolve_codex_command_windows() {
            let lower = found.to_ascii_lowercase();
            return (found, lower.ends_with(".cmd") || lower.ends_with(".bat"));
        }
    }
    ("codex".to_string(), false)
}

#[cfg(windows)]
fn resolve_codex_command_windows() -> Option<String> {
    let home = std::env::var("USERPROFILE").ok()?;
    let mut candidates = vec![
        format!("{home}\\bin\\codex.cmd"),
        format!(
            "{}\\npm\\codex.cmd",
            std::env::var("APPDATA").unwrap_or_else(|_| format!("{home}\\AppData\\Roaming"))
        ),
    ];
    let local = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| format!("{home}\\AppData\\Local"));
    let desktop_bin = PathBuf::from(format!("{local}\\OpenAI\\Codex\\bin"));
    if let Ok(entries) = std::fs::read_dir(&desktop_bin) {
        let mut versions: Vec<(PathBuf, std::time::SystemTime)> = entries
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| {
                let mtime = e
                    .metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::UNIX_EPOCH);
                (e.path().join("codex.exe"), mtime)
            })
            .collect();
        versions.sort_by_key(|(_, mtime)| *mtime);
        for (path, _) in versions.into_iter().rev() {
            candidates.push(path.to_string_lossy().to_string());
        }
    }
    candidates.into_iter().find(|c| Path::new(c).exists())
}

// ---------------------------------------------------------------------------
// Session core: mediator + parked approvals + lifecycle, behind one lock
// ---------------------------------------------------------------------------

/// Everything the dispatch path and the commands share. The mediator is
/// only ever touched under this lock, so a human resolve and a fresh
/// server request can never interleave.
pub struct SessionCore {
    pub mediator: Mediator,
    /// Mediator approval id → app-server request id awaiting its answer.
    parked: HashMap<String, i64>,
    /// Mediator approval id → the approval as surfaced (for status).
    parked_approvals: HashMap<String, PendingApproval>,
    pub thread_id: Option<String>,
    pub busy: bool,
}

impl SessionCore {
    pub fn new(mediator: Mediator) -> Self {
        Self {
            mediator,
            parked: HashMap::new(),
            parked_approvals: HashMap::new(),
            thread_id: None,
            busy: false,
        }
    }

    /// Handle one server request: mediate, answer auto-decisions at once,
    /// park pendings, and describe what the UI should show.
    pub fn handle_server_request(
        &mut self,
        server: &CodexServer,
        id: i64,
        method: &str,
        params: &Value,
    ) -> Option<AgentPaneEvent> {
        let (outcome, reply) = route_server_request(&mut self.mediator, method, params);
        match (outcome, reply) {
            (MediationOutcome::Pending(approval), RpcReply::Parked { approval_id }) => {
                self.parked.insert(approval_id.clone(), id);
                self.parked_approvals.insert(approval_id, approval.clone());
                Some(AgentPaneEvent::Approval { approval })
            }
            (MediationOutcome::AutoDeclined { reason }, RpcReply::Respond(value)) => {
                let _ = server.respond(id, value);
                let message = if method == "item/commandExecution/requestApproval" {
                    "A command asked to expand the agent workspace permissions, so it was declined. Commands are never approved in the agent pane."
                        .to_string()
                } else {
                    "A file change fell outside the fixed workspace scope, so it was declined."
                        .to_string()
                };
                Some(AgentPaneEvent::AutoDeclined {
                    kind: method.to_string(),
                    reason,
                    message,
                })
            }
            (MediationOutcome::Rejected { .. }, RpcReply::Reject { code, message }) => {
                let _ = server.reject(id, code, &message);
                Some(AgentPaneEvent::Rejected {
                    method: method.to_string(),
                    message,
                })
            }
            _ => None,
        }
    }

    /// Resolve a parked approval with the human's decision and answer the
    /// app-server. Consumes the approval (mediator rule 5).
    pub fn resolve_approval(
        &mut self,
        server: &CodexServer,
        approval_id: &str,
        decision: HumanDecision,
    ) -> Result<String, String> {
        let rpc_id = self
            .parked
            .remove(approval_id)
            .ok_or_else(|| format!("approval is no longer pending: {approval_id}"))?;
        self.parked_approvals.remove(approval_id);
        self.mediator.resolve(approval_id, decision)?;
        server.respond(rpc_id, decision_value(decision))?;
        Ok(match decision {
            HumanDecision::AllowOnce => "allow-once",
            HumanDecision::Decline => "declined",
        }
        .to_string())
    }

    /// The currently parked approvals, as surfaced to the UI.
    pub fn pending_approvals(&self) -> Vec<PendingApproval> {
        self.parked_approvals.values().cloned().collect()
    }

    pub fn can_submit_turn(&self) -> bool {
        self.mediator.can_submit_turn()
    }
}

/// Record a session/turn lifecycle outcome in the catalogue's audit table
/// (kind + outcome + thread id only — never contents). Best-effort by
/// design: a catalogue write failure must never break the pane.
pub fn record_lifecycle(app_data_dir: &Path, kind: &str, outcome: &str, thread_id: Option<&str>) {
    if let Ok(cat) = Catalogue::open(&catalogue_path(app_data_dir)) {
        let reason = thread_id.map(|t| format!("thread {t}")).unwrap_or_default();
        let _ = cat.record_mediation_event(kind, outcome, &[], &reason);
    }
}

/// Extract a thread id from a thread/start or thread/resume result
/// (Sidecar: `result.thread || result`, then `.id`).
pub fn thread_id_of(result: &Value) -> Option<String> {
    result
        .get("thread")
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .or_else(|| result.get("id").and_then(Value::as_str))
        .map(str::to_string)
}

/// Rebuild display history from a thread/read result (Sidecar's mapping:
/// userMessage + agentMessage items, text parts only).
pub fn history_messages(read_result: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    if let Some(turns) = read_result
        .get("thread")
        .and_then(|t| t.get("turns"))
        .and_then(Value::as_array)
    {
        for turn in turns {
            if let Some(items) = turn.get("items").and_then(Value::as_array) {
                for item in items {
                    match item.get("type").and_then(Value::as_str) {
                        Some("userMessage") => {
                            let text = item
                                .get("content")
                                .and_then(Value::as_array)
                                .map(|parts| {
                                    parts
                                        .iter()
                                        .filter(|p| {
                                            p.get("type").and_then(Value::as_str) == Some("text")
                                        })
                                        .filter_map(|p| p.get("text").and_then(Value::as_str))
                                        .collect::<Vec<_>>()
                                        .join("")
                                })
                                .unwrap_or_default();
                            out.push(("user".to_string(), text));
                        }
                        Some("agentMessage") => {
                            let text = item
                                .get("text")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| {
                                    item.get("content")
                                        .and_then(Value::as_array)
                                        .map(|parts| {
                                            parts
                                                .iter()
                                                .filter(|p| {
                                                    p.get("type").and_then(Value::as_str)
                                                        == Some("text")
                                                })
                                                .filter_map(|p| {
                                                    p.get("text").and_then(Value::as_str)
                                                })
                                                .collect::<Vec<_>>()
                                                .join("")
                                        })
                                        .unwrap_or_default()
                                });
                            out.push(("assistant".to_string(), text));
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mediation::Scope;

    fn mediator() -> Mediator {
        Mediator::new(Scope::new(PathBuf::from("/workspace/project")))
    }

    #[test]
    fn parse_line_classifies_all_three_shapes() {
        match parse_line(r#"{"id":7,"result":{"ok":true}}"#) {
            Some(Incoming::Response { id, result }) => {
                assert_eq!(id, 7);
                assert_eq!(result.unwrap()["ok"], true);
            }
            other => panic!("expected response, got {other:?}"),
        }
        match parse_line(r#"{"id":8,"error":{"message":"boom"}}"#) {
            Some(Incoming::Response { result, .. }) => assert_eq!(result.unwrap_err(), "boom"),
            other => panic!("expected error response, got {other:?}"),
        }
        match parse_line(r#"{"id":9,"method":"item/fileChange/requestApproval","params":{}}"#) {
            Some(Incoming::ServerRequest { id, method, .. }) => {
                assert_eq!(id, 9);
                assert_eq!(method, "item/fileChange/requestApproval");
            }
            other => panic!("expected server request, got {other:?}"),
        }
        match parse_line(r#"{"method":"turn/started","params":{}}"#) {
            Some(Incoming::Notification { method, .. }) => assert_eq!(method, "turn/started"),
            other => panic!("expected notification, got {other:?}"),
        }
        assert!(parse_line("not json").is_none());
        assert!(parse_line(r#"{"unrelated":true}"#).is_none());
    }

    #[test]
    fn file_change_paths_come_from_changes_array() {
        let params = json!({ "changes": [
            { "path": "/workspace/project/a.txt", "kind": "update" },
            { "path": "/workspace/project/b.txt" },
            { "kind": "no-path" },
        ]});
        assert_eq!(
            file_change_paths(&params),
            vec![
                PathBuf::from("/workspace/project/a.txt"),
                PathBuf::from("/workspace/project/b.txt")
            ]
        );
        assert!(file_change_paths(&json!({})).is_empty());
    }

    #[test]
    fn command_summary_handles_string_array_and_missing() {
        assert_eq!(command_summary(&json!({ "command": "ls -la" })), "ls -la");
        assert_eq!(
            command_summary(&json!({ "command": ["git", "status"] })),
            "git status"
        );
        assert_eq!(command_summary(&json!({})), "command execution");
    }

    #[test]
    fn command_request_routes_to_auto_decline_with_decline_answer() {
        let mut m = mediator();
        let (outcome, reply) = route_server_request(
            &mut m,
            "item/commandExecution/requestApproval",
            &json!({ "command": "rm -rf /" }),
        );
        assert!(matches!(outcome, MediationOutcome::AutoDeclined { .. }));
        assert_eq!(reply, RpcReply::Respond(json!({ "decision": "decline" })));
    }

    #[test]
    fn in_scope_file_change_parks_with_the_mediator_approval_id() {
        let mut m = mediator();
        let (outcome, reply) = route_server_request(
            &mut m,
            "item/fileChange/requestApproval",
            &json!({ "reason": "edit", "changes": [{ "path": "/workspace/project/a.txt" }] }),
        );
        let MediationOutcome::Pending(p) = outcome else {
            panic!("expected pending")
        };
        assert_eq!(reply, RpcReply::Parked { approval_id: p.id });
        assert!(!m.can_submit_turn());
    }

    #[test]
    fn out_of_scope_file_change_auto_declines() {
        let mut m = mediator();
        let (outcome, reply) = route_server_request(
            &mut m,
            "item/fileChange/requestApproval",
            &json!({ "changes": [{ "path": "/etc/passwd" }] }),
        );
        assert!(matches!(outcome, MediationOutcome::AutoDeclined { .. }));
        assert_eq!(reply, RpcReply::Respond(json!({ "decision": "decline" })));
    }

    #[test]
    fn empty_file_change_auto_declines() {
        let mut m = mediator();
        let (outcome, _) = route_server_request(
            &mut m,
            "item/fileChange/requestApproval",
            &json!({ "changes": [] }),
        );
        assert!(matches!(outcome, MediationOutcome::AutoDeclined { .. }));
    }

    #[test]
    fn unknown_method_is_protocol_rejected() {
        let mut m = mediator();
        let (outcome, reply) = route_server_request(&mut m, "item/somethingElse", &json!({}));
        assert!(matches!(
            outcome,
            MediationOutcome::Rejected { code: -32601, .. }
        ));
        match reply {
            RpcReply::Reject { code, .. } => assert_eq!(code, -32601),
            other => panic!("expected reject, got {other:?}"),
        }
    }

    #[test]
    fn decision_values_are_the_protocols_only_two_answers() {
        assert_eq!(
            decision_value(HumanDecision::AllowOnce),
            json!({ "decision": "accept" })
        );
        assert_eq!(
            decision_value(HumanDecision::Decline),
            json!({ "decision": "decline" })
        );
    }

    #[test]
    fn sandbox_policy_is_workspace_write_no_network() {
        let p = sandbox_policy(Path::new("/workspace/project"));
        assert_eq!(p["type"], "workspaceWrite");
        assert_eq!(p["writableRoots"], json!(["/workspace/project"]));
        assert_eq!(p["networkAccess"], false);
    }

    #[test]
    fn thread_params_fix_scope_and_omit_model() {
        let start = thread_start_params(Path::new("/workspace/project"));
        assert_eq!(start["sandbox"], "workspace-write");
        assert_eq!(start["approvalPolicy"], "on-request");
        assert_eq!(start["config"]["default_permissions"], ":workspace");
        assert!(
            start.get("model").is_none(),
            "the fork rides the user's Codex default model"
        );
        let turn = turn_start_params(Path::new("/workspace/project"), "t1", "hello");
        assert_eq!(turn["threadId"], "t1");
        assert_eq!(turn["input"], json!([{ "type": "text", "text": "hello" }]));
    }

    #[test]
    fn notification_translation_matches_sidecar_taxonomy() {
        match notification_event("item/agentMessage/delta", &json!({ "delta": "hi" })) {
            Some(AgentPaneEvent::Delta { delta }) => assert_eq!(delta, "hi"),
            other => panic!("expected delta, got {other:?}"),
        }
        match notification_event(
            "item/completed",
            &json!({ "item": { "type": "agentMessage", "text": "done" } }),
        ) {
            Some(AgentPaneEvent::MessageComplete { text }) => assert_eq!(text, "done"),
            other => panic!("expected message-complete, got {other:?}"),
        }
        match notification_event(
            "turn/completed",
            &json!({ "turn": { "status": "completed" } }),
        ) {
            Some(AgentPaneEvent::TurnCompleted { status }) => assert_eq!(status, "completed"),
            other => panic!("expected turn-completed, got {other:?}"),
        }
        assert!(notification_event("thread/started", &json!({})).is_none());
    }

    #[test]
    fn thread_id_and_history_extraction() {
        assert_eq!(
            thread_id_of(&json!({ "thread": { "id": "abc" } })).as_deref(),
            Some("abc")
        );
        assert_eq!(
            thread_id_of(&json!({ "id": "xyz" })).as_deref(),
            Some("xyz")
        );
        let read = json!({ "thread": { "turns": [
            { "items": [
                { "type": "userMessage", "content": [{ "type": "text", "text": "hi" }] },
                { "type": "agentMessage", "text": "hello" },
            ]},
        ]}});
        assert_eq!(
            history_messages(&read),
            vec![
                ("user".to_string(), "hi".to_string()),
                ("assistant".to_string(), "hello".to_string()),
            ]
        );
    }
}
