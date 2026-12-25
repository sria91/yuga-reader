const COMMANDS: &[&str] = &[
    "folder",
    "pick",
    "access",
    "list",
    "read",
    "watch",
    "calibre_libraries",
    "calibre_books",
    "sync_list",
    "sync_read",
    "sync_write",
    "sync_remove",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
