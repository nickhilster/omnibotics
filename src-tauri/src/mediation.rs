//! Permissions mediation foundation (OM-26) — see docs/mediation-design.md.
//!
//! Encodes `CodexSidecar`'s exact rule set. Nothing here executes anything:
//! the mediator only classifies requests and records decisions. Later
//! features (OM-29/30/31) route requests through it.
//!
//! Invariants, enforced by the type system / API shape:
//! - Command-execution approvals are auto-declined, always.
//! - File changes with any path outside the fixed scope are auto-declined;
//!   all-inside becomes a pending human decision.
//! - The ONLY human resolutions are `AllowOnce` and `Decline` — there is
//!   no always-allow variant anywhere in this module.
//! - Unknown request types are protocol-REJECTED (-32601), not declined.
//! - While any approval is pending, `can_submit_turn()` is false.
//! - Allow-once consumes the approval: resolving removes it; a second
//!   resolve of the same id fails.

use crate::task_catalogue::Catalogue;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

/// A fixed scope: one workspace root, chosen before a run starts and never
/// widened afterwards. There is deliberately no mutator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scope {
    root: PathBuf,
}

impl Scope {
    pub fn new(workspace_root: PathBuf) -> Self {
        Self {
            root: normalize_lexical(&workspace_root),
        }
    }
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Lexical containment check, plus symlink-indirection detection on the
    /// components that exist on disk. The root itself counts as inside
    /// (matching Sidecar's `isInsideChatWorkspace`).
    pub fn contains(&self, candidate: &Path) -> bool {
        let joined = if candidate.is_absolute() {
            normalize_lexical(candidate)
        } else {
            normalize_lexical(&self.root.join(candidate))
        };
        if !joined.starts_with(&self.root) {
            return false;
        }
        // Symlink indirection: any existing component of the resolved path
        // (below the filesystem root) that is a symlink can redirect the
        // remainder outside the scope — treat it as outside, fail closed.
        let mut cur = PathBuf::new();
        for comp in joined.components() {
            cur.push(comp.as_os_str());
            if let Ok(md) = std::fs::symlink_metadata(&cur) {
                if md.file_type().is_symlink() {
                    // The root itself may legitimately be reached via a
                    // symlink on some systems; only components strictly
                    // below-or-equal beyond the root's own depth that are
                    // symlinks inside the tree count as indirection. To stay
                    // fail-closed yet usable, reject symlinks strictly
                    // inside the workspace tree.
                    if cur != self.root && cur.starts_with(&self.root) {
                        return false;
                    }
                }
            }
        }
        true
    }
}

/// Resolve `.`/`..` lexically (no filesystem access, no symlink resolution).
fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::RootDir => out.push(Path::new("/")),
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::Normal(c) => out.push(c),
        }
    }
    if out.as_os_str().is_empty() {
        out.push(".");
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediationRequest {
    /// `item/commandExecution/requestApproval`
    CommandExecution { summary: String },
    /// `item/fileChange/requestApproval`
    FileChange { paths: Vec<PathBuf>, reason: String },
    /// Anything else.
    Other { method: String },
}

impl MediationRequest {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::CommandExecution { .. } => "command-execution",
            Self::FileChange { .. } => "file-change",
            Self::Other { .. } => "other",
        }
    }
}

