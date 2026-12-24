//! Quarantine & restore for cleanup (OM-28) — built on the OM-27 task &
//! receipt catalogue.
//!
//! Cleanup no longer sends session artifacts straight to the system trash:
//! targets move into an app-owned quarantine area inside the fork's OWN
//! data directory (never a provider store), one batch per cleanup action,
//! with a catalogue task prepared + approved over the targets first
//! (digests + outcome only — the catalogue schema has no contents column)
//! and a receipt recorded once the move lands. A JSON index in the
//! quarantine area maps every held item back to its original location.
//!
//! Restore verifies the held item against its receipt digest BEFORE
//! moving it back and fails closed on any mismatch; it also refuses to
//! overwrite anything that now sits at the original location. Permanent
//! deletion is a separate action that requires an explicit confirmation
//! flag and revalidates the item through the catalogue before removing it.

use crate::task_catalogue::{catalogue_path, snapshot_target, Catalogue};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const QUARANTINE_DIRNAME: &str = "quarantine";
pub const QUARANTINE_INDEX_FILENAME: &str = "quarantine-index.json";
/// The bundle identifier from `src-tauri/tauri.conf.json`; the quarantine
/// lives under the same app data dir Tauri hands the catalogue commands.
pub const APP_DATA_DIRNAME: &str = "app.teambotics.omnilogue-fork";

/// The app data dir as `dirs::data_dir()` resolves it — the same directory
/// `AppHandle::path().app_data_dir()` returns for this bundle identifier.
/// Used by the session delete/clear commands, which have no `AppHandle`.
pub fn default_app_data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|dir| dir.join(APP_DATA_DIRNAME))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuarantineStatus {
    Held,
    Restored,
    Purged,
}

/// One held (or resolved) item. Paths + digest + provenance ONLY — the
/// item's contents never enter the index.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarantineItem {
    pub id: String,
    /// The OM-27 catalogue task that receipts this item's batch.
    pub task_id: String,
    pub original_path: String,
    pub quarantine_path: String,
    /// "file" | "directory"
    pub kind: String,
    pub size: u64,
    pub digest: String,
    /// Which cleanup action held it: "session-delete" | "clear-unavailable".
    pub source: String,
    pub provider: Option<String>,
    pub session_path: Option<String>,
    pub quarantined_at_ms: i64,
    pub status: QuarantineStatus,
    pub resolved_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct QuarantineIndex {
    version: u32,
    items: Vec<QuarantineItem>,
}

impl Default for QuarantineIndex {
    fn default() -> Self {
        Self {
            version: 1,
            items: Vec::new(),
        }
    }
}

pub struct QuarantineStore {
    app_data_dir: PathBuf,
    root: PathBuf,
}

