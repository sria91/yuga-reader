const COMMANDS: &[&str] = &[
    "folder",
    "pick",
    "access",
    "list",
    "read",
    "watch",
    "calibre_libraries",
    "calibre_books",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
