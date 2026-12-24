//! Task & receipt catalogue (OM-27) — the fork's own auditable task store.
//!
//! A versioned SQLite database in the fork's OWN app data (never a provider
//! store). A task carries a metadata-only snapshot of its targets: each
//! target is a path plus a SHA-256 content digest and the metadata needed to
//! revalidate it (size, mtime). By construction the schema has NO column
//! that could hold file contents or prompt text — digests and metadata only.
//!
//! Lifecycle: `prepared → approved → applied | failed | declined`.
//! A credential-pattern preflight over the snapshot metadata blocks a task
//! from being approved. Approval revalidates every target against its
//! snapshot and fails closed on any drift (changed, resized, retimed, or
//! missing) — a drifted task is marked `failed` and cannot be approved
//! without being re-prepared.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const SCHEMA_VERSION: i64 = 1;
pub const CATALOGUE_FILENAME: &str = "task-catalogue.sqlite";

/// Location of the catalogue inside the app's own data directory.
pub fn catalogue_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(CATALOGUE_FILENAME)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskState {
    Prepared,
    Approved,
    Applied,
    Failed,
    Declined,
}

impl TaskState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prepared => "prepared",
            Self::Approved => "approved",
            Self::Applied => "applied",
            Self::Failed => "failed",
            Self::Declined => "declined",
        }
    }
    fn parse(s: &str) -> Result<Self, String> {
        match s {
            "prepared" => Ok(Self::Prepared),
            "approved" => Ok(Self::Approved),
            "applied" => Ok(Self::Applied),
            "failed" => Ok(Self::Failed),
            "declined" => Ok(Self::Declined),
            other => Err(format!("unknown task state: {other}")),
        }
    }
}

/// One snapshot target: metadata + digest ONLY. No contents field exists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TargetSnapshot {
    pub path: String,
    pub digest: String,
    pub size: u64,
    pub mtime_ms: i64,
}