impl QuarantineStore {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        let root = app_data_dir.join(QUARANTINE_DIRNAME);
        std::fs::create_dir_all(&root).map_err(|e| format!("cannot create quarantine dir: {e}"))?;
        Ok(Self {
            app_data_dir: app_data_dir.to_path_buf(),
            root,
        })
    }

    pub fn open_default() -> Result<Self, String> {
        let dir = default_app_data_dir().ok_or_else(|| "no app data dir".to_string())?;
        Self::open(&dir)
    }

    fn index_path(&self) -> PathBuf {
        self.root.join(QUARANTINE_INDEX_FILENAME)
    }

    fn load_index(&self) -> Result<QuarantineIndex, String> {
        match std::fs::read_to_string(self.index_path()) {
            Ok(text) => {
                serde_json::from_str(&text).map_err(|e| format!("quarantine index is corrupt: {e}"))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(QuarantineIndex::default()),
            Err(e) => Err(format!("cannot read quarantine index: {e}")),
        }
    }

    fn save_index(&self, index: &QuarantineIndex) -> Result<(), String> {
        let text = serde_json::to_string_pretty(index).map_err(|e| e.to_string())?;
        let tmp = self.root.join(format!(".index-{}.tmp", std::process::id()));
        std::fs::write(&tmp, text).map_err(|e| format!("cannot write quarantine index: {e}"))?;
        let target = self.index_path();
        if target.exists() {
            // Windows rename refuses to replace an existing file.
            let _ = std::fs::remove_file(&target);
        }
        std::fs::rename(&tmp, &target).map_err(|e| format!("cannot save quarantine index: {e}"))
    }

    fn catalogue(&self) -> Result<Catalogue, String> {
        Catalogue::open(&catalogue_path(&self.app_data_dir))
    }

    /// Move every target into quarantine as one batch, receipted by one
    /// catalogue task. All-or-nothing: any failure rolls the already-moved
    /// targets back to their original locations and records a failed
    /// outcome, so a caller can fall back to its previous behaviour with
    /// the targets untouched.
    pub fn quarantine_batch(
        &self,
        source: &str,
        provider: Option<&str>,
        session_path: Option<&str>,
        targets: &[PathBuf],
    ) -> Result<Vec<QuarantineItem>, String> {
        if targets.is_empty() {
            return Err("nothing to quarantine".to_string());
        }
        for target in targets {
            let meta = std::fs::symlink_metadata(target)
                .map_err(|_| format!("quarantine target not found: {}", target.display()))?;
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "quarantine target is a symlink: {}",
                    target.display()
                ));
            }
            if !meta.is_file() && !meta.is_dir() {
                return Err(format!(
                    "quarantine target is not a file or directory: {}",
                    target.display()
                ));
            }
        }

        let catalogue = self.catalogue()?;
        let task = catalogue.prepare("cleanup-quarantine", targets)?;
        // Approval revalidates every target against its snapshot and fails
        // closed on drift — nothing moves for a drifted batch.
        catalogue.approve(&task.id)?;

        let batch_dir = self.root.join(&task.id);
        let attempt = Self::move_batch(&task, &batch_dir, targets, source, provider, session_path);
        let items = match attempt {
            Ok(items) => items,
            Err(e) => {
                let _ = catalogue.record_outcome(&task.id, "failed");
                return Err(e);
            }
        };

        let mut index = self.load_index()?;
        index.items.extend(items.iter().cloned());
        if let Err(e) = self.save_index(&index) {
            // The index is the map back home; without it the batch must not
            // stand. Roll the moves back before reporting failure.
            for item in &items {
                let _ = move_path(
                    Path::new(&item.quarantine_path),
                    Path::new(&item.original_path),
                );
            }
            let _ = std::fs::remove_dir_all(&batch_dir);
            let _ = catalogue.record_outcome(&task.id, "failed");
            return Err(e);
        }
        catalogue.record_outcome(&task.id, "applied")?;
        Ok(items)
    }

    fn move_batch(
        task: &crate::task_catalogue::TaskRecord,
        batch_dir: &Path,
        targets: &[PathBuf],
        source: &str,
        provider: Option<&str>,
        session_path: Option<&str>,
    ) -> Result<Vec<QuarantineItem>, String> {
        std::fs::create_dir_all(batch_dir)
            .map_err(|e| format!("cannot create quarantine batch dir: {e}"))?;
        let mut items: Vec<QuarantineItem> = Vec::new();
        for (i, target) in targets.iter().enumerate() {
            let snapshot = task
                .targets
                .get(i)
                .ok_or_else(|| "catalogue snapshot is missing a target".to_string())?;
            let name = target
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "target".to_string());
            // Captured before the move: afterwards the target is gone.
            let kind = if target.is_dir() { "directory" } else { "file" }.to_string();
            let dest = batch_dir.join(format!("{i}-{name}"));
            let moved = move_path(target, &dest).and_then(|()| {
                // The held copy must hash to the receipt digest before the
                // batch counts as moved.
                match snapshot_target(&dest) {
                    Ok((digest, _, _)) if digest == snapshot.digest => Ok(()),
                    Ok(_) => Err("quarantined copy failed its integrity check".to_string()),
                    Err(e) => Err(e),
                }
            });
            if let Err(e) = moved {
                // Roll back this target (if it moved) and every earlier one.
                if dest.exists() {
                    let _ = move_path(&dest, target);
                }
                for item in &items {
                    let _ = move_path(
                        Path::new(&item.quarantine_path),
                        Path::new(&item.original_path),
                    );
                }
                let _ = std::fs::remove_dir_all(batch_dir);
                return Err(e);
            }
            items.push(QuarantineItem {
                id: uuid::Uuid::new_v4().to_string(),
                task_id: task.id.clone(),
                original_path: target.to_string_lossy().to_string(),
                quarantine_path: dest.to_string_lossy().to_string(),
                kind,
                size: snapshot.size,
                digest: snapshot.digest.clone(),
                source: source.to_string(),
                provider: provider.map(str::to_string),
                session_path: session_path.map(str::to_string),
                quarantined_at_ms: now_ms(),
                status: QuarantineStatus::Held,
                resolved_at_ms: None,
            });
        }
        Ok(items)
    }

    /// All items, newest first — held and resolved alike (the view filters).
    pub fn list_items(&self) -> Result<Vec<QuarantineItem>, String> {
        let mut items = self.load_index()?.items;
        items.sort_by_key(|item| std::cmp::Reverse(item.quarantined_at_ms));
        Ok(items)
    }

    fn held_item(index: &QuarantineIndex, id: &str) -> Result<QuarantineItem, String> {
        let item = index
            .items
            .iter()
            .find(|item| item.id == id)
            .cloned()
            .ok_or_else(|| format!("unknown quarantine item: {id}"))?;
        if item.status != QuarantineStatus::Held {
            return Err(format!(
                "quarantine item is not held (status: {:?})",
                item.status
            ));
        }
        Ok(item)
    }

    fn mark_resolved(&self, id: &str, status: QuarantineStatus) -> Result<QuarantineItem, String> {
        let mut index = self.load_index()?;
        let item = index
            .items
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| format!("unknown quarantine item: {id}"))?;
        item.status = status;
        item.resolved_at_ms = Some(now_ms());
        let resolved = item.clone();
        self.save_index(&index)?;
        Ok(resolved)
    }

    /// Verify-then-move-back. Fails closed: a digest mismatch, a missing
    /// held copy, or anything now occupying the original location all
    /// refuse the restore and leave the item held.
    pub fn restore_item(&self, id: &str) -> Result<QuarantineItem, String> {
        let index = self.load_index()?;
        let item = Self::held_item(&index, id)?;
        let held_path = Path::new(&item.quarantine_path);
        let original_path = Path::new(&item.original_path);

        let (digest, _, _) = snapshot_target(held_path)
            .map_err(|e| format!("held copy cannot be verified, restore refused: {e}"))?;
        if digest != item.digest {
            return Err(
                "held copy failed its integrity check against the catalogue receipt; restore refused"
                    .to_string(),
            );
        }
        if original_path.exists() || std::fs::symlink_metadata(original_path).is_ok() {
            return Err(format!(
                "the original location is occupied again ({}); restore refused rather than overwrite",
                item.original_path
            ));
        }

        // Receipt the restore itself: prepare + approve revalidates the
        // held copy at approval time, then the outcome is recorded.
        let catalogue = self.catalogue()?;
        let task = catalogue.prepare("quarantine-restore", &[held_path.to_path_buf()])?;
        catalogue.approve(&task.id)?;

        if let Some(parent) = original_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("cannot recreate the original folder: {e}"))?;
        }
        if let Err(e) = move_path(held_path, original_path) {
            let _ = catalogue.record_outcome(&task.id, "failed");
            return Err(e);
        }
        match snapshot_target(original_path) {
            Ok((digest, _, _)) if digest == item.digest => {}
            _ => {
                // Put it back in quarantine rather than leave a bad copy in
                // the provider store.
                let _ = move_path(original_path, held_path);
                let _ = catalogue.record_outcome(&task.id, "failed");
                return Err(
                    "restored copy failed its integrity check; it was returned to quarantine"
                        .to_string(),
                );
            }
        }
        catalogue.record_outcome(&task.id, "applied")?;
        self.mark_resolved(id, QuarantineStatus::Restored)
    }

    /// Permanent deletion: a separate, explicit action. `confirm` must be
    /// true (the UI collects its own confirmation first), the item must be
    /// inside the quarantine root, and the catalogue revalidates its digest
    /// before anything is removed.
    pub fn purge_item(&self, id: &str, confirm: bool) -> Result<QuarantineItem, String> {
        if !confirm {
            return Err("permanent deletion requires explicit confirmation".to_string());
        }
        let index = self.load_index()?;
        let item = Self::held_item(&index, id)?;
        let held_path = Path::new(&item.quarantine_path);
        if !held_path.starts_with(&self.root) {
            return Err(
                "quarantine item is outside the quarantine area; purge refused".to_string(),
            );
        }
        let catalogue = self.catalogue()?;
        let task = catalogue.prepare("quarantine-purge", &[held_path.to_path_buf()])?;
        catalogue.approve(&task.id)?;

        let removed = if held_path.is_dir() {
            std::fs::remove_dir_all(held_path)
        } else {
            std::fs::remove_file(held_path)
        };
        if let Err(e) = removed {
            let _ = catalogue.record_outcome(&task.id, "failed");
            return Err(format!("permanent deletion failed: {e}"));
        }
        catalogue.record_outcome(&task.id, "applied")?;
        self.mark_resolved(id, QuarantineStatus::Purged)
    }
}

