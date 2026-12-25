use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::{
    AudioClipRequest,
    AudioClipResponse,
    CancelCompressionRequest,
    CompressVideoRequest,
    CompressVideoResponse,
    DeleteOriginalRequest,
    DeleteOriginalResponse,
    DiscardVideoRequest,
    ExtractFramesRequest,
    ExtractFramesResponse,
    InstallVerifiedApkRequest,
    InstallVerifiedApkResponse,
    KeepAwakeRequest,
    OpenOrbitResponse,
    OpenVideoRequest,
    ProbeVideoRequest,
    PublishVideoRequest,
    PublishVideoResponse,
    SendVideosRequest,
    SendVideosResponse,
    SharedResponse,
    SupportedEncodersResponse,
    VideoMetadata, Result,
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

/// Calls into the Kotlin plugin. None of these hold up a thread while they wait.
pub struct AndroidEncoder<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> AndroidEncoder<R> {
    pub async fn get_supported_encoders(&self) -> Result<SupportedEncodersResponse> {
        Ok(self.0.run_mobile_plugin_async("getSupportedEncoders", ()).await?)
    }

    pub async fn probe_video(&self, payload: ProbeVideoRequest) -> Result<VideoMetadata> {
        Ok(self.0.run_mobile_plugin_async("probeVideo", payload).await?)
    }

    pub async fn audio_clip(&self, payload: AudioClipRequest) -> Result<AudioClipResponse> {
        Ok(self.0.run_mobile_plugin_async("audioClip", payload).await?)
    }

    pub async fn extract_frames(&self, payload: ExtractFramesRequest) -> Result<ExtractFramesResponse> {
        Ok(self.0.run_mobile_plugin_async("extractFrames", payload).await?)
    }

    pub async fn compress_video(&self, payload: CompressVideoRequest) -> Result<CompressVideoResponse> {
        Ok(self.0.run_mobile_plugin_async("compressVideo", payload).await?)
    }

    pub async fn cancel_compression(&self, payload: CancelCompressionRequest) -> Result<()> {
        self.0.run_mobile_plugin_async::<serde_json::Value>("cancelCompression", payload).await?;
        Ok(())
    }

    pub async fn publish_video(&self, payload: PublishVideoRequest) -> Result<PublishVideoResponse> {
        Ok(self.0.run_mobile_plugin_async("publishVideo", payload).await?)
    }

    pub async fn discard_video(&self, payload: DiscardVideoRequest) -> Result<()> {
        self.0.run_mobile_plugin_async::<serde_json::Value>("discardVideo", payload).await?;
        Ok(())
    }

    pub async fn delete_original(&self, payload: DeleteOriginalRequest) -> Result<DeleteOriginalResponse> {
        Ok(self.0.run_mobile_plugin_async("deleteOriginal", payload).await?)
    }

    pub async fn open_video(&self, payload: OpenVideoRequest) -> Result<()> {
        self.0.run_mobile_plugin_async::<serde_json::Value>("openVideo", payload).await?;
        Ok(())
    }

    pub async fn keep_awake(&self, payload: KeepAwakeRequest) -> Result<()> {
        self.0.run_mobile_plugin_async::<serde_json::Value>("keepAwake", payload).await?;
        Ok(())
    }

    pub async fn send_videos(&self, payload: SendVideosRequest) -> Result<SendVideosResponse> {
        Ok(self.0.run_mobile_plugin_async("sendVideos", payload).await?)
    }

    pub async fn open_orbit(&self) -> Result<OpenOrbitResponse> {
        Ok(self.0.run_mobile_plugin_async("openOrbit", ()).await?)
    }

    pub async fn take_shared(&self) -> Result<SharedResponse> {
        Ok(self.0.run_mobile_plugin_async("takeShared", ()).await?)
    }

    pub async fn install_verified_apk(&self, payload: InstallVerifiedApkRequest) -> Result<InstallVerifiedApkResponse> {
        Ok(self.0.run_mobile_plugin_async("installVerifiedApk", payload).await?)
    }
}
