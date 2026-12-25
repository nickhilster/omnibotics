//! Explicit desktop smoke test for the notification backend.
//! Run with `cargo run --example notification_smoke` on a desktop.
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                let _ = window.hide();
            }
            let handle = app.handle().clone();
            claude_code_history_viewer_lib::activity::notify_session_completed(handle.clone())
                .map_err(std::io::Error::other)?;
            claude_code_history_viewer_lib::activity::notify_session_attention(handle.clone())
                .map_err(std::io::Error::other)?;
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                handle.exit(0);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("notification smoke test");
}
