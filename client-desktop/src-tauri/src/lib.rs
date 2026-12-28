use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, PhysicalPosition, PhysicalSize, WindowEvent};

#[derive(Debug, Serialize, Deserialize)]
struct WindowState {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
}

struct InstanceGuard(#[allow(dead_code)] File);

fn app_data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("university-exam-platform");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn log_event(message: &str) {
    let log_path = app_data_dir().join("client.log");
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = writeln!(f, "{}", message);
    }
}

fn load_window_state() -> Option<WindowState> {
    let raw = fs::read_to_string(app_data_dir().join("window-state.json")).ok()?;
    let st: WindowState = serde_json::from_str(&raw).ok()?;
    if st.width >= 800 && st.height >= 500 && st.width <= 7680 && st.height <= 4320 {
        Some(st)
    } else {
        None
    }
}

fn save_window_state(st: &WindowState) {
    if st.width < 800 || st.height < 500 {
        return;
    }
    if let Ok(json) = serde_json::to_string(st) {
        let _ = fs::write(app_data_dir().join("window-state.json"), json);
    }
}

#[tauri::command]
fn get_windows_user() -> String {
    whoami::username().unwrap_or_else(|_| "Unknown".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Enforce single-instance lock so candidates cannot open multiple exam windows.
    let lock_path = app_data_dir().join("instance.lock");
    let lock_file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&lock_path)
        .ok();
    let guard = match lock_file {
        Some(f) => match f.try_lock() {
            Ok(()) => Some(InstanceGuard(f)),
            Err(_) => {
                log_event("Blocked duplicate client instance launch");
                return;
            }
        },
        None => None,
    };

    let state_cache = Mutex::new(load_window_state().unwrap_or(WindowState {
        width: 1280,
        height: 800,
        x: 80,
        y: 60,
    }));

    tauri::Builder::default()
        .manage(guard)
        .manage(state_cache)
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            log_event("Client started");
            if let Some(window) = app.get_webview_window("main") {
                // Only restore manual size/position when not fullscreen or maximized,
                // otherwise Windows tears fullscreen windows into misaligned borderless boxes.
                let is_fs = window.is_fullscreen().unwrap_or(false);
                let is_max = window.is_maximized().unwrap_or(false);
                if !is_fs && !is_max {
                    if let Some(st) = load_window_state() {
                        if st.x >= 0 && st.y >= 0 {
                            let _ = window.set_size(PhysicalSize::new(st.width, st.height));
                            let _ = window.set_position(PhysicalPosition::new(st.x, st.y));
                        }
                    } else {
                        let _ = window.center();
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let state = window.state::<Mutex<WindowState>>();
            match event {
                WindowEvent::Resized(size) => {
                    let is_fs = window.is_fullscreen().unwrap_or(false);
                    let is_max = window.is_maximized().unwrap_or(false);
                    if !is_fs && !is_max && size.width >= 800 && size.height >= 500 {
                        if let Ok(mut st) = state.lock() {
                            st.width = size.width;
                            st.height = size.height;
                        }
                    }
                }
                WindowEvent::Moved(pos) => {
                    let is_fs = window.is_fullscreen().unwrap_or(false);
                    let is_max = window.is_maximized().unwrap_or(false);
                    if !is_fs && !is_max && pos.x >= 0 && pos.y >= 0 {
                        if let Ok(mut st) = state.lock() {
                            st.x = pos.x;
                            st.y = pos.y;
                        }
                    }
                }
                WindowEvent::CloseRequested { .. } => {
                    if let Ok(st) = state.lock() {
                        save_window_state(&st);
                    }
                    log_event("Client shutting down cleanly");
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![get_windows_user])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
