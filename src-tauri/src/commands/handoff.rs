//! Cross-provider session handoff support (OM-36, docs/handoff-spec.md).
//!
//! Desktop-only for the MVP (spec §8 Q5). Everything here is read-only
//! toward provider session stores: the git probe only runs read-only git
//! invocations in the session's working directory, and the package writer
//! only creates a fresh directory under the user-chosen handoff base.
//! No process launches — seeded launch is OM-37.

use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// Git state captured at handoff time (spec §3). `available: false` is the
/// graceful-degradation answer for "not a git repo / git missing / cwd gone"
/// — assembly continues without git data instead of failing the handoff.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct HandoffGitState {
    pub available: bool,
    pub repo_root: Option<String>,
    pub branch: Option<String>,
    /// Set when the cwd is a linked worktree: the worktree's own path.
    pub worktree_path: Option<String>,
    pub is_worktree: bool,
    pub head_commit: Option<String>,
    pub head_subject: Option<String>,
    /// Raw `git status --porcelain` output (capped), empty when clean.
    pub status_porcelain: String,
    pub changed_entries: usize,
}

impl HandoffGitState {
    fn unavailable() -> Self {
        Self {
            available: false,
            repo_root: None,
            branch: None,
            worktree_path: None,
            is_worktree: false,
            head_commit: None,
            head_subject: None,
            status_porcelain: String::new(),
            changed_entries: 0,
        }
    }
}

const MAX_PORCELAIN_LINES: usize = 200;

fn run_git(dir: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_string(),
    )
}

/// Assemble git state from the individual probe outputs. Pure so the
/// parsing/degradation rules are unit-testable without a repo on disk.
fn assemble_git_state(
    repo_root: Option<String>,
    branch: Option<String>,
    head: Option<String>,
    git_dir: Option<String>,
    git_common_dir: Option<String>,
    status: Option<String>,
) -> HandoffGitState {
    let Some(repo_root) = repo_root.filter(|s| !s.is_empty()) else {
        return HandoffGitState::unavailable();
    };
    // A linked worktree's --git-dir differs from --git-common-dir.
    let is_worktree = match (&git_dir, &git_common_dir) {
        (Some(d), Some(c)) => d != c,
        _ => false,
    };
    let (head_commit, head_subject) = match head {
        Some(h) => {
            let mut parts = h.splitn(2, '|');
            let hash = parts.next().unwrap_or_default().to_string();
            let subject = parts.next().unwrap_or_default().to_string();
            (
                (!hash.is_empty()).then_some(hash),
                (!subject.is_empty()).then_some(subject),
            )
        }
        None => (None, None),
    };
    let status = status.unwrap_or_default();
    let lines: Vec<&str> = status.lines().filter(|l| !l.is_empty()).collect();
    let changed_entries = lines.len();
    let status_porcelain = lines
        .into_iter()
        .take(MAX_PORCELAIN_LINES)
        .collect::<Vec<_>>()
        .join("\n");
    HandoffGitState {
        available: true,
        worktree_path: is_worktree.then(|| repo_root.clone()),
        repo_root: Some(repo_root),
        branch: branch.filter(|s| !s.is_empty()),
        is_worktree,
        head_commit,
        head_subject,
        status_porcelain,
        changed_entries,
    }
}

/// Read-only git state for `cwd` (spec §3). Never errors on a non-repo:
/// the brief records "unavailable" and assembly continues.
#[tauri::command]
pub async fn get_handoff_git_state(cwd: String) -> Result<HandoffGitState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&cwd);
        if !path.is_absolute() || !path.is_dir() {
            return HandoffGitState::unavailable();
        }
        let safe = match path.canonicalize() {
            Ok(p) => p,
            Err(_) => return HandoffGitState::unavailable(),
        };
        let repo_root = run_git(&safe, &["rev-parse", "--show-toplevel"]);
        if repo_root.is_none() {
            return HandoffGitState::unavailable();
        }
        let branch = run_git(&safe, &["branch", "--show-current"])
            .filter(|s| !s.is_empty())
            .or_else(|| run_git(&safe, &["rev-parse", "--abbrev-ref", "HEAD"]));
        let head = run_git(&safe, &["log", "-1", "--pretty=format:%H|%s"]);
        let git_dir = run_git(&safe, &["rev-parse", "--git-dir"]);
        let git_common_dir = run_git(&safe, &["rev-parse", "--git-common-dir"]);
        let status = run_git(&safe, &["status", "--porcelain"]);
        assemble_git_state(repo_root, branch, head, git_dir, git_common_dir, status)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))
}

/// Default package base: `~/Documents/Omnilogue Handoffs/` (spec §8 Q1).
#[tauri::command]
pub async fn get_handoff_default_dir() -> Result<String, String> {
    let documents =
        dirs::document_dir().or_else(|| crate::utils::home_dir().map(|h| h.join("Documents")));
    let dir = documents
        .ok_or_else(|| "Could not determine the Documents directory".to_string())?
        .join("Omnilogue Handoffs");
    Ok(dir.to_string_lossy().to_string())
}

/// Validate a package directory the app is about to create: absolute, no
/// `..` components (same discipline as `validate_dialog_path`).
fn validate_package_dir(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Package path must be absolute".to_string());
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Package path cannot contain '..' components".to_string());
    }
    Ok(())
}

/// Create the (empty) package directory so the existing `write_text_file`
/// command — which requires an existing parent — can write the package
/// files into it. Returns the directory path unchanged.
#[tauri::command]
pub async fn create_handoff_package_dir(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = PathBuf::from(&path);
        validate_package_dir(&dir)?;
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create package directory {}: {e}", dir.display()))?;
        Ok(path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_repo_is_unavailable() {
        let state = assemble_git_state(None, None, None, None, None, None);
        assert!(!state.available);
        assert_eq!(state.changed_entries, 0);
    }

    #[test]
    fn clean_repo_state() {
        let state = assemble_git_state(
            Some("/repo".into()),
            Some("main".into()),
            Some("abc123|subject line".into()),
            Some(".git".into()),
            Some(".git".into()),
            Some(String::new()),
        );
        assert!(state.available);
        assert!(!state.is_worktree);
        assert_eq!(state.branch.as_deref(), Some("main"));
        assert_eq!(state.head_commit.as_deref(), Some("abc123"));
        assert_eq!(state.head_subject.as_deref(), Some("subject line"));
        assert_eq!(state.changed_entries, 0);
    }

    #[test]
    fn linked_worktree_detected_and_status_counted() {
        let state = assemble_git_state(
            Some("/wt".into()),
            Some("feat".into()),
            Some("def456|wip".into()),
            Some("/repo/.git/worktrees/wt".into()),
            Some("/repo/.git".into()),
            Some(" M a.txt\n?? b.txt\n".into()),
        );
        assert!(state.is_worktree);
        assert_eq!(state.worktree_path.as_deref(), Some("/wt"));
        assert_eq!(state.changed_entries, 2);
    }

    #[test]
    fn package_dir_validation() {
        if cfg!(windows) {
            return;
        }
        assert!(validate_package_dir(Path::new("/tmp/handoffs/pkg")).is_ok());
        assert!(validate_package_dir(Path::new("relative/pkg")).is_err());
        assert!(validate_package_dir(Path::new("/tmp/../etc")).is_err());
    }
}
