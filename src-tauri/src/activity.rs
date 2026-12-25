//! Read-only activity evidence for OM-54. No process liveness is treated as a turn.
//! The wire fields correspond to agent-activity's normalized session rows.
use crate::commands::stats::session_files::open_history_file;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const FRESH_SECONDS: i64 = 120;
const RECENT_SECONDS: i64 = 3600;
const TAIL_BYTES: u64 = 384 * 1024;
const MAX_ROWS: usize = 64;
const MAX_ROWS_SQL: i64 = 64;
const MAX_PROJECT_ENTRIES: usize = 20_000;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRow {
    pub key: String,
    pub session_id: String,
    pub agent: String,
    pub title: String,
    pub state: String,
    pub activity: String,
    pub timestamp_ms: i64,
    pub evidence: String,
    pub reason: &'static str,
    pub completion_event_ms: Option<i64>,
    pub provider_activity: Option<&'static str>,
    pub attention_event_id: Option<String>,
    pub project: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySnapshot {
    pub rows: Vec<ActivityRow>,
    pub coverage: Vec<Coverage>,
    pub collected_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub agent: String,
    pub status: String,
    pub last_seen_ms: Option<i64>,
}

pub(crate) fn now_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_secs()).ok())
        .unwrap_or(0)
}

fn modified(path: &Path) -> Option<i64> {
    fs::symlink_metadata(path)
        .ok()
        .filter(std::fs::Metadata::is_file)?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_secs()).ok())
}

fn safe_label(value: Option<&str>, fallback: &str) -> String {
    value
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && s.chars().count() <= 115
                && !s.chars().any(char::is_control)
                && crate::task_catalogue::credential_preflight_match(s).is_none()
        })
        .unwrap_or(fallback)
        .to_owned()
}

fn row(
    agent: &str,
    id: &str,
    title: String,
    status: (&str, &str),
    stamp: i64,
    evidence: &str,
    project: Option<String>,
) -> ActivityRow {
    let (state, activity) = status;
    let normalized_id = if agent == "Claude" {
        Path::new(id)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
    } else {
        id
    };
    let key = format!(
        "{:x}",
        Sha256::digest(format!("{agent}\0{normalized_id}").as_bytes())
    );
    ActivityRow {
        key,
        session_id: if crate::task_catalogue::credential_preflight_match(id).is_some() {
            String::new()
        } else if agent == "Claude" {
            Path::new(id)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_owned()
        } else {
            id.to_owned()
        },
        agent: agent.into(),
        title,
        state: state.into(),
        activity: activity.into(),
        timestamp_ms: stamp.saturating_mul(1000),
        evidence: evidence.into(),
        reason: match (state, activity) {
            ("Ended", "Last turn ended") => "completed",
            ("Ended", _) => "ended",
            ("Working", _) => "working",
            ("Unconfirmed", _) => "stale",
            ("Check", _) => "issue",
            _ => "unknown",
        },
        completion_event_ms: None,
        provider_activity: None,
        attention_event_id: None,
        project: project.filter(|p| crate::task_catalogue::credential_preflight_match(p).is_none()),
    }
}

fn readonly_db(path: &Path) -> Result<Connection, ()> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
        return Err(());
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| ())?;
    conn.execute_batch("PRAGMA query_only=ON;")
        .map_err(|_| ())?;
    Ok(conn)
}

