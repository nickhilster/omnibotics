//! Optional Codex observation hook. It never returns a permission decision.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const FLAG: &str = "--omnibotics-codex-activity-hook";
const TTL_SECONDS: i64 = 120;
const MAX_HOOK_INPUT: u64 = 1024 * 1024;
const MAX_CONFIG: u64 = 2 * 1024 * 1024;
const EVENTS: [&str; 5] = [
    "PermissionRequest",
    "PostToolUse",
    "Stop",
    "Interrupt",
    "UserPromptSubmit",
];
const APP_ID: &str = "app.teambotics.omnilogue-fork";

fn now() -> i64 {
    super::activity::now_seconds()
}
fn store() -> Option<PathBuf> {
    dirs::data_dir().map(|p| p.join(APP_ID).join("codex-activity-v1"))
}
fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".codex")))
        .filter(|p| p.is_absolute())
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_:.".contains(&c))
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}

#[derive(Deserialize)]
struct HookInput {
    hook_event_name: String,
    session_id: String,
    turn_id: Option<String>,
    tool_name: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Pending {
    session_id: String,
    turn_id: String,
    tool_hash: String,
    at: i64,
    id: String,
}

fn pending_files(dir: &Path) -> Vec<(PathBuf, Pending)> {
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) {
        return vec![];
    }
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .take(256)
        .filter_map(|e| {
            let p = e.path();
            let meta = fs::symlink_metadata(&p).ok()?;
            if !meta.is_file() || meta.len() > 2048 || p.extension()?.to_str()? != "json" {
                return None;
            }
            let mut data = Vec::new();
            crate::commands::stats::session_files::open_history_file(&p)
                .ok()?
                .take(2049)
                .read_to_end(&mut data)
                .ok()?;
            if data.len() > 2048 {
                return None;
            }
            Some((p, serde_json::from_slice::<Pending>(&data).ok()?))
        })
        .collect()
}

fn prepare_store(root: &Path, dir: &Path, at: i64) -> std::io::Result<()> {
    fs::create_dir_all(root)?;
    if !fs::symlink_metadata(root)?.is_dir() {
        return Err(std::io::Error::other("Invalid activity store"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root, fs::Permissions::from_mode(0o700))?;
    }
    // Retire only this adapter's expired records. Bound cleanup work per hook.
    for entry in fs::read_dir(root)?.filter_map(Result::ok).take(64) {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.len() != 64 || !name.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let path = entry.path();
        for (file, p) in pending_files(&path) {
            if p.session_id.len() <= 128
                && hash(&p.session_id) == name
                && valid_id(&p.id)
                && (p.at > at || at.saturating_sub(p.at) > TTL_SECONDS)
            {
                let _ = fs::remove_file(file);
            }
        }
        if path != dir {
            let _ = fs::remove_dir(&path);
        }
    }
    match fs::create_dir(dir) {
        Ok(()) => {}
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir()) => {}
        Err(e) => return Err(e),
    }
    Ok(())
}

fn record(input: HookInput, root: &Path, at: i64) -> std::io::Result<()> {
    if !EVENTS.contains(&input.hook_event_name.as_str()) || !valid_id(&input.session_id) {
        return Ok(());
    }
    let Some(turn) = input.turn_id.as_deref().filter(|s| valid_id(s)) else {
        return Ok(());
    };
    let dir = root.join(hash(&input.session_id));
    let existing = pending_files(&dir);
    // Only remove files created by this adapter in its own session directory.
    for (path, p) in &existing {
        if p.session_id == input.session_id
            && valid_id(&p.id)
            && (p.at > at || at.saturating_sub(p.at) > TTL_SECONDS)
        {
            let _ = fs::remove_file(path);
        }
    }
    if input.hook_event_name == "PermissionRequest" {
        let Some(tool) = input
            .tool_name
            .as_deref()
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            return Ok(());
        };
        if existing.len() >= 128 {
            return Ok(());
        }
        let tool_hash = hash(tool);
        if existing.iter().any(|(_, p)| {
            p.session_id == input.session_id
                && p.turn_id == turn
                && p.tool_hash == tool_hash
                && p.at <= at
                && at.saturating_sub(p.at) <= TTL_SECONDS
        }) {
            return Ok(());
        }
        prepare_store(root, &dir, at)?;
        let id = Uuid::new_v4().to_string();
        let p = Pending {
            session_id: input.session_id,
            turn_id: turn.into(),
            tool_hash: tool_hash.clone(),
            at,
            id: id.clone(),
        };
        let bytes = serde_json::to_vec(&p)?;
        let mut temp = tempfile::NamedTempFile::new_in(&dir)?;
        temp.write_all(&bytes)?;
        // A repeated hook for the same turn and tool cannot create a second
        // notification, even when two hook processes race.
        let filename = format!("{}.json", hash(&format!("{turn}\0{tool_hash}")));
        match temp.persist_noclobber(dir.join(filename)) {
            Ok(_) => {}
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.error),
        }
    } else if input.hook_event_name == "PostToolUse" {
        let Some(tool) = input.tool_name.as_deref() else {
            return Ok(());
        };
        let matches: Vec<_> = existing
            .iter()
            .filter(|(_, p)| {
                p.session_id == input.session_id && p.turn_id == turn && p.tool_hash == hash(tool)
            })
            .collect();
        // Tool names alone cannot disambiguate concurrent requests.
        if matches.len() == 1 {
            let _ = fs::remove_file(&matches[0].0);
        }
    } else {
        for (path, p) in existing {
            if p.session_id == input.session_id
                && (p.turn_id == turn || input.hook_event_name == "UserPromptSubmit")
            {
                let _ = fs::remove_file(path);
            }
        }
    }
    Ok(())
}

