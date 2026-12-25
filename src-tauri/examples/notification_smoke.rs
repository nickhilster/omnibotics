//! Explicit desktop smoke test for the notification backend.
//! Run with `cargo run --example notification_smoke` on a desktop.
use tauri_plugin_notification::NotificationExt;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
                let _ = window.hide();
            }
            app.notification()
                .builder()
                .title("Omnibotics notification test")
                .body("Local notification smoke test.")
                .show()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                handle.exit(0);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("notification smoke test");
}