// Database paths are untrusted. Refuse indirection within the provider root
// and use the existing safe history opener to reject swapped links and pipes.
fn tail(path: &Path, root: &Path) -> Option<(Vec<Value>, i64)> {
    type CachedTail = (SystemTime, u64, Vec<Value>, i64);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedTail>>> = OnceLock::new();
    if path.extension()?.to_str()? != "jsonl" {
        return None;
    }
    let relative = path.strip_prefix(root).ok()?;
    if relative
        .components()
        .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return None;
    }
    let mut current = root.to_path_buf();
    if !fs::symlink_metadata(root).is_ok_and(|m| m.is_dir()) {
        return None;
    }
    for part in relative.components() {
        current.push(part.as_os_str());
        if fs::symlink_metadata(&current)
            .ok()?
            .file_type()
            .is_symlink()
        {
            return None;
        }
    }
    let mut file = open_history_file(path).ok()?;
    let meta = file.metadata().ok()?;
    let modified = meta.modified().ok()?;
    let cache = CACHE.get_or_init(Default::default);
    if let Ok(cache) = cache.lock() {
        if let Some((mtime, size, events, stamp)) = cache.get(path) {
            if *mtime == modified && *size == meta.len() {
                return Some((events.clone(), *stamp));
            }
        }
    }
    let stamp = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_secs();
    let stamp = i64::try_from(stamp).ok()?;
    let start = meta.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes).ok()?;
    let mut lines = bytes.split(|b| *b == b'\n');
    if start > 0 {
        lines.next();
    }
    // Only lifecycle fields are consumed. Raw records never leave this function.
    let events: Vec<Value> = lines
        .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        .filter_map(|v| {
            let kind = v.get("type")?.as_str()?;
            if kind == "event_msg" {
                let p = v.get("payload")?;
                let event = p.get("type")?.as_str()?;
                let item = p
                    .get("item")
                    .and_then(|i| i.get("type"))
                    .and_then(Value::as_str);
                let at = v.get("timestamp").and_then(Value::as_str)
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| t.timestamp());
                Some(serde_json::json!({"type": kind, "event": event, "item": item, "at": at}))
            } else if kind == "response_item" {
                let p = v.get("payload")?;
                let event = p.get("type")?.as_str()?;
                let call = p.get("call_id").and_then(Value::as_str)?;
                if call.is_empty() || call.len() > 256 { return None; }
                let at = v.get("timestamp").and_then(Value::as_str)
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| t.timestamp());
                if event == "function_call_output" || (event == "function_call" && p["name"] == "request_user_input") {
                    if event == "function_call" {
                        let args = p.get("arguments")?;
                        let parsed = if let Some(text) = args.as_str() {
                            serde_json::from_str::<Value>(text).ok()?
                        } else { args.clone() };
                        if !parsed["questions"].as_array().is_some_and(|questions|
                            questions.iter().any(|q| q["question"].as_str().is_some_and(|s| !s.trim().is_empty()))) {
                            return None;
                        }
                    }
                    Some(serde_json::json!({"inputEvent": event, "call": format!("{:x}", Sha256::digest(call.as_bytes())), "at": at}))
                } else { None }
            } else if kind == "ai-title" || kind == "custom-title" {
                let field = if kind == "ai-title" { "aiTitle" } else { "customTitle" };
                let title = safe_label(v.get(field).and_then(Value::as_str), "");
                (!title.is_empty()).then(|| serde_json::json!({"type": kind, "title": title}))
            } else if kind == "user" {
                let content = v.get("message").and_then(|m| m.get("content"));
                let text = content.is_some_and(|c| {
                    c.is_string()
                        || c.as_array().is_some_and(|a| {
                            a.iter()
                                .any(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        })
                });
                text.then(|| serde_json::json!({"type": "user", "cwd": v.get("cwd").and_then(Value::as_str)}))
            } else if kind == "assistant" {
                let stop = v.get("message")?.get("stop_reason")?.as_str()?;
                Some(serde_json::json!({"type": kind, "stop": stop, "cwd": v.get("cwd").and_then(Value::as_str)}))
            } else {
                None
            }
        })
        .collect();
    if let Ok(mut cache) = cache.lock() {
        if cache.len() >= 192 && !cache.contains_key(path) {
            cache.clear();
        }
        cache.insert(
            path.to_path_buf(),
            (modified, meta.len(), events.clone(), stamp),
        );
    }
    Some((events, stamp))
}

