use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::{
    CancelCompressionRequest, CancelCompressionResponse, CompressVideoRequest,
    CompressVideoResponse, InstallVerifiedApkRequest, InstallVerifiedApkResponse,
    ProbeVideoRequest, Result, SupportedEncodersResponse, VideoMetadata,
};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.vidsize.encoder";

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<AndroidEncoder<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "AndroidEncoderPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(|| unreachable!("iOS plugin is not implemented"))?;
    Ok(AndroidEncoder(handle))
}

/// Mobile implementation delegating to the native Android Media3 plugin.
pub struct AndroidEncoder<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> AndroidEncoder<R> {
    pub fn probe_video(&self, payload: ProbeVideoRequest) -> Result<VideoMetadata> {
        self.0
            .run_mobile_plugin("probeVideo", payload)
            .map_err(Into::into)
    }

    pub fn compress_video(&self, payload: CompressVideoRequest) -> Result<CompressVideoResponse> {
        self.0
            .run_mobile_plugin("compressVideo", payload)
            .map_err(Into::into)
    }

    pub fn cancel_compression(
        &self,
        payload: CancelCompressionRequest,
    ) -> Result<CancelCompressionResponse> {
        self.0
            .run_mobile_plugin("cancelCompression", payload)
            .map_err(Into::into)
    }

    pub fn get_supported_encoders(&self) -> Result<SupportedEncodersResponse> {
        self.0
            .run_mobile_plugin("getSupportedEncoders", ())
            .map_err(Into::into)
    }

    pub fn install_verified_apk(
        &self,
        payload: InstallVerifiedApkRequest,
    ) -> Result<InstallVerifiedApkResponse> {
        self.0
            .run_mobile_plugin("installVerifiedApk", payload)
            .map_err(Into::into)
    }
}
