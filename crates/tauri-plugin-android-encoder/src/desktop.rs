use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::models::{
    CancelCompressionRequest, CancelCompressionResponse, CompressVideoRequest,
    CompressVideoResponse, Error, InstallVerifiedApkRequest, InstallVerifiedApkResponse,
    ProbeVideoRequest, Result, SupportedEncodersResponse, VideoMetadata,
};

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> Result<AndroidEncoder<R>> {
    Ok(AndroidEncoder(app.clone()))
}

/// Desktop stub implementation of the Android hardware encoder plugin.
///
/// Non-Android platforms use FFmpeg via `src-tauri` instead of Media3.
pub struct AndroidEncoder<R: Runtime>(#[allow(dead_code)] AppHandle<R>);

impl<R: Runtime> AndroidEncoder<R> {
    pub fn probe_video(&self, _payload: ProbeVideoRequest) -> Result<VideoMetadata> {
        Err(Error::UnsupportedPlatform(
            "probe_video is only supported on Android; use ffprobe on desktop".into(),
        ))
    }

    pub fn compress_video(&self, _payload: CompressVideoRequest) -> Result<CompressVideoResponse> {
        Err(Error::UnsupportedPlatform(
            "compress_video is only supported on Android; use FFmpeg on desktop".into(),
        ))
    }

    pub fn cancel_compression(
        &self,
        payload: CancelCompressionRequest,
    ) -> Result<CancelCompressionResponse> {
        Ok(CancelCompressionResponse {
            job_id: payload.job_id,
            cancelled: false,
        })
    }

    pub fn get_supported_encoders(&self) -> Result<SupportedEncodersResponse> {
        Ok(SupportedEncodersResponse::default())
    }

    pub fn install_verified_apk(
        &self,
        _payload: InstallVerifiedApkRequest,
    ) -> Result<InstallVerifiedApkResponse> {
        Err(Error::UnsupportedPlatform(
            "install_verified_apk is only supported on Android".into(),
        ))
    }
}
