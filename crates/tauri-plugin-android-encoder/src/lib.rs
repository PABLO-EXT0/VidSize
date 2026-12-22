//! The phone side of VidSize: Media3, `MediaStore` and the package installer.
//!
//! Only Rust calls this plugin, so it offers the interface no commands of its
//! own. On computers every call answers "only on Android".

use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

pub mod models;

#[cfg(desktop)]
pub use desktop::AndroidEncoder;
#[cfg(mobile)]
pub use mobile::AndroidEncoder;

/// Reaches the plugin from an `AppHandle` or a window.
pub trait AndroidEncoderExt<R: Runtime> {
    fn android_encoder(&self) -> &AndroidEncoder<R>;
}

impl<R: Runtime, T: Manager<R>> AndroidEncoderExt<R> for T {
    fn android_encoder(&self) -> &AndroidEncoder<R> {
        self.state::<AndroidEncoder<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("android-encoder")
        .setup(|app, api| {
            #[cfg(mobile)]
            app.manage(mobile::init(app, api)?);
            #[cfg(desktop)]
            app.manage(desktop::init(app, api));
            Ok(())
        })
        .build()
}
