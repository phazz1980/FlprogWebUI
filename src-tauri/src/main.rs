#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

#[tauri::command]
fn open_preview_in_browser(html: String) -> Result<(), String> {
    let preview_path = std::env::temp_dir().join("FlprogWebUI_preview.html");
    std::fs::write(&preview_path, html.as_bytes()).map_err(|e| e.to_string())?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&preview_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&preview_path).spawn();
    }

    Ok(())
}

fn main() {
    let smoke_test = std::env::args().any(|arg| arg == "--smoke-test");

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![open_preview_in_browser])
        .setup(move |app| {
            if smoke_test {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            Ok(())
        })
        .on_page_load(move |window, payload| {
            if smoke_test && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let handle = window.app_handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    handle.exit(0);
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running FlprogWebUI");
}
