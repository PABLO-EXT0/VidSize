//! Tauri v2 Android native hardware video encoder plugin (stub for scaffold).

use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("android-encoder").build()
}