fn codex_state(events: &[Value], age: i64) -> (&'static str, &'static str) {
    let mut state = ("Recent", "Recent activity; active turn unconfirmed");
    for e in events {
        match e["event"].as_str().unwrap_or("") {
            "task_started" | "turn_started" => state = ("Working", "Turn started"),
            "task_complete" | "turn_completed" => state = ("Ended", "Last turn ended"),
            "turn_aborted" | "task_aborted" => state = ("Ended", "Last turn aborted"),
            "error" if state.0 == "Working" => state = ("Check", "Turn reported an issue"),
            "item_started" if state.0 == "Working" => {
                state = (
                    "Working",
                    match e["item"].as_str().unwrap_or("") {
                        "CommandExecution" | "command_execution" => "Running a terminal command",
                        "FileChange" | "file_change" => "Editing files",
                        "McpToolCall" | "mcp_tool_call" => "Using a tool",
                        "Reasoning" | "reasoning" => "Thinking",
                        _ => "Working on the session",
                    },
                );
            }
            "item_completed" if state.0 == "Working" => {
                state = ("Working", "Working on the session");
            }
            _ => {}
        }
    }
    if state.0 == "Working" && age > FRESH_SECONDS {
        ("Unconfirmed", "Turn started; no recent heartbeat")
    } else if state.0 == "Recent" && age > FRESH_SECONDS {
        ("Unconfirmed", "No recent lifecycle signal")
    } else {
        state
    }
}

fn codex_input(events: &[Value], now: i64) -> Option<i64> {
    let mut pending = HashMap::new();
    for event in events {
        if matches!(
            event["event"].as_str(),
            Some(
                "task_started"
                    | "turn_started"
                    | "task_complete"
                    | "turn_completed"
                    | "turn_aborted"
                    | "task_aborted"
            )
        ) {
            pending.clear();
        }
        let Some(call) = event["call"].as_str() else {
            continue;
        };
        match event["inputEvent"].as_str() {
            Some("function_call") => {
                if let Some(at) = event["at"].as_i64() {
                    pending.insert(call, at);
                }
            }
            Some("function_call_output") => {
                pending.remove(call);
            }
            _ => {}
        }
    }
    pending
        .into_values()
        .filter(|at| *at > 0 && *at <= now && now - *at <= FRESH_SECONDS)
        .max()
}

