mod book_protocol;
mod core_cmds;
mod cover_cache;
mod db;
mod device;
mod durable;
mod error;
mod ipc;
mod scan;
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
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_library_folder::init())
        .plugin(tauri_plugin_text_services::init())
        .plugin(tauri_plugin_export::init())
        .register_asynchronous_uri_scheme_protocol(book_protocol::SCHEME, book_protocol::handle);
    // The library folder picker and the export Save dialog on desktop (only their
    // Rust API: no webview permissions).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(device::Device::new(data_dir.join("device.json")));
            // Empty until the app opens it (db_open); see db.rs.
            app.manage(db::Db::memory()?);
            app.manage(db::Legacy {
                db: data_dir.join("yuga.db"),
                library: data_dir.join("library"),
            });
            app.manage(storage::Storage::new(data_dir.join("library")));
            // Copies of covers only: the system may empty it (cover_cache.rs).
            app.manage(cover_cache::CoverCache::new(app.path().app_cache_dir()?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            platform_info,
            core_cmds::core_inspect,
            core_cmds::core_extract_cover,
            core_cmds::core_thumbnail,
            scan::library_inspect,
            scan::library_cancel_scan_reads,
            db::db_select,
            db::db_execute,
            db::db_batch,
            db::db_open,
            db::db_drop_legacy,
            storage::storage_read,
            cover_cache::cover_cache_read,
            cover_cache::cover_cache_write,
            cover_cache::cover_cache_remove,
            device::device_get,
            device::device_set,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yuga Reader");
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