/// Called before Tauri starts. Always exits successfully and emits no decision.
pub fn run_hook_if_requested() -> bool {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        return false;
    }
    let mut bytes = Vec::new();
    if std::io::stdin()
        .take(MAX_HOOK_INPUT + 1)
        .read_to_end(&mut bytes)
        .is_ok()
        && bytes.len() as u64 <= MAX_HOOK_INPUT
    {
        if let (Ok(input), Some(root)) = (serde_json::from_slice::<HookInput>(&bytes), store()) {
            let _ = record(input, &root, now());
        }
    }
    true
}

/// Return only fresh, unambiguous requests. The collector never changes the store.
pub(super) fn pending(root: &Path, session: &str, at: i64) -> Vec<(String, i64)> {
    if !valid_id(session) {
        return vec![];
    }
    pending_files(&root.join(hash(session)))
        .into_iter()
        .filter_map(|(_, p)| {
            (p.session_id == session
                && valid_id(&p.id)
                && valid_id(&p.turn_id)
                && p.at > 0
                && p.at <= at
                && at - p.at <= TTL_SECONDS)
                .then_some((p.id, p.at))
        })
        .collect()
}
pub(super) fn local_pending(session: &str, at: i64) -> Vec<(String, i64)> {
    store()
        .map(|root| pending(&root, session, at))
        .unwrap_or_default()
}

fn hook_command(exe: &Path) -> Result<String, String> {
    let path = exe.to_str().ok_or("Executable path is not valid Unicode")?;
    if path.chars().any(char::is_control) {
        return Err("Executable path contains control characters".into());
    }
    if cfg!(windows) {
        Ok(format!("& '{}' {FLAG}", path.replace('\'', "''")))
    } else {
        Ok(format!("'{}' {FLAG}", path.replace('\'', "'\\''")))
    }
}

fn installed_executable() -> Result<PathBuf, String> {
    // AppImage mounts are temporary. Its outer executable is the stable path.
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("APPIMAGE").map(PathBuf::from) {
        if path.is_absolute() && path.is_file() {
            return Ok(path);
        }
    }
    std::env::current_exe().map_err(|_| "Cannot locate Omnibotics".into())
}

fn read_config(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() && m.len() <= MAX_CONFIG => {
            let mut bytes = Vec::new();
            crate::commands::stats::session_files::open_history_file(path)
                .and_then(|f| f.take(MAX_CONFIG + 1).read_to_end(&mut bytes))
                .map_err(|_| "Cannot read Codex hooks")?;
            if bytes.len() as u64 > MAX_CONFIG {
                return Err("Codex hooks file is too large".into());
            }
            Ok(Some(bytes))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err("Codex hooks must be a regular file within the size limit".into()),
    }
}