/// Move a file or directory, falling back to copy-verify-delete when the
/// rename crosses filesystems (quarantine and a provider store may live on
/// different mounts). The copy is digest-verified by the caller.
fn move_path(src: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
    }
    if std::fs::rename(src, dest).is_ok() {
        Ok(())
    } else {
        copy_recursive(src, dest)?;
        let removed = if src.is_dir() {
            std::fs::remove_dir_all(src)
        } else {
            std::fs::remove_file(src)
        };
        removed.map_err(|e| {
            format!(
                "copied but could not remove the original {}: {e}",
                src.display()
            )
        })
    }
}

fn copy_recursive(src: &Path, dest: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(src)
        .map_err(|e| format!("cannot inspect {}: {e}", src.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!("refusing to copy a symlink: {}", src.display()));
    }
    if meta.is_dir() {
        std::fs::create_dir_all(dest)
            .map_err(|e| format!("cannot create {}: {e}", dest.display()))?;
        for entry in
            std::fs::read_dir(src).map_err(|e| format!("cannot read {}: {e}", src.display()))?
        {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_recursive(&entry.path(), &dest.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dest)
            .map(|_| ())
            .map_err(|e| format!("cannot copy {}: {e}", src.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_catalogue::TaskState;

    fn store(dir: &Path) -> QuarantineStore {
        QuarantineStore::open(dir).unwrap()
    }

    fn write_file(path: &Path, contents: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    #[test]
    fn file_round_trip_with_catalogue_receipt() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let original = dir.path().join("provider").join("sess-1.jsonl");
        write_file(&original, b"{\"type\":\"user\"}\n");

        let items = store
            .quarantine_batch(
                "session-delete",
                Some("claude"),
                Some(&original.to_string_lossy()),
                std::slice::from_ref(&original),
            )
            .unwrap();
        assert_eq!(items.len(), 1);
        assert!(
            !original.exists(),
            "original must move out of the provider store"
        );
        let item = &items[0];
        assert_eq!(item.status, QuarantineStatus::Held);
        assert!(Path::new(&item.quarantine_path).exists());

        // The catalogue holds the receipt: digests + outcome, applied.
        let catalogue = Catalogue::open(&catalogue_path(dir.path())).unwrap();
        let task = catalogue.get_task(&item.task_id).unwrap().unwrap();
        assert_eq!(task.kind, "cleanup-quarantine");
        assert_eq!(task.state, TaskState::Applied);
        assert_eq!(
            task.receipt.unwrap().target_digests,
            vec![item.digest.clone()]
        );

        let listed = store.list_items().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, item.id);

        let restored = store.restore_item(&item.id).unwrap();
        assert_eq!(restored.status, QuarantineStatus::Restored);
        assert_eq!(std::fs::read(&original).unwrap(), b"{\"type\":\"user\"}\n");
        assert!(!Path::new(&item.quarantine_path).exists());
    }

    #[test]
    fn directory_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let folder = dir.path().join("provider").join("sess-2");
        write_file(&folder.join("sub").join("tool.json"), b"{}");
        write_file(&folder.join("a.jsonl"), b"{}\n");

        let items = store
            .quarantine_batch(
                "session-delete",
                Some("claude"),
                None,
                std::slice::from_ref(&folder),
            )
            .unwrap();
        assert_eq!(items[0].kind, "directory");
        assert!(!folder.exists());

        store.restore_item(&items[0].id).unwrap();
        assert_eq!(
            std::fs::read(folder.join("sub").join("tool.json")).unwrap(),
            b"{}"
        );
        assert_eq!(std::fs::read(folder.join("a.jsonl")).unwrap(), b"{}\n");
    }

    #[test]
    fn restore_fails_closed_on_drift() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let original = dir.path().join("provider").join("sess-3.jsonl");
        write_file(&original, b"original");

        let items = store
            .quarantine_batch(
                "session-delete",
                Some("claude"),
                None,
                std::slice::from_ref(&original),
            )
            .unwrap();
        let item = &items[0];
        // Tamper with the held copy: restore must refuse, item stays held.
        std::fs::write(&item.quarantine_path, b"tampered").unwrap();
        let err = store.restore_item(&item.id).unwrap_err();
        assert!(err.contains("integrity check"), "{err}");
        assert!(!original.exists());
        assert_eq!(
            store.list_items().unwrap()[0].status,
            QuarantineStatus::Held
        );
    }

    #[test]
    fn restore_refuses_to_overwrite_an_occupied_location() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let original = dir.path().join("provider").join("sess-4.jsonl");
        write_file(&original, b"first");
        let items = store
            .quarantine_batch(
                "session-delete",
                Some("claude"),
                None,
                std::slice::from_ref(&original),
            )
            .unwrap();
        write_file(&original, b"someone else recreated this");
        assert!(store.restore_item(&items[0].id).is_err());
        assert_eq!(
            std::fs::read(&original).unwrap(),
            b"someone else recreated this"
        );
    }

    #[test]
    fn purge_requires_confirmation_and_is_permanent() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let original = dir.path().join("provider").join("sess-5.jsonl");
        write_file(&original, b"bye");
        let items = store
            .quarantine_batch(
                "clear-unavailable",
                Some("codex"),
                None,
                std::slice::from_ref(&original),
            )
            .unwrap();
        let item = &items[0];

        // No confirmation flag → refused, item untouched.
        assert!(store.purge_item(&item.id, false).is_err());
        assert!(Path::new(&item.quarantine_path).exists());

        let purged = store.purge_item(&item.id, true).unwrap();
        assert_eq!(purged.status, QuarantineStatus::Purged);
        assert!(!Path::new(&item.quarantine_path).exists());
        // A purged item can no longer be restored.
        assert!(store.restore_item(&item.id).is_err());
    }

    #[test]
    fn batch_is_all_or_nothing_when_a_target_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let store = store(dir.path());
        let present = dir.path().join("provider").join("sess-6.jsonl");
        write_file(&present, b"here");
        let missing = dir.path().join("provider").join("gone.jsonl");
        assert!(store
            .quarantine_batch(
                "session-delete",
                Some("claude"),
                None,
                &[present.clone(), missing]
            )
            .is_err());
        assert!(
            present.exists(),
            "a failed batch must leave every target in place"
        );
        assert_eq!(store.list_items().unwrap(), Vec::<QuarantineItem>::new());
    }
}