fn collect_codex(root: &Path, now: i64) -> Result<(Vec<ActivityRow>, Option<i64>), ()> {
    let conn = readonly_db(&root.join("state_5.sqlite"))?;
    let mut stmt = conn.prepare("SELECT id, rollout_path, title, cwd FROM threads WHERE coalesce(archived,0)=0 ORDER BY updated_at DESC LIMIT ?1").map_err(|_| ())?;
    let records = stmt
        .query_map([MAX_ROWS_SQL], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|_| ())?;
    let mut rows = Vec::new();
    let mut last = None;
    for record in records.flatten() {
        let (id, path, name, project) = record;
        let Some(path) = path else { continue };
        let Some((events, file_stamp)) = tail(Path::new(&path), &root.join("sessions")) else {
            continue;
        };
        let stamp = events
            .iter()
            .rev()
            .find_map(|e| {
                let kind = e["event"].as_str()?;
                if matches!(
                    kind,
                    "task_started"
                        | "turn_started"
                        | "task_complete"
                        | "turn_completed"
                        | "turn_aborted"
                        | "task_aborted"
                        | "error"
                        | "item_started"
                        | "item_completed"
                ) {
                    e["at"].as_i64()
                } else {
                    None
                }
            })
            .unwrap_or(file_stamp);
        let terminal = events
            .iter()
            .rev()
            .find_map(|e| {
                matches!(
                    e["event"].as_str(),
                    Some("task_complete" | "turn_completed" | "turn_aborted" | "task_aborted")
                )
                .then(|| e["at"].as_i64())
                .flatten()
            })
            .unwrap_or(0);
        let hook = crate::activity_codex::local_pending(&id, now)
            .into_iter()
            .filter(|(_, at)| *at > terminal)
            .max_by_key(|(_, at)| *at);
        let input = codex_input(&events, now);
        let observed_stamp = stamp
            .max(hook.as_ref().map_or(0, |(_, at)| *at))
            .max(input.unwrap_or(0));
        if stamp > now + 60 {
            continue;
        }
        last = Some(last.map_or(observed_stamp, |s: i64| s.max(observed_stamp)));
        if now - observed_stamp > RECENT_SECONDS {
            continue;
        }
        let (state, activity) = codex_state(&events, (now - stamp).max(0));
        let mut entry = row(
            "Codex",
            &id,
            safe_label(name.as_deref(), "Codex session"),
            (state, activity),
            stamp,
            "Codex turn lifecycle",
            project,
        );
        if activity == "Last turn ended" {
            entry.completion_event_ms = events
                .iter()
                .rev()
                .find_map(|e| match e["event"].as_str()? {
                    "task_complete" | "turn_completed" => e["at"].as_i64().map(|s| s * 1000),
                    "task_started" | "turn_started" | "turn_aborted" | "task_aborted" => Some(0),
                    _ => None,
                })
                .filter(|s| *s > 0);
        }
        let use_hook = hook
            .as_ref()
            .is_some_and(|(_, at)| input.as_ref().is_none_or(|t| at >= t));
        if use_hook {
            if let Some((event_id, at)) = hook {
                entry.state = "Requested".into();
                entry.activity = "Approval requested; outcome unconfirmed".into();
                entry.reason = "approval";
                entry.evidence = "Codex PermissionRequest hook".into();
                entry.timestamp_ms = at * 1000;
                entry.completion_event_ms = None;
                entry.attention_event_id = Some(event_id);
            }
        } else if let Some(at) = input {
            // The rollout records the request, but does not establish whether
            // the native client is blocking on a human response.
            entry.state = "Recent".into();
            entry.activity = "Input requested; blocking unconfirmed".into();
            entry.reason = "input";
            entry.evidence = "Codex request_user_input rollout".into();
            entry.timestamp_ms = at * 1000;
            entry.completion_event_ms = None;
        }
        rows.push(entry);
    }
    Ok((rows, last))
}

fn collect_hermes(root: &Path, now: i64) -> Result<(Vec<ActivityRow>, Option<i64>), ()> {
    let conn = readonly_db(&root.join("state.db"))?;
    // A lease is the only evidence of an active turn. Older schemas may lack it.
    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.title, s.cwd, s.ended_at, s.last_activity_at,
          (SELECT max(l.acquired_at) FROM session_turn_leases l
           WHERE l.conversation_id=s.id AND l.expires_at>?1)
         FROM sessions s WHERE coalesce(s.hidden,0)=0 AND
          (s.last_activity_at>?2 OR EXISTS(SELECT 1 FROM session_turn_leases l
           WHERE l.conversation_id=s.id AND l.expires_at>?1))
         ORDER BY s.last_activity_at DESC LIMIT ?3",
        )
        .map_err(|_| ())?;
    let recs = stmt
        .query_map(
            rusqlite::params![now, now - RECENT_SECONDS, MAX_ROWS_SQL],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                    r.get::<_, Option<f64>>(4)?,
                    r.get::<_, Option<f64>>(5)?,
                ))
            },
        )
        .map_err(|_| ())?;
    let mut rows = Vec::new();
    let mut last = None;
    for (id, title, project, ended, activity, lease) in recs.flatten() {
        let Some(stamp) = lease.or(activity) else {
            continue;
        };
        let stamp = stamp as i64;
        if stamp > now + 60 {
            continue;
        }
        last = Some(last.map_or(stamp, |s: i64| s.max(stamp)));
        let (state, text, evidence) = if lease.is_some() {
            ("Working", "Current turn lease held", "Hermes turn lease")
        } else if ended.is_some() {
            ("Ended", "Session ended", "Hermes session metadata")
        } else {
            (
                "Recent",
                "Recent activity; active turn unconfirmed",
                "Hermes session metadata",
            )
        };
        rows.push(row(
            "Hermes",
            &id,
            safe_label(title.as_deref(), "Hermes session"),
            (state, text),
            stamp,
            evidence,
            project,
        ));
    }
    if last.is_none() {
        last = conn
            .query_row(
                "SELECT max(last_activity_at) FROM sessions WHERE coalesce(hidden,0)=0",
                [],
                |r| r.get::<_, Option<f64>>(0),
            )
            .ok()
            .flatten()
            .map(|v| v as i64);
    }
    Ok((rows, last))
}