/// A preflight finding: which target and which rule — never the matched value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreflightFinding {
    pub target_index: usize,
    pub rule: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskRecord {
    pub id: String,
    pub kind: String,
    pub state: TaskState,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub preflight_blocked: bool,
    pub preflight_findings: Vec<PreflightFinding>,
    pub snapshot_digest: String,
    pub targets: Vec<TargetSnapshot>,
    pub receipt: Option<Receipt>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Receipt {
    pub id: String,
    pub task_id: String,
    pub outcome: String,
    pub recorded_at_ms: i64,
    /// Digests of the targets as recorded at outcome time — never contents.
    pub target_digests: Vec<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Credential-pattern preflight, ported from Phase D's
/// `src/services/handoff/redaction.ts` pattern set (itself aligned with
/// `CodexSidecar`'s curation `SECRET_PATTERNS`). Returns the rule NAME of the
/// first match — never the matched text.
pub fn credential_preflight_match(text: &str) -> Option<&'static str> {
    use regex::Regex;
    use std::sync::OnceLock;
    static RULES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    let rules = RULES.get_or_init(|| {
        let raw: &[(&str, &str)] = &[
            ("private-key-block", r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
            ("openai-style-key", r"\bsk-[A-Za-z0-9_-]{24,}\b"),
            ("github-token", r"(?i)\bgh[pousr]_[A-Za-z0-9_]{20,}\b"),
            ("aws-access-key-id", r"\bAKIA[0-9A-Z]{16}\b"),
            ("auth-header", r"(?i)\b(?:cookie|authorization)\s*:\s*\S+"),
            ("bearer-token", r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}"),
            (
                "key-value-secret",
                r#"(?i)\b(?:api[_-]?key|password|secret|access[_-]?token|refresh[_-]?token)\b\s*[:=]\s*["']?[A-Za-z0-9/+=_.-]{12,}"#,
            ),
            ("url-embedded-credential", r"\b[A-Za-z0-9._%+-]+:[^\s@/]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
            (
                "credential-file-path",
                r"(?i)(?:^|[\\/])(?:auth\.json|credentials?|secrets?|id_rsa|id_ed25519|\.ssh)(?:[\\/]|$|[^A-Za-z0-9_./-])",
            ),
        ];
        raw.iter()
            .map(|(name, pat)| (*name, Regex::new(pat).expect("static pattern compiles")))
            .collect()
    });
    rules
        .iter()
        .find(|(_, re)| re.is_match(text))
        .map(|(name, _)| *name)
}

fn digest_file(path: &Path) -> Result<(String, u64, i64), String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("target unavailable: {}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("target is not a file: {}", path.display()));
    }
    let mut file = std::fs::File::open(path).map_err(|e| format!("cannot open target: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 8192];
    let mut size: u64 = 0;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("cannot read target: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Ok((format!("{:x}", hasher.finalize()), size, mtime_ms))
}

fn mtime_ms_of(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Recursive directory digest (OM-28): hashes the sorted relative paths,
/// entry kinds, symlink targets (never followed) and file contents, so a
/// quarantined session folder can be integrity-checked exactly like a file.
/// Size is the total file bytes; mtime is the newest entry mtime.
fn digest_dir(path: &Path) -> Result<(String, u64, i64), String> {
    fn walk(
        dir: &Path,
        rel: &Path,
        hasher: &mut Sha256,
        size: &mut u64,
        mtime_ms: &mut i64,
    ) -> Result<(), String> {
        let mut entries: Vec<_> = std::fs::read_dir(dir)
            .map_err(|e| format!("cannot read directory {}: {e}", dir.display()))?
            .collect::<Result<_, _>>()
            .map_err(|e| format!("cannot read directory {}: {e}", dir.display()))?;
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let entry_path = entry.path();
            let entry_rel = rel.join(entry.file_name());
            let rel_str = entry_rel.to_string_lossy().replace('\\', "/");
            let meta = std::fs::symlink_metadata(&entry_path)
                .map_err(|e| format!("cannot inspect {}: {e}", entry_path.display()))?;
            *mtime_ms = (*mtime_ms).max(mtime_ms_of(&meta));
            let file_type = meta.file_type();
            if file_type.is_symlink() {
                let target = std::fs::read_link(&entry_path)
                    .map_err(|e| format!("cannot read symlink {}: {e}", entry_path.display()))?;
                hasher.update(b"L\0");
                hasher.update(rel_str.as_bytes());
                hasher.update(b"\0");
                hasher.update(target.to_string_lossy().as_bytes());
                hasher.update(b"\0");
            } else if file_type.is_dir() {
                hasher.update(b"D\0");
                hasher.update(rel_str.as_bytes());
                hasher.update(b"\0");
                walk(&entry_path, &entry_rel, hasher, size, mtime_ms)?;
            } else if file_type.is_file() {
                hasher.update(b"F\0");
                hasher.update(rel_str.as_bytes());
                hasher.update(b"\0");
                let mut file = std::fs::File::open(&entry_path)
                    .map_err(|e| format!("cannot open target: {e}"))?;
                let mut buf = [0u8; 8192];
                loop {
                    let n = file
                        .read(&mut buf)
                        .map_err(|e| format!("cannot read target: {e}"))?;
                    if n == 0 {
                        break;
                    }
                    hasher.update(&buf[..n]);
                    *size += n as u64;
                }
                hasher.update(b"\0");
            } else {
                return Err(format!(
                    "unsupported entry type in directory: {}",
                    entry_path.display()
                ));
            }
        }
        Ok(())
    }

    let meta = std::fs::metadata(path)
        .map_err(|e| format!("target unavailable: {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut size: u64 = 0;
    let mut mtime_ms = mtime_ms_of(&meta);
    walk(path, Path::new(""), &mut hasher, &mut size, &mut mtime_ms)?;
    Ok((format!("{:x}", hasher.finalize()), size, mtime_ms))
}

/// Snapshot any cleanup target: a regular file, or a directory (digested
/// recursively). Symlinks fail closed — a snapshot must describe the thing
/// itself, not whatever it points at.
pub fn snapshot_target(path: &Path) -> Result<(String, u64, i64), String> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| format!("target unavailable: {}: {e}", path.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!("target is a symlink: {}", path.display()));
    }
    if meta.is_dir() {
        return digest_dir(path);
    }
    if !meta.is_file() {
        return Err(format!("target is not a file: {}", path.display()));
    }
    digest_file(path)
}

fn snapshot_digest(targets: &[TargetSnapshot]) -> String {
    let mut hasher = Sha256::new();
    for t in targets {
        hasher.update(t.path.as_bytes());
        hasher.update(b"\0");
        hasher.update(t.digest.as_bytes());
        hasher.update(b"\0");
    }
    format!("{:x}", hasher.finalize())
}

pub struct Catalogue {
    conn: Connection,
}

impl Catalogue {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("cannot create catalogue dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("cannot open catalogue: {e}"))?;
        let cat = Self { conn };
        cat.migrate()?;
        Ok(cat)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let cat = Self { conn };
        cat.migrate()?;
        Ok(cat)
    }

    /// Schema versioning: `schema_meta` + `PRAGMA user_version`. v1 is the
    /// current schema; future versions add arms here (v1 → v2, …) inside a
    /// transaction, never by editing v1 in place.
    fn migrate(&self) -> Result<(), String> {
        let version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if version == 0 {
            self.conn
                .execute_batch(
                    "BEGIN;
                     CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                     INSERT INTO schema_meta(key, value) VALUES ('schema_version', '1');
                     CREATE TABLE tasks (
                        id TEXT PRIMARY KEY,
                        kind TEXT NOT NULL,
                        state TEXT NOT NULL,
                        created_at_ms INTEGER NOT NULL,
                        updated_at_ms INTEGER NOT NULL,
                        preflight_blocked INTEGER NOT NULL DEFAULT 0,
                        preflight_findings TEXT NOT NULL DEFAULT '[]',
                        snapshot_digest TEXT NOT NULL
                     );
                     CREATE TABLE task_targets (
                        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                        idx INTEGER NOT NULL,
                        path TEXT NOT NULL,
                        digest TEXT NOT NULL,
                        size INTEGER NOT NULL,
                        mtime_ms INTEGER NOT NULL,
                        PRIMARY KEY (task_id, idx)
                     );
                     CREATE TABLE receipts (
                        id TEXT PRIMARY KEY,
                        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                        outcome TEXT NOT NULL,
                        recorded_at_ms INTEGER NOT NULL
                     );
                     CREATE TABLE receipt_targets (
                        receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
                        path TEXT NOT NULL,
                        digest TEXT NOT NULL,
                        PRIMARY KEY (receipt_id, path)
                     );
                     CREATE TABLE mediation_events (
                        id TEXT PRIMARY KEY,
                        recorded_at_ms INTEGER NOT NULL,
                        request_kind TEXT NOT NULL,
                        decision TEXT NOT NULL,
                        paths TEXT NOT NULL DEFAULT '[]',
                        reason TEXT NOT NULL DEFAULT ''
                     );
                     PRAGMA user_version = 1;
                     COMMIT;",
                )
                .map_err(|e| format!("catalogue migration v1 failed: {e}"))?;
        } else if version != SCHEMA_VERSION {
            return Err(format!(
                "unsupported catalogue schema version {version} (this build knows {SCHEMA_VERSION})"
            ));
        }
        Ok(())
    }

    pub fn schema_version(&self) -> Result<i64, String> {
        self.conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key='schema_version'",
                [],
                |r| r.get::<_, String>(0),
            )
            .map_err(|e| e.to_string())?
            .parse()
            .map_err(|e: std::num::ParseIntError| e.to_string())
    }

    /// SQLite stores signed integers; reject impossible values before
    /// the task row is inserted so an overflow cannot leave a partial receipt.
    fn target_sql_integers(index: usize, size: u64) -> Result<(i64, i64), String> {
        let index = i64::try_from(index)
            .map_err(|_| "catalogue target index exceeds SQLite integer range".to_string())?;
        let size = i64::try_from(size)
            .map_err(|_| "catalogue target size exceeds SQLite integer range".to_string())?;
        Ok((index, size))
    }

    /// Prepare: build the metadata-only snapshot from target paths and run
    /// the credential preflight over the snapshot metadata (paths). A match
    /// records findings and blocks the task from ever being approved.
    pub fn prepare(&self, kind: &str, target_paths: &[PathBuf]) -> Result<TaskRecord, String> {
        let mut targets = Vec::new();
        for p in target_paths {
            let (digest, size, mtime_ms) = snapshot_target(p)?;
            targets.push(TargetSnapshot {
                path: p.to_string_lossy().to_string(),
                digest,
                size,
                mtime_ms,
            });
        }
        let mut findings = Vec::new();
        for (i, t) in targets.iter().enumerate() {
            if let Some(rule) = credential_preflight_match(&t.path) {
                findings.push(PreflightFinding {
                    target_index: i,
                    rule: rule.to_string(),
                });
            }
        }
        if let Some(rule) = credential_preflight_match(kind) {
            findings.push(PreflightFinding {
                target_index: usize::MAX,
                rule: rule.to_string(),
            });
        }
        let sql_integers = targets
            .iter()
            .enumerate()
            .map(|(index, target)| Self::target_sql_integers(index, target.size))
            .collect::<Result<Vec<_>, _>>()?;
        let blocked = !findings.is_empty();
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        let snap = snapshot_digest(&targets);
        let findings_json = serde_json::to_string(&findings).unwrap_or_else(|_| "[]".into());
        self.conn
            .execute(
                "INSERT INTO tasks(id, kind, state, created_at_ms, updated_at_ms, preflight_blocked, preflight_findings, snapshot_digest)
                 VALUES (?1, ?2, 'prepared', ?3, ?3, ?4, ?5, ?6)",
                params![id, kind, now, i64::from(blocked), findings_json, snap],
            )
            .map_err(|e| e.to_string())?;
        for (t, (index, size)) in targets.iter().zip(sql_integers) {
            self.conn
                .execute(
                    "INSERT INTO task_targets(task_id, idx, path, digest, size, mtime_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, index, t.path, t.digest, size, t.mtime_ms],
                )
                .map_err(|e| e.to_string())?;
        }
        self.get_task(&id)?
            .ok_or_else(|| "task vanished after prepare".into())
    }

    /// Approve: revalidate EVERY target against its snapshot. Fails closed:
    /// preflight-blocked, wrong state, drift, or a missing target all refuse
    /// approval; drift/missing also marks the task `failed`.
    pub fn approve(&self, task_id: &str) -> Result<TaskRecord, String> {
        let task = self
            .get_task(task_id)?
            .ok_or_else(|| format!("unknown task: {task_id}"))?;
        if task.preflight_blocked {
            return Err("task is blocked by credential preflight and cannot be approved; re-prepare without the flagged metadata".into());
        }
        if task.state != TaskState::Prepared {
            return Err(format!(
                "task in state {} cannot be approved",
                task.state.as_str()
            ));
        }
        for t in &task.targets {
            match snapshot_target(Path::new(&t.path)) {
                Ok((digest, size, mtime_ms)) => {
                    if digest != t.digest || size != t.size || mtime_ms != t.mtime_ms {
                        self.set_state(task_id, TaskState::Failed)?;
                        return Err(format!(
                            "target drifted since review ({}); task marked failed — re-prepare",
                            t.path
                        ));
                    }
                }
                Err(e) => {
                    self.set_state(task_id, TaskState::Failed)?;
                    return Err(format!("target missing/unreadable at approval ({e}); task marked failed — re-prepare"));
                }
            }
        }
        self.set_state(task_id, TaskState::Approved)?;
        self.get_task(task_id)?
            .ok_or_else(|| "task vanished after approve".into())
    }

    /// Record an outcome for an approved task: writes the receipt (target
    /// digests + outcome, never contents) and moves the task state.
    pub fn record_outcome(&self, task_id: &str, outcome: &str) -> Result<Receipt, String> {
        let task = self
            .get_task(task_id)?
            .ok_or_else(|| format!("unknown task: {task_id}"))?;
        if task.state != TaskState::Approved {
            return Err(format!(
                "task in state {} cannot record an outcome (must be approved first)",
                task.state.as_str()
            ));
        }
        let new_state = match outcome {
            "applied" => TaskState::Applied,
            "failed" => TaskState::Failed,
            "declined" => TaskState::Declined,
            other => return Err(format!("unknown outcome: {other}")),
        };
        let receipt = Receipt {
            id: uuid::Uuid::new_v4().to_string(),
            task_id: task_id.to_string(),
            outcome: outcome.to_string(),
            recorded_at_ms: now_ms(),
            target_digests: task.targets.iter().map(|t| t.digest.clone()).collect(),
        };
        self.conn
            .execute(
                "INSERT INTO receipts(id, task_id, outcome, recorded_at_ms) VALUES (?1, ?2, ?3, ?4)",
                params![receipt.id, receipt.task_id, receipt.outcome, receipt.recorded_at_ms],
            )
            .map_err(|e| e.to_string())?;
        for t in &task.targets {
            self.conn
                .execute(
                    "INSERT INTO receipt_targets(receipt_id, path, digest) VALUES (?1, ?2, ?3)",
                    params![receipt.id, t.path, t.digest],
                )
                .map_err(|e| e.to_string())?;
        }
        self.set_state(task_id, new_state)?;
        Ok(receipt)
    }

    fn set_state(&self, task_id: &str, state: TaskState) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE tasks SET state=?1, updated_at_ms=?2 WHERE id=?3",
                params![state.as_str(), now_ms(), task_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_task(&self, task_id: &str) -> Result<Option<TaskRecord>, String> {
        let row = self.conn.query_row(
            "SELECT id, kind, state, created_at_ms, updated_at_ms, preflight_blocked, preflight_findings, snapshot_digest FROM tasks WHERE id=?1",
            params![task_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            },
        );
        let (id, kind, state, created, updated, blocked, findings_json, snap) = match row {
            Ok(v) => v,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let mut stmt = self
            .conn
            .prepare("SELECT path, digest, size, mtime_ms FROM task_targets WHERE task_id=?1 ORDER BY idx")
            .map_err(|e| e.to_string())?;
        let targets = stmt
            .query_map(params![task_id], |r| {
                Ok(TargetSnapshot {
                    path: r.get(0)?,
                    digest: r.get(1)?,
                    size: r.get::<_, i64>(2)? as u64,
                    mtime_ms: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let receipt = self.latest_receipt(task_id)?;
        Ok(Some(TaskRecord {
            id,
            kind,
            state: TaskState::parse(&state)?,
            created_at_ms: created,
            updated_at_ms: updated,
            preflight_blocked: blocked != 0,
            preflight_findings: serde_json::from_str(&findings_json).unwrap_or_default(),
            snapshot_digest: snap,
            targets,
            receipt,
        }))
    }

    fn latest_receipt(&self, task_id: &str) -> Result<Option<Receipt>, String> {
        let row = self.conn.query_row(
            "SELECT id, outcome, recorded_at_ms FROM receipts WHERE task_id=?1 ORDER BY recorded_at_ms DESC LIMIT 1",
            params![task_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)),
        );
        let (id, outcome, at) = match row {
            Ok(v) => v,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let mut stmt = self
            .conn
            .prepare("SELECT digest FROM receipt_targets WHERE receipt_id=?1 ORDER BY path")
            .map_err(|e| e.to_string())?;
        let digests = stmt
            .query_map(params![id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(Some(Receipt {
            id,
            task_id: task_id.to_string(),
            outcome,
            recorded_at_ms: at,
            target_digests: digests,
        }))
    }

    pub fn list_tasks(&self) -> Result<Vec<TaskRecord>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM tasks ORDER BY created_at_ms DESC")
            .map_err(|e| e.to_string())?;
        let ids = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for id in ids {
            if let Some(t) = self.get_task(&id)? {
                out.push(t);
            }
        }
        Ok(out)
    }

    /// User-deletable history: removes the task, its targets, and receipts.
    pub fn delete_task(&self, task_id: &str) -> Result<bool, String> {
        self.conn
            .execute("DELETE FROM receipt_targets WHERE receipt_id IN (SELECT id FROM receipts WHERE task_id=?1)", params![task_id])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM receipts WHERE task_id=?1", params![task_id])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "DELETE FROM task_targets WHERE task_id=?1",
                params![task_id],
            )
            .map_err(|e| e.to_string())?;
        let n = self
            .conn
            .execute("DELETE FROM tasks WHERE id=?1", params![task_id])
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// Mediation audit log (OM-26): paths + outcome + reason, never contents.
    pub fn record_mediation_event(
        &self,
        request_kind: &str,
        decision: &str,
        paths: &[String],
        reason: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO mediation_events(id, recorded_at_ms, request_kind, decision, paths, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    now_ms(),
                    request_kind,
                    decision,
                    serde_json::to_string(paths).unwrap_or_else(|_| "[]".into()),
                    reason
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn mediation_event_count(&self) -> Result<i64, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM mediation_events", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn catalogue_target_sql_integer_conversion_rejects_overflow() {
        assert_eq!(Catalogue::target_sql_integers(0, 42), Ok((0, 42)));
        assert!(Catalogue::target_sql_integers(0, u64::MAX).is_err());
        #[cfg(target_pointer_width = "64")]
        assert!(Catalogue::target_sql_integers(usize::MAX, 0).is_err());
    }

    fn write_file(dir: &Path, name: &str, contents: &[u8]) -> PathBuf {
        let p = dir.join(name);
        let mut f = std::fs::File::create(&p).unwrap();
        f.write_all(contents).unwrap();
        p
    }

    #[test]
    fn schema_created_and_version_recorded() {
        let cat = Catalogue::open_in_memory().unwrap();
        assert_eq!(cat.schema_version().unwrap(), 1);
        let v: i64 = cat
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        // Reopening an on-disk catalogue keeps the version and data path working.
        let dir = tempfile::tempdir().unwrap();
        let path = catalogue_path(dir.path());
        let cat2 = Catalogue::open(&path).unwrap();
        assert_eq!(cat2.schema_version().unwrap(), 1);
        assert!(path.exists());
    }

    #[test]
    fn receipt_stores_digests_and_outcome_and_schema_has_no_contents_column() {
        // By construction: no column anywhere can hold contents/prompts.
        let cat = Catalogue::open_in_memory().unwrap();
        for table in [
            "tasks",
            "task_targets",
            "receipts",
            "receipt_targets",
            "mediation_events",
        ] {
            let mut stmt = cat
                .conn
                .prepare(&format!("PRAGMA table_info({table})"))
                .unwrap();
            let cols: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            for col in &cols {
                let c = col.to_lowercase();
                assert!(
                    !c.contains("content")
                        && !c.contains("prompt")
                        && !c.contains("body")
                        && !c.contains("text_body"),
                    "table {table} has a contents-like column: {col}"
                );
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let f = write_file(dir.path(), "a.txt", b"hello catalogue");
        let task = cat.prepare("cleanup", &[f]).unwrap();
        let approved = cat.approve(&task.id).unwrap();
        assert_eq!(approved.state, TaskState::Approved);
        let receipt = cat.record_outcome(&task.id, "applied").unwrap();
        assert_eq!(receipt.outcome, "applied");
        assert_eq!(receipt.target_digests, vec![task.targets[0].digest.clone()]);
        let stored = cat.get_task(&task.id).unwrap().unwrap();
        assert_eq!(stored.state, TaskState::Applied);
        assert_eq!(
            stored.receipt.unwrap().target_digests,
            receipt.target_digests
        );
    }

    #[test]
    fn preflight_blocks_on_credential_pattern_in_metadata() {
        let cat = Catalogue::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        // Credential-shaped path segment (AWS key id as a filename) and a
        // credential file path both live in snapshot *metadata*.
        let f = write_file(dir.path(), "AKIAIOSFODNN7EXAMPLE", b"x");
        let task = cat.prepare("cleanup", &[f]).unwrap();
        assert!(task.preflight_blocked);
        assert_ne!(task.preflight_findings, Vec::<PreflightFinding>::new());
        assert!(
            cat.approve(&task.id).is_err(),
            "blocked task must not be approvable"
        );
        // A clean target is not blocked.
        let g = write_file(dir.path(), "notes.txt", b"y");
        let clean = cat.prepare("cleanup", &[g]).unwrap();
        assert!(!clean.preflight_blocked);
    }

    #[test]
    fn approval_succeeds_unchanged_and_fails_closed_on_drift_and_missing() {
        let cat = Catalogue::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let f = write_file(dir.path(), "stable.txt", b"v1");
        let task = cat.prepare("organize", std::slice::from_ref(&f)).unwrap();
        assert!(cat.approve(&task.id).is_ok());

        let g = write_file(dir.path(), "drift.txt", b"before");
        let task2 = cat.prepare("organize", std::slice::from_ref(&g)).unwrap();
        std::fs::write(&g, b"after-drift").unwrap();
        assert!(
            cat.approve(&task2.id).is_err(),
            "digest drift must fail closed"
        );
        assert_eq!(
            cat.get_task(&task2.id).unwrap().unwrap().state,
            TaskState::Failed
        );

        let h = write_file(dir.path(), "gone.txt", b"here");
        let task3 = cat.prepare("organize", std::slice::from_ref(&h)).unwrap();
        std::fs::remove_file(&h).unwrap();
        assert!(
            cat.approve(&task3.id).is_err(),
            "missing target must fail closed"
        );
        assert_eq!(
            cat.get_task(&task3.id).unwrap().unwrap().state,
            TaskState::Failed
        );
    }

    #[test]
    fn directory_targets_snapshot_and_drift_fails_closed() {
        let cat = Catalogue::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("session-folder");
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        std::fs::write(folder.join("a.jsonl"), b"{}\n").unwrap();
        std::fs::write(folder.join("sub").join("b.json"), b"{}").unwrap();

        let task = cat
            .prepare("cleanup-quarantine", std::slice::from_ref(&folder))
            .unwrap();
        assert_eq!(task.targets.len(), 1);
        assert_eq!(task.targets[0].size, 5);
        assert!(cat.approve(&task.id).is_ok());

        // A nested change after approval preparation is drift: a fresh
        // task over the changed folder cannot be approved against the old
        // snapshot, and approving a task prepared before a change fails.
        let task2 = cat
            .prepare("cleanup-quarantine", std::slice::from_ref(&folder))
            .unwrap();
        std::fs::write(folder.join("sub").join("b.json"), b"{\"changed\":true}").unwrap();
        assert!(
            cat.approve(&task2.id).is_err(),
            "directory drift must fail closed"
        );
        assert_eq!(
            cat.get_task(&task2.id).unwrap().unwrap().state,
            TaskState::Failed
        );

        // Symlink targets are refused outright.
        #[cfg(unix)]
        {
            let link = dir.path().join("link-folder");
            std::os::unix::fs::symlink(&folder, &link).unwrap();
            assert!(cat.prepare("cleanup-quarantine", &[link]).is_err());
        }
    }

    #[test]
    fn list_and_delete_history() {
        let cat = Catalogue::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let f = write_file(dir.path(), "x.txt", b"x");
        let task = cat.prepare("cleanup", &[f]).unwrap();
        assert_eq!(cat.list_tasks().unwrap().len(), 1);
        assert!(cat.delete_task(&task.id).unwrap());
        assert_eq!(cat.list_tasks().unwrap(), Vec::<TaskRecord>::new());
        assert!(!cat.delete_task(&task.id).unwrap());
    }
}
