use serde::Serialize;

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
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![platform_info])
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