fn collect_claude(root: &Path, now: i64) -> Result<(Vec<ActivityRow>, Option<i64>, bool), ()> {
    let projects = root.join("projects");
    if !projects.is_dir() {
        return Err(());
    }
    if !fs::symlink_metadata(&projects).is_ok_and(|m| m.is_dir()) {
        return Err(());
    }
    let entries: Vec<_> = walkdir::WalkDir::new(&projects)
        .follow_links(false)
        .max_depth(3)
        .into_iter()
        .take(MAX_PROJECT_ENTRIES + 1)
        .collect();
    let partial = entries.len() > MAX_PROJECT_ENTRIES;
    let mut files: Vec<_> = entries
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file() && e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| modified(e.path()).map(|stamp| (stamp, e.into_path())))
        .collect();
    files.sort_by_key(|a| std::cmp::Reverse(a.0));
    let last = files.first().map(|f| f.0);
    let mut rows = Vec::new();
    for (stamp, path) in files.into_iter().take(MAX_ROWS) {
        if stamp > now + 60 || now - stamp > RECENT_SECONDS {
            continue;
        }
        let Some((events, stamp)) = tail(&path, &projects) else {
            continue;
        };
        let stop = events.iter().rev().find_map(|e| {
            if e.get("type").and_then(Value::as_str) == Some("user") {
                Some("new_turn")
            } else {
                e.get("stop").and_then(Value::as_str)
            }
        });
        let (state, activity) = if stop == Some("end_turn") {
            ("Ended", "Last recorded response ended")
        } else if now - stamp <= FRESH_SECONDS {
            ("Recent", "Recent activity; active turn unconfirmed")
        } else {
            ("Unconfirmed", "No recent lifecycle signal")
        };
        let project = events
            .iter()
            .rev()
            .find_map(|e| e.get("cwd").and_then(Value::as_str))
            .map(str::to_owned);
        let title = ["custom-title", "ai-title"].iter().find_map(|kind| {
            events.iter().rev().find_map(|e| {
                (e["type"].as_str() == Some(*kind))
                    .then(|| e["title"].as_str())
                    .flatten()
            })
        });
        rows.push(row(
            "Claude",
            &path.to_string_lossy(),
            safe_label(title, "Claude session"),
            (state, activity),
            stamp,
            "Claude response metadata",
            project,
        ));
    }
    Ok((rows, last, partial))
}

fn expire_reasons(rows: &mut [ActivityRow], now: i64) {
    for entry in rows {
        if now.saturating_sub(entry.timestamp_ms / 1000) > FRESH_SECONDS
            && entry.reason != "working"
        {
            entry.reason = "stale";
            entry.completion_event_ms = None;
        }
    }
}

fn sort_rows(rows: &mut [ActivityRow]) {
    rows.sort_by(|a, b| {
        let rank = |s: &str| match s {
            "Waiting" | "Requested" => 0,
            "Working" => 1,
            "Check" => 2,
            "Recent" => 3,
            "Unconfirmed" => 4,
            _ => 5,
        };
        rank(&a.state)
            .cmp(&rank(&b.state))
            .then_with(|| b.timestamp_ms.cmp(&a.timestamp_ms))
    });
}

