//! Claude Code's documented `claude agents --json` interface. Only the
//! fields needed for status are retained. No prompt or decision is sent.
use super::{row, ActivityRow};
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;

const MAX_BYTES: u64 = 2 * 1024 * 1024;
const CACHE_TIME: Duration = Duration::from_secs(30);

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ClaudeReport {
    session_id: Option<String>,
    cwd: Option<String>,
    started_at: Option<i64>,
    status: Option<String>,
    state: Option<String>,
    waiting_for: Option<String>,
}

#[derive(Clone)]
pub(super) struct Observation {
    sessions: Vec<ClaudeReport>,
    observed_at: i64,
}

fn executable() -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| {
            std::env::split_paths(&p)
                .filter(|p| p.is_absolute())
                .collect()
        })
        .unwrap_or_default();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local/bin"));
    }
    if cfg!(unix) {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

async fn query(program: PathBuf) -> Option<Observation> {
    let mut child = tokio::process::Command::new(program)
        .args(["agents", "--json", "--all"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let mut bytes = Vec::new();
    stdout
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    if bytes.len() as u64 > MAX_BYTES || !child.wait().await.ok()?.success() {
        return None;
    }
    let sessions = serde_json::from_slice::<Vec<ClaudeReport>>(&bytes).ok()?;
    Some(Observation {
        sessions,
        observed_at: super::now_seconds(),
    })
}

pub(super) async fn read() -> Option<Observation> {
    type Cached = Option<(Instant, Option<Observation>)>;
    static CACHE: OnceLock<tokio::sync::Mutex<Cached>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(Default::default).lock().await;
    if let Some((at, result)) = &*cache {
        if at.elapsed() < CACHE_TIME {
            return result.clone();
        }
    }
    let result = if let Some(program) = executable() {
        tokio::time::timeout(Duration::from_secs(4), query(program))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    *cache = Some((Instant::now(), result.clone()));
    result
}

// Contradictory or unrecognized states cannot establish a reason.
fn classify(s: &ClaudeReport) -> Option<(&'static str, &'static str, &'static str, &'static str)> {
    let state = s.state.as_deref();
    let status = s.status.as_deref();
    if !matches!(status, None | Some("busy" | "waiting" | "idle")) {
        return None;
    }
    if status == Some("waiting") {
        if matches!(state, Some("working" | "done" | "failed" | "stopped")) {
            return None;
        }
        return Some(match s.waiting_for.as_deref() {
            Some("permission prompt") => ("Waiting", "Approval requested", "approval", "attention"),
            Some("input needed") => ("Waiting", "Input requested", "input", "attention"),
            _ => (
                "Waiting",
                "Provider needs attention",
                "attention",
                "attention",
            ),
        });
    }
    if state == Some("blocked") {
        // A live busy process conflicts with a blocked state.
        return if status == Some("busy") {
            None
        } else {
            Some((
                "Waiting",
                "Provider needs attention",
                "attention",
                "attention",
            ))
        };
    }
    if state == Some("done") && matches!(status, None | Some("idle")) {
        return Some((
            "Ended",
            "Provider reports last turn done",
            "completed",
            "completed",
        ));
    }
    if state == Some("failed") && matches!(status, None | Some("idle")) {
        return Some(("Check", "Provider reports a failed task", "issue", "idle"));
    }
    if state == Some("stopped") && matches!(status, None | Some("idle")) {
        return Some(("Ended", "Provider reports a stopped task", "ended", "idle"));
    }
    if state == Some("working") && matches!(status, None | Some("busy")) {
        return Some(("Working", "Provider reports working", "working", "active"));
    }
    if state.is_none() && status == Some("busy") {
        return Some((
            "Recent",
            "Provider reports process busy",
            "unknown",
            "active",
        ));
    }
    None
}

pub(super) fn apply(rows: &mut Vec<ActivityRow>, observation: Observation, now: i64) {
    if now - observation.observed_at > super::FRESH_SECONDS || observation.observed_at > now + 1 {
        return;
    }
    let mut counts = std::collections::HashMap::new();
    for session in &observation.sessions {
        if let Some(id) = &session.session_id {
            *counts.entry(id.clone()).or_insert(0usize) += 1;
        }
    }
    for session in observation.sessions {
        let Some(id) = session
            .session_id
            .as_deref()
            .filter(|s| uuid::Uuid::parse_str(s).is_ok())
        else {
            continue;
        };
        let index = rows
            .iter()
            .position(|r| r.agent == "Claude" && r.session_id == id);
        let classification = if counts.get(id).copied().unwrap_or(0) > 1 {
            None
        } else {
            classify(&session)
        };
        let Some((state, activity, reason, provider_activity)) = classification else {
            // A contradictory live report overrides older transcript metadata.
            if let Some(index) = index {
                if counts.get(id).copied().unwrap_or(0) > 1
                    || session.status.as_deref() == Some("waiting")
                    || session.state.as_deref() == Some("blocked")
                    || (session.state.is_some() && session.status.is_some())
                {
                    let entry = &mut rows[index];
                    entry.state = "Unconfirmed".into();
                    entry.activity = "Provider status unconfirmed".into();
                    entry.reason = "unknown";
                    entry.evidence = "Claude agent view · observed".into();
                    entry.timestamp_ms = observation.observed_at * 1000;
                    entry.provider_activity = None;
                    entry.completion_event_ms = None;
                }
            }
            continue;
        };
        let entry = if let Some(index) = index {
            &mut rows[index]
        } else {
            // Live sessions can precede the first transcript record. A stopped
            // background session without a live process has no fresh timestamp.
            if session.status.is_none()
                || session
                    .started_at
                    .is_none_or(|t| t > now * 1000 + 60_000 || t < 1)
            {
                continue;
            }
            if rows.len() >= super::MAX_ROWS * 2 {
                continue;
            }
            rows.push(row(
                "Claude",
                id,
                "Claude session".into(),
                (state, activity),
                observation.observed_at,
                "Claude agent view",
                session
                    .cwd
                    .as_ref()
                    .filter(|p| p.len() <= 4096 && !p.chars().any(char::is_control))
                    .cloned(),
            ));
            rows.last_mut().expect("just pushed")
        };
        // Completed background jobs can remain in --all indefinitely. Their
        // query time is not the time of the state change.
        let live_status = session.status.is_some();
        let stamp = if live_status {
            observation.observed_at * 1000
        } else {
            entry.timestamp_ms
        };
        if now.saturating_sub(stamp / 1000) > super::FRESH_SECONDS {
            entry.state = "Unconfirmed".into();
            entry.activity = "Background state is stale".into();
            entry.reason = "stale";
            entry.evidence = "Claude response metadata".into();
            entry.completion_event_ms = None;
            entry.provider_activity = None;
            continue;
        }
        entry.state = state.into();
        entry.activity = activity.into();
        entry.reason = reason;
        entry.evidence = if live_status {
            "Claude agent view · observed"
        } else {
            "Claude agent view · last transcript time"
        }
        .into();
        entry.timestamp_ms = stamp;
        entry.completion_event_ms = None;
        // Historical background states alone cannot notify. A notification
        // requires a previously observed transition in the desktop client.
        entry.provider_activity = Some(provider_activity);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn session(value: serde_json::Value) -> ClaudeReport {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn explicit_reasons_and_conflicts() {
        assert_eq!(
            classify(&session(
                json!({"status":"waiting","waitingFor":"permission prompt"})
            ))
            .unwrap()
            .2,
            "approval"
        );
        assert_eq!(
            classify(&session(
                json!({"status":"waiting","waitingFor":"input needed"})
            ))
            .unwrap()
            .2,
            "input"
        );
        assert_eq!(
            classify(&session(json!({"state":"blocked"}))).unwrap().2,
            "attention"
        );
        assert_eq!(
            classify(&session(json!({"state":"done","status":"idle"})))
                .unwrap()
                .2,
            "completed"
        );
        assert!(classify(&session(
            json!({"state":"done","status":"waiting","waitingFor":"permission prompt"})
        ))
        .is_none());
        assert!(classify(&session(json!({"state":"blocked","status":"busy"}))).is_none());
        assert!(classify(&session(json!({"status":"idle"}))).is_none());
    }

    #[test]
    fn observation_is_bounded_and_never_exposes_payload() {
        let id = "00000000-0000-4000-8000-000000000001";
        let session = session(
            json!({"sessionId":id,"status":"waiting","waitingFor":"permission prompt",
            "startedAt":1000,"cwd":"/project","name":"private prompt","detail":"private output"}),
        );
        let mut rows = Vec::new();
        apply(
            &mut rows,
            Observation {
                sessions: vec![session.clone()],
                observed_at: 100,
            },
            221,
        );
        assert_eq!(rows, Vec::<ActivityRow>::new());
        apply(
            &mut rows,
            Observation {
                sessions: vec![session],
                observed_at: 100,
            },
            101,
        );
        assert_eq!(rows[0].reason, "approval");
        assert_eq!(rows[0].provider_activity, Some("attention"));
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
    }

    #[test]
    fn conflicting_live_report_clears_older_completion() {
        let id = "00000000-0000-4000-8000-000000000001";
        let mut rows = vec![super::super::row(
            "Claude",
            id,
            "Session".into(),
            ("Ended", "Last recorded response ended"),
            100,
            "Claude response metadata",
            None,
        )];
        let report = session(json!({"sessionId":id,"state":"done","status":"waiting",
            "waitingFor":"permission prompt"}));
        apply(
            &mut rows,
            Observation {
                sessions: vec![report],
                observed_at: 110,
            },
            111,
        );
        assert_eq!(rows[0].reason, "unknown");
        assert!(rows[0].provider_activity.is_none());
    }

    #[test]
    fn historical_background_state_does_not_become_fresh_on_poll() {
        let id = "00000000-0000-4000-8000-000000000001";
        let mut rows = vec![super::super::row(
            "Claude",
            id,
            "Session".into(),
            ("Recent", "Recent activity"),
            100,
            "Claude response metadata",
            None,
        )];
        let report = session(json!({"sessionId":id,"state":"blocked"}));
        apply(
            &mut rows,
            Observation {
                sessions: vec![report],
                observed_at: 300,
            },
            301,
        );
        assert_eq!(rows[0].reason, "stale");
        assert_eq!(rows[0].timestamp_ms, 100_000);
        assert!(rows[0].provider_activity.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn query_reads_only_the_documented_command_and_projects_fields() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("claude");
        std::fs::write(&program, r#"#!/bin/sh
[ "$1" = agents ] && [ "$2" = --json ] && [ "$3" = --all ] || exit 1
printf '%s' '[{"sessionId":"00000000-0000-4000-8000-000000000001","status":"waiting","waitingFor":"input needed","name":"private prompt"}]'
"#).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let result = query(program).await.unwrap();
        assert_eq!(result.sessions.len(), 1);
        assert_eq!(classify(&result.sessions[0]).unwrap().2, "input");
    }
}
