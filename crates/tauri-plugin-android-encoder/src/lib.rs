//! Tauri v2 Android native hardware video encoder plugin.
//!
//! On Android this delegates to the Kotlin `AndroidEncoderPlugin` backed by
//! AndroidX Media3 Transformer, `MediaMetadataRetriever`, `MediaCodecList`,
//! `MediaStore`, and `FileProvider`. On desktop platforms it provides clean
//! unsupported / no-op stubs so callers can compile unconditionally.

use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::{
    AudioMode, CancelCompressionRequest, CancelCompressionResponse, CompressVideoRequest,
    CompressVideoResponse, CompressionProgressEvent, Error, InstallVerifiedApkRequest,
    InstallVerifiedApkResponse, ProbeVideoRequest, Result, SupportedEncoder,
    SupportedEncodersResponse, VideoMetadata,
};

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

pub mod models;

#[cfg(desktop)]
use desktop::AndroidEncoder;
#[cfg(mobile)]
use mobile::AndroidEncoder;

/// Extension trait to access the Android encoder plugin APIs from `AppHandle` or `Window`.
pub trait AndroidEncoderExt<R: Runtime> {
    fn android_encoder(&self) -> &AndroidEncoder<R>;
}

impl<R: Runtime, T: Manager<R>> AndroidEncoderExt<R> for T {
    fn android_encoder(&self) -> &AndroidEncoder<R> {
        self.state::<AndroidEncoder<R>>().inner()
    }
}

mod commands {
    use tauri::{AppHandle, Runtime};

    use crate::{
        models::{
            CancelCompressionRequest, CancelCompressionResponse, CompressVideoRequest,
            CompressVideoResponse, InstallVerifiedApkRequest, InstallVerifiedApkResponse,
            ProbeVideoRequest, Result, SupportedEncodersResponse, VideoMetadata,
        },
        AndroidEncoderExt,
    };

    #[tauri::command]
    pub fn probe_video<R: Runtime>(
        app: AppHandle<R>,
        payload: ProbeVideoRequest,
    ) -> Result<VideoMetadata> {
        app.android_encoder().probe_video(payload)
    }

    #[tauri::command]
    pub fn compress_video<R: Runtime>(
        app: AppHandle<R>,
        payload: CompressVideoRequest,
    ) -> Result<CompressVideoResponse> {
        app.android_encoder().compress_video(payload)
    }

    #[tauri::command]
    pub fn cancel_compression<R: Runtime>(
        app: AppHandle<R>,
        payload: CancelCompressionRequest,
    ) -> Result<CancelCompressionResponse> {
        app.android_encoder().cancel_compression(payload)
    }

    #[tauri::command]
    pub fn get_supported_encoders<R: Runtime>(
        app: AppHandle<R>,
    ) -> Result<SupportedEncodersResponse> {
        app.android_encoder().get_supported_encoders()
    }

    #[tauri::command]
    pub fn install_verified_apk<R: Runtime>(
        app: AppHandle<R>,
        payload: InstallVerifiedApkRequest,
    ) -> Result<InstallVerifiedApkResponse> {
        app.android_encoder().install_verified_apk(payload)
    }
}

/// Initializes the `android-encoder` Tauri plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("android-encoder")
        .invoke_handler(tauri::generate_handler![
            commands::probe_video,
            commands::compress_video,
            commands::cancel_compression,
            commands::get_supported_encoders,
            commands::install_verified_apk,
        ])
        .setup(|app, api| {
            #[cfg(mobile)]
            let encoder = mobile::init(app, api)?;
            #[cfg(desktop)]
            let encoder = desktop::init(app, api)?;
            app.manage(encoder);
            Ok(())
        })
        .build()
}