/// The complete set of human resolutions. Deliberately exactly two variants:
/// an always-allow decision is unrepresentable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HumanDecision {
    AllowOnce,
    Decline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PendingApproval {
    pub id: String,
    pub paths: Vec<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub enum MediationOutcome {
    /// Rule 1/2: auto-declined (scope violation). Never a human decision.
    AutoDeclined { reason: String },
    /// Rule 2: all paths in scope — awaiting the human.
    Pending(PendingApproval),
    /// Rule 3: protocol rejection, distinct from a decline.
    Rejected { code: i32, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MediationEvent {
    pub request_kind: String,
    pub decision: String,
    pub paths: Vec<String>,
    pub reason: String,
}

pub struct Mediator {
    scope: Scope,
    pending: HashMap<String, PendingApproval>,
    events: Vec<MediationEvent>,
    catalogue: Option<Catalogue>,
}

impl Mediator {
    pub fn new(scope: Scope) -> Self {
        Self {
            scope,
            pending: HashMap::new(),
            events: Vec::new(),
            catalogue: None,
        }
    }

    /// A mediator whose every decision is also persisted as an auditable
    /// event in the OM-27 catalogue.
    pub fn with_catalogue(scope: Scope, catalogue: Catalogue) -> Self {
        Self {
            scope,
            pending: HashMap::new(),
            events: Vec::new(),
            catalogue: Some(catalogue),
        }
    }

    pub fn scope(&self) -> &Scope {
        &self.scope
    }

    fn record(&mut self, kind: &str, decision: &str, paths: Vec<String>, reason: String) {
        if let Some(cat) = &self.catalogue {
            // Audit persistence is best-effort at this layer: a catalogue
            // write failure must not turn a decline into an allow. The
            // in-memory log below always records the decision.
            let _ = cat.record_mediation_event(kind, decision, &paths, &reason);
        }
        self.events.push(MediationEvent {
            request_kind: kind.to_string(),
            decision: decision.to_string(),
            paths,
            reason,
        });
    }

    pub fn events(&self) -> &[MediationEvent] {
        &self.events
    }

    /// Number of mediation events persisted in the attached catalogue
    /// (0 when no catalogue is attached).
    pub fn catalogue_event_count(&self) -> i64 {
        self.catalogue
            .as_ref()
            .and_then(|c| c.mediation_event_count().ok())
            .unwrap_or(0)
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    /// Pending-approval blocking rule: callers must honour this before
    /// submitting a new turn.
    pub fn can_submit_turn(&self) -> bool {
        self.pending.is_empty()
    }

    pub fn mediate(&mut self, request: MediationRequest) -> MediationOutcome {
        match request {
            MediationRequest::CommandExecution { summary } => {
                let reason = "command-execution approvals are always declined: an approval must never become a privilege-escalation path".to_string();
                self.record(
                    "command-execution",
                    "auto-declined",
                    vec![summary],
                    reason.clone(),
                );
                MediationOutcome::AutoDeclined { reason }
            }
            MediationRequest::FileChange { paths, reason } => {
                let path_strs: Vec<String> = paths
                    .iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                if paths.is_empty() || paths.iter().any(|p| !self.scope.contains(p)) {
                    let r =
                        "a file change fell outside the fixed workspace scope, so it was declined"
                            .to_string();
                    self.record("file-change", "auto-declined", path_strs, r.clone());
                    return MediationOutcome::AutoDeclined { reason: r };
                }
                let approval = PendingApproval {
                    id: uuid::Uuid::new_v4().to_string(),
                    paths: path_strs.clone(),
                    reason: reason.clone(),
                };
                self.pending.insert(approval.id.clone(), approval.clone());
                self.record("file-change", "pending", path_strs, reason);
                MediationOutcome::Pending(approval)
            }
            MediationRequest::Other { method } => {
                let message = format!("unsupported request type: {method}");
                self.record("other", "rejected", vec![method], message.clone());
                MediationOutcome::Rejected {
                    code: -32601,
                    message,
                }
            }
        }
    }

    /// Resolve a pending approval. Accepts ONLY `HumanDecision`
    /// (`AllowOnce` | `Decline`) — no always-allow exists to pass.
    /// Resolving consumes the approval: a second resolve of the same id
    /// returns an error.
    pub fn resolve(
        &mut self,
        approval_id: &str,
        decision: HumanDecision,
    ) -> Result<HumanDecision, String> {
        let approval = self
            .pending
            .remove(approval_id)
            .ok_or_else(|| format!("unknown or already-consumed approval id: {approval_id}"))?;
        let label = match decision {
            HumanDecision::AllowOnce => "allow-once",
            HumanDecision::Decline => "declined",
        };
        self.record("file-change", label, approval.paths, approval.reason);
        Ok(decision)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mediator() -> Mediator {
        Mediator::new(Scope::new(PathBuf::from("/workspace/project")))
    }

    #[test]
    fn command_request_auto_declined() {
        let mut m = mediator();
        let out = m.mediate(MediationRequest::CommandExecution {
            summary: "rm -rf /".into(),
        });
        assert!(matches!(out, MediationOutcome::AutoDeclined { .. }));
        assert!(m.can_submit_turn());
        assert_eq!(m.events().len(), 1);
        assert_eq!(m.events()[0].decision, "auto-declined");
    }

    #[test]
    fn file_change_fully_inside_is_pending() {
        let mut m = mediator();
        let out = m.mediate(MediationRequest::FileChange {
            paths: vec![
                PathBuf::from("/workspace/project/src/main.rs"),
                PathBuf::from("relative/ok.txt"),
            ],
            reason: "edit".into(),
        });
        assert!(matches!(out, MediationOutcome::Pending(_)));
        assert_eq!(m.pending_count(), 1);
    }

    #[test]
    fn file_change_with_one_outside_path_auto_declines() {
        let mut m = mediator();
        let out = m.mediate(MediationRequest::FileChange {
            paths: vec![
                PathBuf::from("/workspace/project/ok.txt"),
                PathBuf::from("/etc/passwd"),
            ],
            reason: "edit".into(),
        });
        assert!(matches!(out, MediationOutcome::AutoDeclined { .. }));
        assert_eq!(m.pending_count(), 0);
    }

    #[test]
    fn dotdot_traversal_auto_declines() {
        let mut m = mediator();
        for p in [
            "/workspace/project/../secret.txt",
            "/workspace/project/sub/../../secret.txt",
            "../outside.txt",
        ] {
            let out = m.mediate(MediationRequest::FileChange {
                paths: vec![PathBuf::from(p)],
                reason: "edit".into(),
            });
            assert!(
                matches!(out, MediationOutcome::AutoDeclined { .. }),
                "path {p} must decline"
            );
        }
        assert_eq!(m.pending_count(), 0);
    }

    #[test]
    fn unknown_request_type_is_rejected_not_declined() {
        let mut m = mediator();
        let out = m.mediate(MediationRequest::Other {
            method: "item/somethingElse".into(),
        });
        match out {
            MediationOutcome::Rejected { code, .. } => assert_eq!(code, -32601),
            other => panic!("expected Rejected, got {other:?}"),
        }
    }

    #[test]
    fn allow_once_consumes_the_approval() {
        let mut m = mediator();
        let out = m.mediate(MediationRequest::FileChange {
            paths: vec![PathBuf::from("/workspace/project/a.txt")],
            reason: "edit".into(),
        });
        let MediationOutcome::Pending(p) = out else {
            panic!("expected pending")
        };
        assert_eq!(
            m.resolve(&p.id, HumanDecision::AllowOnce).unwrap(),
            HumanDecision::AllowOnce
        );
        // Second use of the same id fails — allow-once cannot be replayed.
        assert!(m.resolve(&p.id, HumanDecision::AllowOnce).is_err());
        assert!(m.resolve(&p.id, HumanDecision::Decline).is_err());
    }

    #[test]
    fn pending_approval_blocks_new_turn_until_resolved() {
        let mut m = mediator();
        assert!(m.can_submit_turn());
        let out = m.mediate(MediationRequest::FileChange {
            paths: vec![PathBuf::from("/workspace/project/a.txt")],
            reason: "edit".into(),
        });
        let MediationOutcome::Pending(p) = out else {
            panic!("expected pending")
        };
        assert!(
            !m.can_submit_turn(),
            "pending approval must block new turns"
        );
        m.resolve(&p.id, HumanDecision::Decline).unwrap();
        assert!(m.can_submit_turn());
    }

    #[test]
    fn resolve_accepts_only_allow_once_or_decline_by_api_shape() {
        // API-shape assertion: `HumanDecision` — the only type `resolve`
        // accepts — has exactly two variants, neither of which is an
        // always-allow. If a third variant is ever added, this test's
        // exhaustive match stops compiling until the design is re-reviewed.
        fn variant_count(d: HumanDecision) -> u8 {
            match d {
                HumanDecision::AllowOnce => 1,
                HumanDecision::Decline => 2,
            }
        }
        assert_eq!(variant_count(HumanDecision::AllowOnce), 1);
        assert_eq!(variant_count(HumanDecision::Decline), 2);
        let json = serde_json::to_string(&HumanDecision::AllowOnce).unwrap();
        assert_eq!(json, "\"allow-once\"");
        assert!(!json.contains("always"));
    }

    #[test]
    fn decisions_are_recorded_in_catalogue_when_attached() {
        let cat = Catalogue::open_in_memory().unwrap();
        let mut m = Mediator::with_catalogue(Scope::new(PathBuf::from("/workspace/project")), cat);
        m.mediate(MediationRequest::CommandExecution {
            summary: "x".into(),
        });
        assert_eq!(m.events().len(), 1);
        assert_eq!(m.catalogue_event_count(), 1);
    }
}
