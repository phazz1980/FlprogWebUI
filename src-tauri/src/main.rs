#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use tauri::Manager;

struct PreviewServerState {
    port: Mutex<Option<u16>>,
    content: Arc<Mutex<(u64, String)>>,
}

fn spawn_preview_server(content: Arc<Mutex<(u64, String)>>) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let content = Arc::clone(&content);
            std::thread::spawn(move || {
                let mut stream = stream;
                let mut buf = [0u8; 1024];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");

                let (status, ctype, body) = if path.starts_with("/__preview_ver") {
                    let ver = content.lock().map(|g| g.0).unwrap_or(0);
                    ("200 OK", "text/plain; charset=utf-8", ver.to_string())
                } else {
                    let html = content.lock().map(|g| g.1.clone()).unwrap_or_default();
                    ("200 OK", "text/html; charset=utf-8", html)
                };

                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                    body.as_bytes().len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.write_all(body.as_bytes());
            });
        }
    });

    Ok(port)
}

#[tauri::command]
fn open_preview_in_browser(
    html: String,
    state: tauri::State<'_, PreviewServerState>,
) -> Result<(), String> {
    if let Ok(mut guard) = state.content.lock() {
        guard.0 = guard.0.saturating_add(1);
        guard.1 = html;
    }

    let port = {
        let mut port_guard = state.port.lock().map_err(|e| e.to_string())?;
        if let Some(p) = *port_guard {
            p
        } else {
            let p = spawn_preview_server(Arc::clone(&state.content))?;
            *port_guard = Some(p);
            p
        }
    };

    let url = format!("http://127.0.0.1:{port}/");

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        std::process::Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&url)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&url).spawn();
    }

    Ok(())
}

#[tauri::command]
fn update_preview_html(
    html: String,
    state: tauri::State<'_, PreviewServerState>,
) -> Result<(), String> {
    if let Ok(mut guard) = state.content.lock() {
        guard.0 = guard.0.saturating_add(1);
        guard.1 = html;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn to_wide_null(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(target_os = "windows")]
fn pick_save_path_windows(default_name: &str) -> Result<Option<std::path::PathBuf>, String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    #[repr(C)]
    struct OpenFileNameW {
        l_struct_size: u32,
        hwnd_owner: usize,
        h_instance: usize,
        lpstr_filter: *const u16,
        lpstr_custom_filter: *mut u16,
        n_max_custom_filter: u32,
        n_filter_index: u32,
        lpstr_file: *mut u16,
        n_max_file: u32,
        lpstr_file_title: *mut u16,
        n_max_file_title: u32,
        lpstr_initial_dir: *const u16,
        lpstr_title: *const u16,
        flags: u32,
        n_file_offset: u16,
        n_file_extension: u16,
        lpstr_def_ext: *const u16,
        l_cust_data: usize,
        lpfn_hook: usize,
        lp_template_name: *const u16,
        pv_reserved: *mut core::ffi::c_void,
        dw_reserved: u32,
        flags_ex: u32,
    }

    #[link(name = "comdlg32")]
    extern "system" {
        fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
    }

    const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;

    let mut file_buf = vec![0u16; 1024];
    for (i, ch) in std::ffi::OsStr::new(default_name)
        .encode_wide()
        .take(file_buf.len() - 1)
        .enumerate()
    {
        file_buf[i] = ch;
    }

    let ext = std::path::Path::new(default_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    let filter_str = match ext.to_ascii_lowercase().as_str() {
        "ino" => "Arduino Sketch (*.ino)\0*.ino\0All Files (*.*)\0*.*\0\0",
        "ubi" => "FLProg User Block (*.ubi)\0*.ubi\0All Files (*.*)\0*.*\0\0",
        _ => "All Files (*.*)\0*.*\0\0",
    };
    let filter: Vec<u16> = filter_str.encode_utf16().collect();
    let def_ext = to_wide_null(ext);

    let mut ofn = OpenFileNameW {
        l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
        hwnd_owner: 0,
        h_instance: 0,
        lpstr_filter: filter.as_ptr(),
        lpstr_custom_filter: std::ptr::null_mut(),
        n_max_custom_filter: 0,
        n_filter_index: 1,
        lpstr_file: file_buf.as_mut_ptr(),
        n_max_file: file_buf.len() as u32,
        lpstr_file_title: std::ptr::null_mut(),
        n_max_file_title: 0,
        lpstr_initial_dir: std::ptr::null(),
        lpstr_title: std::ptr::null(),
        flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
        n_file_offset: 0,
        n_file_extension: 0,
        lpstr_def_ext: if ext.is_empty() {
            std::ptr::null()
        } else {
            def_ext.as_ptr()
        },
        l_cust_data: 0,
        lpfn_hook: 0,
        lp_template_name: std::ptr::null(),
        pv_reserved: std::ptr::null_mut(),
        dw_reserved: 0,
        flags_ex: 0,
    };

    let ok = unsafe { GetSaveFileNameW(&mut ofn) };
    if ok == 0 {
        return Ok(None);
    }

    let len = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
    let path = OsString::from_wide(&file_buf[..len]);
    Ok(Some(std::path::PathBuf::from(path)))
}

#[tauri::command]
async fn save_file(filename: String, bytes: Vec<u8>) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        let chosen = tauri::async_runtime::spawn_blocking(move || pick_save_path_windows(&filename))
            .await
            .map_err(|e| e.to_string())??;
        if let Some(path) = chosen {
            std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
            return Ok(true);
        }
        return Ok(false);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let base_dir = std::env::var_os("HOME")
            .map(|h| std::path::PathBuf::from(h).join("Downloads"))
            .unwrap_or_else(std::env::temp_dir);
        let _ = std::fs::create_dir_all(&base_dir);
        let path = base_dir.join(&filename);
        std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
        Ok(true)
    }
}

fn main() {
    let smoke_test = std::env::args().any(|arg| arg == "--smoke-test");

    tauri::Builder::default()
        .manage(PreviewServerState {
            port: Mutex::new(None),
            content: Arc::new(Mutex::new((0, String::new()))),
        })
        .invoke_handler(tauri::generate_handler![
            open_preview_in_browser,
            update_preview_html,
            save_file
        ])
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
