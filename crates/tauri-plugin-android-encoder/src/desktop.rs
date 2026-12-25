use std::marker::PhantomData;

use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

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
    VideoMetadata, Error, Result,
};

pub fn init<R: Runtime, C: DeserializeOwned>(_app: &AppHandle<R>, _api: PluginApi<R, C>) -> AndroidEncoder<R> {
    AndroidEncoder(PhantomData)
}

/// Stands in on computers, which use FFmpeg instead.
pub struct AndroidEncoder<R: Runtime>(PhantomData<fn() -> R>);

impl<R: Runtime> AndroidEncoder<R> {
    pub async fn get_supported_encoders(&self) -> Result<SupportedEncodersResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn probe_video(&self, _payload: ProbeVideoRequest) -> Result<VideoMetadata> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn audio_clip(&self, _payload: AudioClipRequest) -> Result<AudioClipResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn extract_frames(&self, _payload: ExtractFramesRequest) -> Result<ExtractFramesResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn compress_video(&self, _payload: CompressVideoRequest) -> Result<CompressVideoResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn cancel_compression(&self, _payload: CancelCompressionRequest) -> Result<()> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn publish_video(&self, _payload: PublishVideoRequest) -> Result<PublishVideoResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn discard_video(&self, _payload: DiscardVideoRequest) -> Result<()> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn delete_original(&self, _payload: DeleteOriginalRequest) -> Result<DeleteOriginalResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn open_video(&self, _payload: OpenVideoRequest) -> Result<()> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn keep_awake(&self, _payload: KeepAwakeRequest) -> Result<()> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn send_videos(&self, _payload: SendVideosRequest) -> Result<SendVideosResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn open_orbit(&self) -> Result<OpenOrbitResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn take_shared(&self) -> Result<SharedResponse> {
        Err(Error::UnsupportedPlatform)
    }

    pub async fn install_verified_apk(&self, _payload: InstallVerifiedApkRequest) -> Result<InstallVerifiedApkResponse> {
        Err(Error::UnsupportedPlatform)
    }
}
