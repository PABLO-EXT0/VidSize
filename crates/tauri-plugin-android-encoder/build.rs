const COMMANDS: &[&str] = &[
    "probe_video",
    "compress_video",
    "cancel_compression",
    "get_supported_encoders",
    "install_verified_apk",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
