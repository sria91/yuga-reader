mod core_cmds;
mod db;
mod durable;
mod error;
mod inbox;
mod ipc;
mod storage;

use serde::Serialize;
use tauri::Manager;

/// Mirrors `PlatformInfo` in apps/app/src/platform/types.ts.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    kind: &'static str,
    os: &'static str,
    core_version: &'static str,
}

#[tauri::command]
fn platform_info() -> PlatformInfo {
    let os = std::env::consts::OS;
    PlatformInfo {
        kind: if matches!(os, "ios" | "android") {
            "mobile"
        } else {
            "desktop"
        },
        os,
        core_version: yuga_core::VERSION,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(db::Db::open(&data_dir.join("yuga.db"))?);
            app.manage(storage::Storage::new(data_dir.join("library")));
            app.manage(inbox::Inbox::new(data_dir.join("inbox")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            platform_info,
            core_cmds::core_inspect,
            core_cmds::core_extract_cover,
            core_cmds::core_thumbnail,
            db::db_select,
            db::db_execute,
            db::db_batch,
            storage::storage_write,
            storage::storage_read,
            storage::storage_remove,
            inbox::inbox_list,
            inbox::inbox_read,
            inbox::inbox_remove,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Yuga Reader");

    app.run(|_app, _event| {
        // Finder "Open With" / Dock drops (macOS) and "Open in" / Files (iOS).
        // Android delivers shares as content:// URIs, which only the activity
        // can read: MainActivity.kt copies those into the inbox itself.
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            receive_opened_files(_app, &urls);
        }
    });
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn receive_opened_files(app: &tauri::AppHandle, urls: &[tauri::Url]) {
    use tauri::Emitter;

    // Opened can arrive before setup has run on a cold start.
    let fallback;
    let inbox = match app.try_state::<inbox::Inbox>() {
        Some(state) => state.inner(),
        None => match app.path().app_data_dir() {
            Ok(dir) => {
                fallback = inbox::Inbox::new(dir.join("inbox"));
                &fallback
            }
            Err(e) => return eprintln!("inbox: no app data dir: {e}"),
        },
    };
    let mut received = false;
    for path in urls.iter().filter_map(|u| u.to_file_path().ok()) {
        match inbox.accept(&path) {
            Ok(_) => {
                received = true;
                // iOS copies "Open in" files into Documents/Inbox for us; they are ours to delete.
                if cfg!(target_os = "ios") && path.components().any(|c| c.as_os_str() == "Inbox") {
                    let _ = std::fs::remove_file(&path);
                }
            }
            Err(e) => eprintln!("inbox: could not receive {}: {e}", path.display()),
        }
    }
    if received {
        let _ = app.emit("inbox-changed", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_info_reports_core_version() {
        let info = platform_info();
        assert_eq!(info.core_version, yuga_core::VERSION);
        assert_eq!(info.kind, "desktop");
    }
}
