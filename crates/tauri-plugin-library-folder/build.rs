const COMMANDS: &[&str] = &["folder", "pick", "access", "list", "read", "watch"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
