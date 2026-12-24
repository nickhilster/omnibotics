//! Tauri command surface for the agent pane (OM-29 + OM-30).
//!
//! One mediated Codex session at a time. Starting fixes the scope to the
//! chosen workspace (OM-26: fixed before the run, never widened), spawns
//! the app-server, and routes every server request through the mediator;
//! approvals surface as `agent-pane-event` UI events and are resolved
//! ONLY as allow-once or decline (OM-30 — no other decision exists to
//! send). Nothing here writes into any provider store: the app-server is
//! Codex's own process, driven over stdio.

use crate::agent_pane::{
    history_messages, notification_event, record_lifecycle, thread_id_of, turn_start_params,
    AgentPaneEvent, CodexServer, Incoming, SessionCore, AGENT_PANE_EVENT, MAX_MESSAGE_CHARS,
};
use crate::mediation::{HumanDecision, Mediator, PendingApproval, Scope};
use crate::task_catalogue::{catalogue_path, Catalogue};
use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct AgentSession {
    server: Arc<CodexServer>,
    core: Arc<Mutex<SessionCore>>,
    workspace: PathBuf,
    app_data_dir: PathBuf,
    alive: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct AgentPaneState(pub Mutex<Option<AgentSession>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessage {
    pub role: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPaneStartResult {
    pub thread_id: String,
    pub workspace: String,
    pub messages: Vec<AgentMessage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPaneStatus {
    pub connected: bool,
    pub thread_id: Option<String>,
    pub workspace: Option<String>,
    pub busy: bool,
    pub can_submit_turn: bool,
    pub pending_approvals: Vec<PendingApproval>,
}

fn emit(app: &AppHandle, event: AgentPaneEvent) {
    let _ = app.emit(AGENT_PANE_EVENT, event);
}

fn open_catalogue(app: &AppHandle) -> Result<(Catalogue, PathBuf), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    let cat = Catalogue::open(&catalogue_path(&dir))?;
    Ok((cat, dir))
}

#[tauri::command]
pub async fn agent_pane_start(
    app: AppHandle,
    state: State<'_, AgentPaneState>,
    workspace: String,
    resume_thread_id: Option<String>,
) -> Result<AgentPaneStartResult, String> {
    let workspace_path = PathBuf::from(&workspace);
    if !workspace_path.is_dir() {
        return Err(format!("workspace is not an available folder: {workspace}"));
    }
    {
        let guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
        if guard.is_some() {
            return Err(
                "an agent session is already active — stop it before starting another".into(),
            );
        }
    }
    let (catalogue, app_data_dir) = open_catalogue(&app)?;
    let mediator = Mediator::with_catalogue(Scope::new(workspace_path.clone()), catalogue);
    let core = Arc::new(Mutex::new(SessionCore::new(mediator)));
    let alive = Arc::new(AtomicBool::new(true));

    // The dispatch callback needs the server handle (to answer requests),
    // which exists only after spawn returns — fill the slot immediately
    // after; the server cannot send requests before `initialize`, which
    // happens after the slot is set.
    let server_slot: Arc<Mutex<Option<Arc<CodexServer>>>> = Arc::new(Mutex::new(None));
    let server = {
        let core_cb = Arc::clone(&core);
        let slot_cb = Arc::clone(&server_slot);
        let app_cb = app.clone();
        let dir_cb = app_data_dir.clone();
        let alive_cb = Arc::clone(&alive);
        let app_close = app.clone();
        let dir_close = app_data_dir.clone();
        CodexServer::spawn(
            move |incoming| match incoming {
                Incoming::ServerRequest { id, method, params } => {
                    let server = slot_cb.lock().ok().and_then(|s| s.clone());
                    match server {
                        Some(server) => {
                            let event = core_cb
                                .lock()
                                .ok()
                                .and_then(|mut core| core.handle_server_request(&server, id, &method, &params));
                            if let Some(event) = event {
                                emit(&app_cb, event);
                            }
                        }
                        None => emit(
                            &app_cb,
                            AgentPaneEvent::Error {
                                message: "an agent request arrived before the pane was ready and was not answered".into(),
                            },
                        ),
                    }
                }
                Incoming::Notification { method, params } => {
                    if method == "__protocol_error" {
                        emit(
                            &app_cb,
                            AgentPaneEvent::Error {
                                message: "Codex app-server returned invalid JSON.".into(),
                            },
                        );
                        return;
                    }
                    if let Some(event) = notification_event(&method, &params) {
                        match &event {
                            AgentPaneEvent::TurnStarted => {
                                if let Ok(mut core) = core_cb.lock() {
                                    core.busy = true;
                                }
                            }
                            AgentPaneEvent::TurnCompleted { status } => {
                                let thread_id = if let Ok(mut core) = core_cb.lock() {
                                    core.busy = false;
                                    core.thread_id.clone()
                                } else {
                                    None
                                };
                                record_lifecycle(
                                    &dir_cb,
                                    "agent-turn",
                                    status,
                                    thread_id.as_deref(),
                                );
                            }
                            _ => {}
                        }
                        emit(&app_cb, event);
                    }
                }
                Incoming::Response { .. } => {}
            },
            move || {
                alive_cb.store(false, Ordering::SeqCst);
                record_lifecycle(&dir_close, "agent-session", "disconnected", None);
                emit(
                    &app_close,
                    AgentPaneEvent::Connection {
                        connected: false,
                        error: Some("Codex app-server disconnected.".into()),
                    },
                );
            },
        )?
    };
    if let Ok(mut slot) = server_slot.lock() {
        *slot = Some(Arc::clone(&server));
    }

    let session = AgentSession {
        server: Arc::clone(&server),
        core: Arc::clone(&core),
        workspace: workspace_path.clone(),
        app_data_dir: app_data_dir.clone(),
        alive: Arc::clone(&alive),
    };
    // Store the session before the handshake so a failure path can stop it
    // through the normal stop command; rolled back below on error.
    {
        let mut guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
        *guard = Some(session);
    }

    let resuming = resume_thread_id.is_some();
    let workspace_for_run = workspace_path.clone();
    let server_for_run = Arc::clone(&server);
    let core_for_run = Arc::clone(&core);
    let run =
        tauri::async_runtime::spawn_blocking(move || -> Result<AgentPaneStartResult, String> {
            server_for_run.request(
                "initialize",
                json!({
                    "clientInfo": {
                        "name": "omnibotics",
                        "title": "Omnibotics Agent Pane",
                        "version": env!("CARGO_PKG_VERSION"),
                    }
                }),
                Duration::from_secs(45),
            )?;
            server_for_run.notify("initialized", json!({}))?;
            let (result, messages) = match resume_thread_id {
                Some(thread_id) => {
                    let result = server_for_run.request(
                        "thread/resume",
                        crate::agent_pane::thread_resume_params(&workspace_for_run, &thread_id),
                        Duration::from_secs(60),
                    )?;
                    let read = server_for_run.request(
                        "thread/read",
                        json!({ "threadId": thread_id, "includeTurns": true }),
                        Duration::from_secs(60),
                    )?;
                    let messages = history_messages(&read)
                        .into_iter()
                        .map(|(role, text)| AgentMessage { role, text })
                        .collect();
                    (result, messages)
                }
                None => {
                    let result = server_for_run.request(
                        "thread/start",
                        crate::agent_pane::thread_start_params(&workspace_for_run),
                        Duration::from_secs(60),
                    )?;
                    (result, Vec::new())
                }
            };
            let thread_id = thread_id_of(&result)
                .ok_or_else(|| "Codex did not return a thread ID.".to_string())?;
            if let Ok(mut core) = core_for_run.lock() {
                core.thread_id = Some(thread_id.clone());
            }
            Ok(AgentPaneStartResult {
                thread_id,
                workspace: workspace_for_run.to_string_lossy().to_string(),
                messages,
            })
        })
        .await
        .map_err(|e| format!("agent start join error: {e}"))?;

    match run {
        Ok(result) => {
            record_lifecycle(
                &app_data_dir,
                "agent-session",
                if resuming { "resumed" } else { "started" },
                Some(&result.thread_id),
            );
            emit(
                &app,
                AgentPaneEvent::Connection {
                    connected: true,
                    error: None,
                },
            );
            Ok(result)
        }
        Err(e) => {
            let detail = server.diagnostic_stderr();
            if let Ok(mut guard) = state.0.lock() {
                *guard = None;
            }
            server.stop();
            Err(if detail.is_empty() {
                e
            } else {
                format!("{e} ({detail})")
            })
        }
    }
}

#[tauri::command]
pub async fn agent_pane_send(
    app: AppHandle,
    state: State<'_, AgentPaneState>,
    text: String,
) -> Result<(), String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("enter a message first".into());
    }
    if text.chars().count() > MAX_MESSAGE_CHARS {
        return Err(format!(
            "message is limited to {MAX_MESSAGE_CHARS} characters"
        ));
    }
    let (server, core, workspace, app_data_dir) = {
        let guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
        let session = guard.as_ref().ok_or("start an agent session first")?;
        (
            Arc::clone(&session.server),
            Arc::clone(&session.core),
            session.workspace.clone(),
            session.app_data_dir.clone(),
        )
    };
    let thread_id = {
        let mut core = core.lock().map_err(|_| "agent session poisoned")?;
        let thread_id = core
            .thread_id
            .clone()
            .ok_or("the agent session has no thread yet")?;
        if core.busy {
            return Err("wait for the current Codex response to finish".into());
        }
        if !core.can_submit_turn() {
            return Err("resolve the pending approval before sending another message".into());
        }
        core.busy = true;
        thread_id
    };
    record_lifecycle(&app_data_dir, "agent-turn", "started", Some(&thread_id));
    let params = turn_start_params(&workspace, &thread_id, &text);
    let sent = tauri::async_runtime::spawn_blocking(move || {
        server.request("turn/start", params, Duration::from_secs(60))
    })
    .await
    .map_err(|e| format!("agent send join error: {e}"))?;
    if let Err(e) = sent {
        if let Ok(mut core) = core.lock() {
            core.busy = false;
        }
        record_lifecycle(&app_data_dir, "agent-turn", "failed", Some(&thread_id));
        return Err(e);
    }
    let _ = app;
    Ok(())
}

#[tauri::command]
pub async fn agent_pane_interrupt(state: State<'_, AgentPaneState>) -> Result<(), String> {
    let (server, core) = {
        let guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
        let session = guard.as_ref().ok_or("start an agent session first")?;
        (Arc::clone(&session.server), Arc::clone(&session.core))
    };
    let thread_id = {
        let core = core.lock().map_err(|_| "agent session poisoned")?;
        if !core.busy {
            return Err("there is no active Codex response to interrupt".into());
        }
        core.thread_id
            .clone()
            .ok_or("the agent session has no thread yet")?
    };
    tauri::async_runtime::spawn_blocking(move || {
        server.request(
            "turn/interrupt",
            json!({ "threadId": thread_id }),
            Duration::from_secs(60),
        )
    })
    .await
    .map_err(|e| format!("agent interrupt join error: {e}"))?
    .map(|_| ())
}

/// Resolve a pending approval. `decision` accepts ONLY "allow-once" or
/// "decline" — the mediator's two human decisions; anything else is
/// refused here, so an always-allow can never be sent (OM-30).
#[tauri::command]
pub async fn agent_pane_resolve(
    app: AppHandle,
    state: State<'_, AgentPaneState>,
    approval_id: String,
    decision: String,
) -> Result<String, String> {
    let decision = match decision.as_str() {
        "allow-once" => HumanDecision::AllowOnce,
        "decline" => HumanDecision::Decline,
        other => return Err(format!("unsupported approval decision: {other}")),
    };
    let (server, core) = {
        let guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
        let session = guard.as_ref().ok_or("start an agent session first")?;
        (Arc::clone(&session.server), Arc::clone(&session.core))
    };
    let label = {
        let mut core = core.lock().map_err(|_| "agent session poisoned")?;
        core.resolve_approval(&server, &approval_id, decision)?
    };
    emit(
        &app,
        AgentPaneEvent::ApprovalAnswered {
            id: approval_id,
            decision: label.clone(),
        },
    );
    Ok(label)
}

#[tauri::command]
pub async fn agent_pane_stop(
    app: AppHandle,
    state: State<'_, AgentPaneState>,
) -> Result<bool, String> {
    let session = {
        let mut guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
        guard.take()
    };
    match session {
        None => Ok(false),
        Some(session) => {
            let thread_id = session.core.lock().ok().and_then(|c| c.thread_id.clone());
            record_lifecycle(
                &session.app_data_dir,
                "agent-session",
                "stopped",
                thread_id.as_deref(),
            );
            session.server.stop();
            emit(
                &app,
                AgentPaneEvent::Connection {
                    connected: false,
                    error: None,
                },
            );
            Ok(true)
        }
    }
}

#[tauri::command]
pub fn agent_pane_status(state: State<'_, AgentPaneState>) -> Result<AgentPaneStatus, String> {
    let guard = state.0.lock().map_err(|_| "agent pane state poisoned")?;
    match guard.as_ref() {
        None => Ok(AgentPaneStatus {
            connected: false,
            thread_id: None,
            workspace: None,
            busy: false,
            can_submit_turn: true,
            pending_approvals: Vec::new(),
        }),
        Some(session) => {
            let core = session.core.lock().map_err(|_| "agent session poisoned")?;
            Ok(AgentPaneStatus {
                connected: session.alive.load(Ordering::SeqCst),
                thread_id: core.thread_id.clone(),
                workspace: Some(session.workspace.to_string_lossy().to_string()),
                busy: core.busy,
                can_submit_turn: core.can_submit_turn(),
                pending_approvals: core.pending_approvals(),
            })
        }
    }
}
