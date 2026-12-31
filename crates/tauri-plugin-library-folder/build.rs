const COMMANDS: &[&str] = &[
    "folder",
    "pick",
    "access",
    "list",
    "read",
    "delete_book",
    "watch",
    "calibre_libraries",
    "calibre_books",
    "sync_list",
    "sync_read",
    "sync_write",
    "sync_read_bytes",
    "sync_write_bytes",
    "sync_list_covers",
    "sync_remove_device",
    "sync_remove",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