fn edit_config(bytes: Option<&[u8]>, command: &str, enable: bool) -> Result<Value, String> {
    let mut value: Value = match bytes {
        Some(b) => serde_json::from_slice(b).map_err(|_| "Codex hooks JSON is invalid")?,
        None => json!({}),
    };
    let obj = value
        .as_object_mut()
        .ok_or("Codex hooks must be an object")?;
    if !enable && !obj.contains_key("hooks") {
        return Ok(value);
    }
    let hooks = obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("Codex hooks must contain a hooks object")?;
    for event in EVENTS {
        if !enable && !hooks.contains_key(event) {
            continue;
        }
        let groups = hooks
            .entry(event)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or("Codex hook event must be an array")?;
        let mut remove_groups = Vec::new();
        for (index, group) in groups.iter_mut().enumerate() {
            let entries = group
                .get_mut("hooks")
                .and_then(Value::as_array_mut)
                .ok_or("Codex hook group must contain a hooks array")?;
            if entries.iter().any(|h| {
                h["command"]
                    .as_str()
                    .is_some_and(|s| s.contains(FLAG) && s != command)
            }) {
                return Err(
                    "Another Omnibotics hook location exists. Remove it in Codex hooks first."
                        .into(),
                );
            }
            let before = entries.len();
            entries.retain(|h| h["command"].as_str() != Some(command));
            if before != entries.len() && entries.is_empty() {
                remove_groups.push(index);
            }
        }
        for index in remove_groups.into_iter().rev() {
            groups.remove(index);
        }
        if enable {
            groups.push(json!({"hooks":[{"type":"command","command":command,"timeout":3}]}));
        }
    }
    Ok(value)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStatus {
    installed: bool,
    detail: String,
    path: String,
}
fn status_at(path: &Path, command: &str) -> Result<HookStatus, String> {
    let bytes = read_config(path)?;
    let value: Value = match bytes {
        Some(b) => serde_json::from_slice(&b).map_err(|_| "Codex hooks JSON is invalid")?,
        None => json!({}),
    };
    let count = EVENTS
        .iter()
        .filter(|event| {
            value["hooks"][**event].as_array().is_some_and(|groups| {
                groups.iter().any(|g| {
                    g["hooks"]
                        .as_array()
                        .is_some_and(|hs| hs.iter().any(|h| h["command"].as_str() == Some(command)))
                })
            })
        })
        .count();
    Ok(HookStatus {
        installed: count == EVENTS.len(),
        path: path.display().to_string(),
        detail: if count == EVENTS.len() {
            "Registered. Review and trust the hook in Codex /hooks before it runs.".into()
        } else if count > 0 {
            "Partially registered. Enable to repair.".into()
        } else {
            "Not registered".into()
        },
    })
}

#[tauri::command]
pub fn get_codex_activity_hook_status() -> Result<HookStatus, String> {
    let exe = installed_executable()?;
    let path = codex_home()
        .ok_or("Cannot locate Codex home")?
        .join("hooks.json");
    status_at(&path, &hook_command(&exe)?)
}

/// Desktop-only, invoked after an explicit user choice. Other hooks are retained.
#[tauri::command]
pub fn set_codex_activity_hook(enabled: bool) -> Result<HookStatus, String> {
    let exe = installed_executable()?;
    let command = hook_command(&exe)?;
    let home = codex_home().ok_or("Cannot locate Codex home")?;
    set_at(&home, &command, enabled)
}

fn set_at(home: &Path, command: &str, enabled: bool) -> Result<HookStatus, String> {
    let path = home.join("hooks.json");
    let original = read_config(&path)?;
    let updated = edit_config(original.as_deref(), command, enabled)?;
    if original.is_none() && !enabled {
        return status_at(&path, command);
    }
    fs::create_dir_all(home).map_err(|_| "Cannot create Codex home")?;
    let mut temp = tempfile::NamedTempFile::new_in(home).map_err(|_| "Cannot create hooks file")?;
    if let Ok(meta) = fs::metadata(&path) {
        temp.as_file()
            .set_permissions(meta.permissions())
            .map_err(|_| "Cannot preserve hooks permissions")?;
    }
    serde_json::to_writer_pretty(&mut temp, &updated).map_err(|_| "Cannot write hooks")?;
    temp.write_all(b"\n").map_err(|_| "Cannot write hooks")?;
    temp.as_file().sync_all().map_err(|_| "Cannot sync hooks")?;
    if read_config(&path)? != original {
        return Err("Codex hooks changed. Retry to preserve the current file.".into());
    }
    temp.persist(&path)
        .map_err(|_| "Cannot replace Codex hooks")?;
    status_at(&path, command)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(event: &str, turn: &str, tool: &str) -> HookInput {
        HookInput {
            hook_event_name: event.into(),
            session_id: "session-1".into(),
            turn_id: Some(turn.into()),
            tool_name: Some(tool.into()),
        }
    }

    #[test]
    fn observations_are_private_fresh_and_correlated() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let raw = br#"{"hook_event_name":"PermissionRequest","session_id":"session-1","turn_id":"turn-1","tool_name":"Bash","tool_input":{"command":"private secret"}}"#;
        record(serde_json::from_slice(raw).unwrap(), root, 1000).unwrap();
        assert_eq!(pending(root, "session-1", 1001).len(), 1);
        assert_eq!(pending(root, "session-1", 1121).len(), 0);
        assert_eq!(pending(root, "other", 1001).len(), 0);
        let files = pending_files(&root.join(hash("session-1")));
        assert!(!fs::read_to_string(&files[0].0).unwrap().contains("private"));
        record(input("PostToolUse", "other-turn", "Bash"), root, 1002).unwrap();
        assert_eq!(pending(root, "session-1", 1002).len(), 1);
        record(input("PostToolUse", "turn-1", "Bash"), root, 1003).unwrap();
        assert_eq!(pending(root, "session-1", 1003).len(), 0);
    }

    #[test]
    fn overlapping_requests_and_turn_end_are_conservative() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        record(input("PermissionRequest", "turn-1", "Bash"), root, 1000).unwrap();
        record(input("PermissionRequest", "turn-1", "Bash"), root, 1001).unwrap();
        assert_eq!(pending(root, "session-1", 1001).len(), 1);
        record(
            input("PermissionRequest", "turn-1", "apply_patch"),
            root,
            1001,
        )
        .unwrap();
        record(input("PostToolUse", "other-turn", "Bash"), root, 1002).unwrap();
        assert_eq!(pending(root, "session-1", 1002).len(), 2);
        record(input("Stop", "turn-1", ""), root, 1003).unwrap();
        assert_eq!(pending(root, "session-1", 1003).len(), 0);
        record(input("PermissionRequest", "turn-2", "Bash"), root, 1004).unwrap();
        record(input("UserPromptSubmit", "turn-3", ""), root, 1005).unwrap();
        assert_eq!(pending(root, "session-1", 1005).len(), 0);
    }

    #[test]
    fn config_merge_preserves_other_hooks_and_rejects_invalid_config() {
        let original = json!({"other":42,"hooks":{
            "PermissionRequest":[{"matcher":"Bash","hooks":[{"type":"command","command":"clawd"}]}],
            "OtherEvent":[{"hooks":[{"type":"command","command":"other"}]}]
        }});
        let command = "omnibotics-hook";
        let installed =
            edit_config(Some(&serde_json::to_vec(&original).unwrap()), command, true).unwrap();
        assert_eq!(
            installed["hooks"]["PermissionRequest"][0],
            original["hooks"]["PermissionRequest"][0]
        );
        let again = edit_config(
            Some(&serde_json::to_vec(&installed).unwrap()),
            command,
            true,
        )
        .unwrap();
        assert_eq!(installed, again);
        let removed = edit_config(
            Some(&serde_json::to_vec(&installed).unwrap()),
            command,
            false,
        )
        .unwrap();
        assert_eq!(removed["other"], 42);
        assert_eq!(
            removed["hooks"]["PermissionRequest"],
            original["hooks"]["PermissionRequest"]
        );
        assert_eq!(
            removed["hooks"]["OtherEvent"],
            original["hooks"]["OtherEvent"]
        );
        assert!(edit_config(Some(b"{invalid"), command, true).is_err());
        let foreign =
            json!({"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":FLAG}]}]}});
        assert!(edit_config(Some(&serde_json::to_vec(&foreign).unwrap()), command, true).is_err());
    }

    #[test]
    fn registration_and_removal_round_trip_in_a_temporary_home() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("hooks.json");
        fs::write(
            &path,
            r#"{"hooks":{"PermissionRequest":[{"hooks":[{"type":"command","command":"clawd"}]}]}}"#,
        )
        .unwrap();
        let command = hook_command(Path::new("/some path/omnibotics")).unwrap();
        assert!(set_at(home.path(), &command, true).unwrap().installed);
        assert!(status_at(&path, &command).unwrap().installed);
        assert!(!set_at(home.path(), &command, false).unwrap().installed);
        let value: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(
            value["hooks"]["PermissionRequest"][0]["hooks"][0]["command"],
            "clawd"
        );
    }

    #[test]
    fn rejects_unsafe_ids_and_symlink_config() {
        let dir = tempfile::tempdir().unwrap();
        record(
            HookInput {
                session_id: "../outside".into(),
                ..input("PermissionRequest", "turn", "Bash")
            },
            dir.path(),
            1000,
        )
        .unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let target = dir.path().join("target");
            fs::write(&target, "{}").unwrap();
            let link = dir.path().join("hooks.json");
            symlink(target, &link).unwrap();
            assert!(read_config(&link).is_err());
        }
    }
}
