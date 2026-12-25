const COMMANDS: &[&str] = &["look_up", "translate", "speak", "stop_speaking"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
