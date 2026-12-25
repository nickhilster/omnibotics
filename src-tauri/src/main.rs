#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

fn main() {
    if claude_code_history_viewer_lib::activity_codex::run_hook_if_requested() {
        return;
    }
    claude_code_history_viewer_lib::run();
}