pub fn collect_at(home: &Path, now: i64) -> ActivitySnapshot {
    let codex = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let hermes = std::env::var_os("HERMES_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if cfg!(windows) {
                dirs::data_local_dir()
                    .unwrap_or_else(|| home.into())
                    .join("hermes")
            } else {
                home.join(".hermes")
            }
        });
    let mut rows = Vec::new();
    let mut coverage = Vec::new();
    for (agent, result) in [
        (
            "Codex",
            collect_codex(&codex, now).map(|(r, l)| (r, l, false)),
        ),
        ("Claude", collect_claude(&home.join(".claude"), now)),
        (
            "Hermes",
            collect_hermes(&hermes, now).map(|(r, l)| (r, l, false)),
        ),
    ] {
        match result {
            Ok((mut found, last, partial)) => {
                rows.append(&mut found);
                coverage.push(Coverage {
                    agent: agent.into(),
                    status: if partial { "partial scan" } else { "available" }.into(),
                    last_seen_ms: last.map(|s| s * 1000),
                });
            }
            Err(()) => coverage.push(Coverage {
                agent: agent.into(),
                status: "unavailable".into(),
                last_seen_ms: None,
            }),
        }
    }
    expire_reasons(&mut rows, now);
    sort_rows(&mut rows);
    rows.truncate(MAX_ROWS);
    ActivitySnapshot {
        rows,
        coverage,
        collected_at_ms: now * 1000,
    }
}

#[tauri::command]
pub async fn get_live_activity() -> Result<ActivitySnapshot, String> {
    let home = crate::utils::home_dir().ok_or("Home directory unavailable")?;
    let live = claude_live::read().await;
    tauri::async_runtime::spawn_blocking(move || {
        let now = now_seconds();
        let mut snapshot = collect_at(&home, now);
        let live_available = live.is_some();
        if let Some(live) = live {
            claude_live::apply(&mut snapshot.rows, live, now);
        }
        sort_rows(&mut snapshot.rows);
        snapshot.rows.truncate(MAX_ROWS);
        snapshot.coverage.push(Coverage {
            agent: "Claude agent view".into(),
            status: if live_available {
                "available"
            } else {
                "unavailable"
            }
            .into(),
            last_seen_ms: live_available.then_some(now * 1000),
        });
        snapshot
    })
    .await
    .map_err(|_| "Activity collection failed".to_string())
}

#[path = "activity_claude_live.rs"]
mod claude_live;

/// Fixed text only. No session content is sent to the operating system.
#[tauri::command]
pub fn notify_session_completed(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title("Omnibotics")
        .body("A session completed a turn. Open Live activity to review it.")
        .show()
        .map_err(|_| "Desktop notification could not be delivered".to_string())
}

