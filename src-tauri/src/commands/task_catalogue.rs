//! Tauri command surface for the task & receipt catalogue (OM-27).
//!
//! Minimal command set for later tickets (OM-28/29/31) — no UI in this
//! phase, and nothing here executes a task: prepare/approve/record only
//! manipulate the fork's own catalogue. The catalogue DB lives in the
//! app's own data directory (`task-catalogue.sqlite`), never a provider
//! store. The mediation layer (OM-26) is intentionally NOT exposed as
//! commands yet — OM-30 builds its UX.

use crate::task_catalogue::{catalogue_path, Catalogue, Receipt, TaskRecord};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn open_catalogue(app: &AppHandle) -> Result<Catalogue, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    Catalogue::open(&catalogue_path(&dir))
}

#[tauri::command]
pub async fn prepare_task(
    app: AppHandle,
    kind: String,
    target_paths: Vec<String>,
) -> Result<TaskRecord, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cat = open_catalogue(&app)?;
        let paths: Vec<PathBuf> = target_paths.iter().map(PathBuf::from).collect();
        cat.prepare(&kind, &paths)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn approve_task(app: AppHandle, task_id: String) -> Result<TaskRecord, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cat = open_catalogue(&app)?;
        cat.approve(&task_id)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn record_task_outcome(
    app: AppHandle,
    task_id: String,
    outcome: String,
) -> Result<Receipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cat = open_catalogue(&app)?;
        cat.record_outcome(&task_id, &outcome)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn list_tasks(app: AppHandle) -> Result<Vec<TaskRecord>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cat = open_catalogue(&app)?;
        cat.list_tasks()
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn delete_task(app: AppHandle, task_id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cat = open_catalogue(&app)?;
        cat.delete_task(&task_id)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}
