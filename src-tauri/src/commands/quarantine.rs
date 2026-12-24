//! Tauri command surface for quarantine & restore (OM-28).
//!
//! The store lives in the app's own data directory, beside the OM-27
//! catalogue it receipts through. Listing is read-only; restore verifies
//! the held item against its catalogue receipt digest before moving it
//! back (fail closed); permanent deletion requires the explicit `confirm`
//! flag the dialog collects first.

use crate::quarantine::{QuarantineItem, QuarantineStore};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn open_store(app: &AppHandle) -> Result<QuarantineStore, String> {
    let dir: PathBuf = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    QuarantineStore::open(&dir)
}

#[tauri::command]
pub async fn list_quarantine_items(app: AppHandle) -> Result<Vec<QuarantineItem>, String> {
    tauri::async_runtime::spawn_blocking(move || open_store(&app)?.list_items())
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn restore_quarantine_item(app: AppHandle, id: String) -> Result<QuarantineItem, String> {
    tauri::async_runtime::spawn_blocking(move || open_store(&app)?.restore_item(&id))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn purge_quarantine_item(
    app: AppHandle,
    id: String,
    confirm: bool,
) -> Result<QuarantineItem, String> {
    tauri::async_runtime::spawn_blocking(move || open_store(&app)?.purge_item(&id, confirm))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}