/// Fixed text only. The provider retains control of all permission decisions.
#[tauri::command]
pub fn notify_session_attention(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title("Omnibotics")
        .body("An agent requested approval or reported a need for attention. Open Live activity to review it.")
        .show()
        .map_err(|_| "Desktop notification could not be delivered".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Read-only smoke test against the current user's provider stores"]
    fn local_store_smoke() {
        let home = PathBuf::from(
            std::env::var_os("OMNIBOTICS_ACTIVITY_SMOKE_HOME")
                .expect("Set OMNIBOTICS_ACTIVITY_SMOKE_HOME to the home directory to inspect"),
        );
        let snapshot = collect_at(&home, now_seconds());
        assert_eq!(snapshot.coverage.len(), 3);
        assert!(snapshot.rows.len() <= MAX_ROWS);
        for coverage in &snapshot.coverage {
            println!(
                "{}: {} ({} rows)",
                coverage.agent,
                coverage.status,
                snapshot
                    .rows
                    .iter()
                    .filter(|r| r.agent == coverage.agent)
                    .count()
            );
        }
    }
    #[test]
    fn codex_requires_lifecycle_and_freshness() {
        let events = vec![
            serde_json::json!({"event":"task_started"}),
            serde_json::json!({"event":"item_started","item":"CommandExecution"}),
        ];
        assert_eq!(
            codex_state(&events, 5),
            ("Working", "Running a terminal command")
        );
        assert_eq!(codex_state(&events, 121).0, "Unconfirmed");
        let mut ended = events;
        ended.push(serde_json::json!({"event":"task_complete"}));
        assert_eq!(codex_state(&ended, 2).0, "Ended");
        assert_eq!(codex_state(&[], 2).0, "Recent");
        ended.push(serde_json::json!({"event":"turn_aborted"}));
        assert_eq!(codex_state(&ended, 2), ("Ended", "Last turn aborted"));
        ended.push(serde_json::json!({"event":"turn_started"}));
        assert_eq!(codex_state(&ended, 2).0, "Working");
    }

    #[test]
    fn codex_input_correlates_outputs_and_turn_boundaries_without_content() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("sessions");
        fs::create_dir(&root).unwrap();
        let path = root.join("rollout.jsonl");
        fs::write(&path, concat!(
            "{\"type\":\"event_msg\",\"timestamp\":\"2026-12-25T10:00:00Z\",\"payload\":{\"type\":\"turn_started\"}}\n",
            "{\"type\":\"response_item\",\"timestamp\":\"2026-12-25T10:00:01Z\",\"payload\":{\"type\":\"function_call\",\"name\":\"request_user_input\",\"call_id\":\"one\",\"arguments\":{\"questions\":[{\"question\":\"private question\"}]}}}\n",
            "{\"type\":\"response_item\",\"timestamp\":\"2026-12-25T10:00:02Z\",\"payload\":{\"type\":\"function_call_output\",\"call_id\":\"other\",\"output\":\"private answer\"}}\n"
        )).unwrap();
        let at = chrono::DateTime::parse_from_rfc3339("2026-12-25T10:00:01Z")
            .unwrap()
            .timestamp();
        let (mut events, _) = tail(&path, &root).unwrap();
        assert!(!serde_json::to_string(&events).unwrap().contains("private"));
        assert_eq!(codex_input(&events, at + 1), Some(at));
        assert_eq!(codex_input(&events, at + 121), None);
        let call = events
            .iter()
            .find(|e| e["inputEvent"] == "function_call")
            .unwrap()["call"]
            .clone();
        events.push(serde_json::json!({"inputEvent":"function_call_output","call":call}));
        assert_eq!(codex_input(&events, at + 1), None);
        events.pop();
        events.push(serde_json::json!({"event":"turn_aborted"}));
        assert_eq!(codex_input(&events, at + 1), None);
    }

    #[test]
    fn titles_reject_recognized_credentials() {
        assert_eq!(
            safe_label(Some("ghp_abcdefghijklmnopqrstuvwx"), "Session"),
            "Session"
        );
        assert_eq!(
            safe_label(Some("A normal title"), "Session"),
            "A normal title"
        );
    }

    #[test]
    fn codex_database_and_rollout_supply_only_lifecycle_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("sessions")).unwrap();
        let rollout = root.join("sessions/rollout.jsonl");
        fs::write(&rollout, concat!(
            "{\"type\":\"event_msg\",\"timestamp\":\"2026-12-25T10:00:00Z\",\"payload\":{\"type\":\"task_started\"}}\n",
            "{\"type\":\"event_msg\",\"timestamp\":\"2026-12-25T10:00:01Z\",\"payload\":{\"type\":\"task_complete\",\"message\":\"private body\"}}\n"
        )).unwrap();
        let db = Connection::open(root.join("state_5.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE threads(id TEXT, rollout_path TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at INTEGER);").unwrap();
        db.execute(
            "INSERT INTO threads VALUES ('id', ?1, 'title', '/project', 0, 1)",
            [rollout.to_string_lossy().as_ref()],
        )
        .unwrap();
        drop(db);
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-25T10:00:05Z")
            .unwrap()
            .timestamp();
        let (rows, _) = collect_codex(root, now).unwrap();
        assert_eq!(rows[0].reason, "completed");
        assert!(rows[0].completion_event_ms.is_some());
        assert_eq!(rows[0].project.as_deref(), Some("/project"));
        assert!(!serde_json::to_string(&rows)
            .unwrap()
            .contains("private body"));
        let (mut stale, _) = collect_codex(root, now + 121).unwrap();
        expire_reasons(&mut stale, now + 121);
        assert_eq!(stale[0].reason, "stale");
        assert!(stale[0].completion_event_ms.is_none());
    }

    #[test]
    fn hermes_requires_a_matching_unexpired_lease() {
        let dir = tempfile::tempdir().unwrap();
        let db = Connection::open(dir.path().join("state.db")).unwrap();
        db.execute_batch("CREATE TABLE sessions(id TEXT, title TEXT, cwd TEXT, ended_at REAL, last_activity_at REAL, hidden INTEGER);
            CREATE TABLE session_turn_leases(conversation_id TEXT, acquired_at REAL, expires_at REAL);
            INSERT INTO sessions VALUES ('a','A','/a',NULL,990,0), ('b','B','/b',NULL,990,0);
            INSERT INTO session_turn_leases VALUES ('a',995,1100), ('b',980,999), ('orphan',995,1100);").unwrap();
        drop(db);
        let (rows, _) = collect_hermes(dir.path(), 1000).unwrap();
        assert_eq!(
            rows.iter().find(|r| r.session_id == "a").unwrap().state,
            "Working"
        );
        assert_eq!(
            rows.iter().find(|r| r.session_id == "b").unwrap().state,
            "Recent"
        );
        assert_eq!(rows.len(), 2);
    }

    #[test]
    fn claude_uses_title_and_stop_metadata_without_exposing_messages() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("projects/project");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("session.jsonl"), concat!(
            "{\"type\":\"user\",\"cwd\":\"/project\",\"message\":{\"content\":\"private prompt\"}}\n",
            "{\"type\":\"assistant\",\"cwd\":\"/project\",\"message\":{\"stop_reason\":\"end_turn\",\"content\":\"private response\"}}\n",
            "{\"type\":\"ai-title\",\"aiTitle\":\"Generated title\"}\n",
            "{\"type\":\"custom-title\",\"customTitle\":\"Renamed session\"}\n"
        )).unwrap();
        let (rows, _, _) = collect_claude(dir.path(), now_seconds()).unwrap();
        assert_eq!(rows[0].title, "Renamed session");
        assert_eq!(rows[0].state, "Ended");
        assert_eq!(rows[0].project.as_deref(), Some("/project"));
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
    }
    #[test]
    fn tail_rejects_escape_and_redacts_records() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("sessions");
        fs::create_dir(&root).unwrap();
        let path = root.join("rollout-test.jsonl");
        fs::write(&path, b"{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"message\":\"secret text\"}}\n").unwrap();
        let (events, _) = tail(&path, &root).unwrap();
        assert!(!serde_json::to_string(&events)
            .unwrap()
            .contains("secret text"));
        assert!(tail(&dir.path().join("other.jsonl"), &root).is_none());
        assert!(tail(&root.join("../other.jsonl"), &root).is_none());
    }
    #[cfg(unix)]
    #[test]
    fn tail_refuses_symlinks() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("sessions");
        fs::create_dir(&root).unwrap();
        let outside = dir.path().join("outside.jsonl");
        fs::write(&outside, "{}").unwrap();
        let link = root.join("link.jsonl");
        symlink(outside, &link).unwrap();
        assert!(tail(&link, &root).is_none());
    }
    #[test]
    fn missing_stores_report_unavailable_without_creating_files() {
        let dir = tempfile::tempdir().unwrap();
        let snapshot = collect_at(dir.path(), 10000);
        assert_eq!(snapshot.rows.len(), 0);
        assert!(snapshot.coverage.iter().all(|c| c.status == "unavailable"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
