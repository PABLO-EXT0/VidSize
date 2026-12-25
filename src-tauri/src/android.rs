//! The Android engine: the phone's own encoder, reached through the plugin.

use std::path::PathBuf;

use serde::Deserialize;
use tauri::{ipc::Channel, AppHandle, Manager, Wry};
use tauri_plugin_android_encoder::{
    AndroidEncoder, AndroidEncoderExt, CancelCompressionRequest, CompressVideoRequest,
    CompressVideoResponse, DeleteOriginalRequest, DiscardVideoRequest, ExtractFramesRequest,
    KeepAwakeRequest, ProbeVideoRequest, PublishVideoRequest, VideoMetadata,
};
use tokio::sync::{mpsc, OnceCell};
use vidsize_core::{
    output_file_name,
    plan::{can_copy_audio, plan, MB},
    AudioMode, Codec, EncoderCaps, JobOptions, MediaInfo, Plan, Profile,
};

use crate::engine::{segment, Control, Engine, Finished, OnProgress, Stop, Task, CANCELLED};
use crate::models::{EnqueueRequest, HardwareCaps, PreviewClips};

const TOO_SMALL: &str =
    "This clip cannot be made that small. Try a bigger size, a shorter clip or no sound.";

pub struct AndroidEngine {
    app: AppHandle,
    caps: OnceCell<HardwareCaps>,
}

/// Keeps the screen on while videos are being pressed.
pub fn keep_awake(app: &AppHandle, on: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = app
            .android_encoder()
            .keep_awake(KeepAwakeRequest { on })
            .await
        {
            tracing::warn!("keep awake: {e}");
        }
    });
}

/// An unfinished file in the cache, removed when it goes out of scope.
struct Scratch(PathBuf);

impl Scratch {
    fn path(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[derive(Deserialize)]
struct Progress {
    progress: f64,
}

impl AndroidEngine {
    pub fn new(app: AppHandle) -> Self {
        // Anything still here was left by a run that was stopped half way.
        if let Ok(cache) = app.path().app_cache_dir() {
            let _ = std::fs::remove_dir_all(cache.join("encode"));
        }
        Self {
            app,
            caps: OnceCell::new(),
        }
    }

    fn plugin(&self) -> &AndroidEncoder<Wry> {
        self.app.android_encoder()
    }

    fn scratch(&self) -> Result<Scratch, String> {
        let dir = self
            .app
            .path()
            .app_cache_dir()
            .map_err(|e| e.to_string())?
            .join("encode");
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("VidSize could not make a working folder: {e}"))?;
        Ok(Scratch(dir.join(format!("{}.mp4", uuid::Uuid::new_v4()))))
    }

    async fn detect(&self) -> Result<HardwareCaps, String> {
        let found = self
            .plugin()
            .get_supported_encoders()
            .await
            .map_err(|e| e.to_string())?;
        let has = |mime: &str, hardware_only: bool| {
            found
                .encoders
                .iter()
                .any(|e| e.mime_type == mime && (e.is_hardware || !hardware_only))
        };
        // Most phones have no AV1 video chip, so Android's own processor encoder
        // (the "libaom" entry) stands in. It is slow, and the plan says so.
        let av1_on_chip = has("video/av01", true);
        let encoders = [
            ("hevc_mediacodec", has("video/hevc", false)),
            ("h264_mediacodec", has("video/avc", false)),
            ("av1_mediacodec", av1_on_chip),
            ("libaom-av1", !av1_on_chip && has("video/av01", false)),
        ]
        .into_iter()
        .filter_map(|(name, works)| works.then(|| name.to_string()))
        .collect();
        Ok(HardwareCaps {
            ffmpeg_path: None,
            ffprobe_path: None,
            platform: "android".into(),
            can_pause: false,
            encoding: EncoderCaps {
                encoders,
                vaapi_device: None,
                can_tonemap: found.can_tonemap,
            },
        })
    }

    async fn metadata(&self, path: &str) -> Result<VideoMetadata, String> {
        self.plugin()
            .probe_video(ProbeVideoRequest { path: path.into() })
            .await
            .map_err(|e| e.to_string())
    }

    async fn probe_file(&self, path: &str) -> Result<MediaInfo, String> {
        let m = self.metadata(path).await?;
        Ok(MediaInfo {
            path: path.to_string(),
            file_name: m.file_name,
            duration_sec: m.duration_sec,
            size_bytes: m.size_bytes,
            width: m.width,
            height: m.height,
            fps: m.fps,
            bitrate_bps: m.bitrate_bps,
            video_codec: m.video_codec,
            pix_fmt: if m.is_10bit { "yuv420p10le" } else { "yuv420p" }.into(),
            is_10bit: m.is_10bit,
            is_hdr: m.is_hdr,
            is_interlaced: false,
            video_stream: m.video_stream,
            has_audio: m.has_audio,
            audio_codec: m.audio_codec,
            audio_bitrate_bps: m.audio_bitrate_bps,
            audio_channels: m.audio_channels,
            audio_tracks: m.audio_tracks,
            subtitle_tracks: m.subtitle_tracks,
        })
    }

    async fn pictures(&self, request: ExtractFramesRequest) -> Result<Vec<String>, String> {
        Ok(self
            .plugin()
            .extract_frames(request)
            .await
            .map_err(|e| e.to_string())?
            .frames)
    }

    /// One encode into `request.output_path`, reporting progress and stopping on cancel.
    async fn compress(
        &self,
        mut request: CompressVideoRequest,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<CompressVideoResponse, Stop> {
        if control.is_cancelled() {
            return Err(Stop::Cancelled);
        }
        let (send, mut updates) = mpsc::unbounded_channel();
        request.on_progress = Some(Channel::new(move |body| {
            if let Ok(update) = body.deserialize::<Progress>() {
                let _ = send.send(update.progress);
            }
            Ok(())
        }));
        let job_id = request.job_id.clone();
        let work = self.plugin().compress_video(request);
        tokio::pin!(work);
        loop {
            tokio::select! {
                // The encode is asked for first, so a cancel can never arrive before it.
                biased;
                done = &mut work => {
                    if control.is_cancelled() {
                        return Err(Stop::Cancelled);
                    }
                    return done.map_err(|e| Stop::Failed(e.to_string()));
                }
                _ = control.cancelled() => {
                    let cancel = CancelCompressionRequest { job_id };
                    if let Err(e) = self.plugin().cancel_compression(cancel).await {
                        tracing::warn!("cancel: {e}");
                    } else {
                        let _ = work.await;
                    }
                    return Err(Stop::Cancelled);
                }
                Some(done) = updates.recv() => on_progress(done.clamp(0.0, 1.0), None),
            }
        }
    }

    async fn encode_job(
        &self,
        job: &EnqueueRequest,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<Finished, Stop> {
        let (media, options) = (&job.media, &job.options);
        let caps = self.caps().await.encoding;
        let the_plan = plan(media, options, &caps);
        if caps.pick(options.codec).is_none() {
            return Err(fail(
                "This phone cannot make that kind of video. Try another codec.",
            ));
        }
        if let Err(e) = self.metadata(&media.path).await {
            // A lost permission says so; anything else means the file has gone.
            return Err(fail(if e.contains("not allowed") {
                &e
            } else {
                "The original is no longer there. It may have been moved or renamed."
            }));
        }
        let output = self.scratch().map_err(Stop::Failed)?;

        control.start_clock();
        // The number that was asked for. The planned size is bigger when it cannot be reached.
        let limit = options
            .custom_target_mb
            .filter(|mb| options.profile == Profile::Custom && *mb > 0.0)
            .map(|mb| (mb * MB) as u64);
        let mut bps = the_plan.video_bps;
        let mut attempt = 0;
        let encoded = loop {
            let request = request(media, options, &the_plan, &caps, bps, output.path());
            let encoded = self.compress(request, control, on_progress).await?;
            let size = encoded.size_bytes;
            let Some(limit) = limit.filter(|limit| size > *limit) else {
                break encoded;
            };
            let sound = the_plan.audio_bps as f64 * the_plan.duration_sec / 8.0;
            let ratio = (limit as f64 - sound).max(1.0) / (size as f64 - sound).max(1.0);
            let lower = (bps as f64 * ratio * 0.97) as u64;
            if attempt == 2 || lower < 50_000 {
                return Err(fail(TOO_SMALL));
            }
            tracing::info!("{size} bytes is over the {limit} limit, trying again at {lower} bps");
            bps = lower;
            attempt += 1;
        };

        let made = self.metadata(&output.path()).await.map_err(|_| {
            fail("The new file did not open, so it was thrown away. The original is untouched.")
        })?;
        // A second of slack, but never more than a fifth of a very short clip.
        let slack = (the_plan.duration_sec * 0.02)
            .max(1.0)
            .min(the_plan.duration_sec * 0.2);
        if made.duration_sec < the_plan.duration_sec - slack {
            return Err(fail(&format!(
                "The file is damaged {} in, so nothing was saved. The original is untouched.",
                clock(the_plan.start_sec + made.duration_sec)
            )));
        }
        if made.size_bytes >= the_plan.source_bytes {
            return Err(fail("It came out no smaller than the original, so nothing was saved. The original is untouched."));
        }
        if control.is_cancelled() {
            return Err(Stop::Cancelled);
        }

        let publish = PublishVideoRequest {
            path: output.path(),
            display_name: output_file_name(media, options),
        };
        let saved = self
            .plugin()
            .publish_video(publish)
            .await
            .map_err(|e| Stop::Failed(e.to_string()))?;
        // A cancel that came while the file was being copied still leaves nothing.
        if control.is_cancelled() {
            if let Err(e) = self
                .plugin()
                .discard_video(DiscardVideoRequest { uri: saved.uri })
                .await
            {
                tracing::warn!("discard: {e}");
            }
            return Err(Stop::Cancelled);
        }

        let note = if encoded.video_codec != options.codec.as_str() {
            let name = match encoded.video_codec.as_str() {
                "hevc" => "H.265",
                "h264" => "H.264",
                other => other,
            };
            Some(format!(
                "This phone could not make the codec you chose for this one, so it used {name}."
            ))
        } else if media.is_hdr && !made.is_hdr && options.codec != Codec::H264 {
            Some("This phone could not keep HDR, so the colours are standard.".to_string())
        } else {
            None
        };
        Ok(Finished {
            output_path: saved.uri,
            size_bytes: saved.size_bytes,
            // The planned name says whether it ran on the video chip or the processor.
            encoder: match caps.pick(options.codec) {
                Some(name) if encoded.video_codec == options.codec.as_str() => name.to_string(),
                _ => format!("{}_mediacodec", encoded.video_codec),
            },
            note,
            // Never deleted on its own on Android: the person asks for it afterwards.
            is_faithful: false,
        })
    }

    async fn make_preview(
        &self,
        media: &MediaInfo,
        options: &JobOptions,
        at: f64,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<PreviewClips, String> {
        const FPS: f64 = 10.0;
        /// Frames asked of the phone at a time, so a cancel does not wait for them all.
        const BATCH: usize = 10;
        let said = |stop: Stop| match stop {
            Stop::Cancelled => CANCELLED.to_string(),
            Stop::Failed(e) => e,
        };
        let caps = self.caps().await.encoding;
        let the_plan = plan(media, options, &caps);
        if caps.pick(options.codec).is_none() {
            return Err("No encoder for that codec".into());
        }
        let (start, length) = segment(&the_plan, at);

        let sample = self.scratch()?;
        let mut moment = request(
            media,
            options,
            &the_plan,
            &caps,
            the_plan.video_bps,
            sample.path(),
        );
        moment.start_sec = Some(start);
        moment.end_sec = Some(start + length);
        moment.audio = "mute".into();
        let shrinking = |done: f64, speed: Option<f64>| on_progress(done * 0.6, speed);
        self.compress(moment, control, &shrinking)
            .await
            .map_err(said)?;

        // Both sides are shown at the same size, so shrinking to 1080p is visible.
        // The height is worked out once: the shrunken copy could round differently.
        let width = (media.width.min(960) / 2 * 2).max(2);
        let height =
            ((f64::from(width) * f64::from(media.height) / f64::from(media.width.max(1)) / 2.0)
                .round() as u32
                * 2)
            .max(2);
        let shots = |path: String, at_sec: Vec<f64>| ExtractFramesRequest {
            path,
            at_sec,
            width: Some(width),
            height: Some(height),
            max_height: None,
        };
        // The last moment of a file has no frame of its own.
        let times: Vec<f64> = (0..)
            .map(|i| f64::from(i) / FPS)
            .take_while(|t| *t < length - 0.05)
            .collect();
        let (mut before, mut after) = (Vec::new(), Vec::new());
        for batch in times.chunks(BATCH) {
            if control.is_cancelled() {
                return Err(CANCELLED.into());
            }
            let original = batch.iter().map(|t| start + t).collect();
            let (a, b) = tokio::join!(
                self.pictures(shots(media.path.clone(), original)),
                self.pictures(shots(sample.path(), batch.to_vec())),
            );
            before.extend(a?);
            after.extend(b?);
            on_progress(0.6 + 0.4 * before.len() as f64 / times.len() as f64, None);
        }
        let count = before.len().min(after.len());
        if count == 0 {
            return Err("That part of the video could not be read".into());
        }
        before.truncate(count);
        after.truncate(count);
        Ok(PreviewClips {
            fps: FPS,
            before,
            after,
        })
    }
}

impl Engine for AndroidEngine {
    fn caps(&self) -> Task<'_, HardwareCaps> {
        Box::pin(async move {
            match self.caps.get_or_try_init(|| self.detect()).await {
                Ok(caps) => caps.clone(),
                // Not remembered, so the next question tries again.
                Err(e) => {
                    tracing::error!("encoders: {e}");
                    HardwareCaps {
                        platform: "android".into(),
                        ..Default::default()
                    }
                }
            }
        })
    }

    fn probe<'a>(&'a self, path: &'a str) -> Task<'a, Result<MediaInfo, String>> {
        Box::pin(self.probe_file(path))
    }

    fn frames<'a>(
        &'a self,
        media: &'a MediaInfo,
        at: &'a [f64],
        height: u32,
    ) -> Task<'a, Result<Vec<String>, String>> {
        let last = (media.duration_sec - 0.2).max(0.0);
        let at = at.iter().map(|t| t.clamp(0.0, last)).collect();
        let request = ExtractFramesRequest {
            path: media.path.clone(),
            at_sec: at,
            width: None,
            height: None,
            max_height: Some(height),
        };
        Box::pin(self.pictures(request))
    }

    fn preview<'a>(
        &'a self,
        media: &'a MediaInfo,
        options: &'a JobOptions,
        at: f64,
        control: &'a Control,
        on_progress: OnProgress<'a>,
    ) -> Task<'a, Result<PreviewClips, String>> {
        Box::pin(self.make_preview(media, options, at, control, on_progress))
    }

    fn encode<'a>(
        &'a self,
        job: &'a EnqueueRequest,
        control: &'a Control,
        on_progress: OnProgress<'a>,
    ) -> Task<'a, Result<Finished, Stop>> {
        Box::pin(self.encode_job(job, control, on_progress))
    }

    fn remove_original<'a>(
        &'a self,
        path: &'a str,
        size_bytes: u64,
    ) -> Task<'a, Result<bool, String>> {
        Box::pin(async move {
            let request = DeleteOriginalRequest {
                uri: path.into(),
                size_bytes,
            };
            let answer = self
                .plugin()
                .delete_original(request)
                .await
                .map_err(|e| e.to_string())?;
            Ok(answer.deleted)
        })
    }
}

/// Turns the plan into what the plugin is asked to do.
fn request(
    media: &MediaInfo,
    options: &JobOptions,
    the_plan: &Plan,
    caps: &EncoderCaps,
    video_bps: u64,
    output_path: String,
) -> CompressVideoRequest {
    let shrink = options.downscale_1080 && the_plan.can_downscale;
    let trim = the_plan.is_trimmed;
    let hdr = media.is_hdr.then(|| match options.codec {
        Codec::H264 if caps.can_tonemap => "tonemap",
        Codec::H264 => "ignore",
        _ => "keep",
    });
    CompressVideoRequest {
        job_id: uuid::Uuid::new_v4().to_string(),
        input_path: media.path.clone(),
        output_path,
        codec: options.codec.as_str().into(),
        video_bitrate_bps: video_bps,
        width: shrink.then_some(the_plan.target_width),
        height: shrink.then_some(the_plan.target_height),
        start_sec: trim.then_some(the_plan.start_sec),
        end_sec: trim.then_some(the_plan.start_sec + the_plan.duration_sec),
        audio: audio(media, options.audio_mode, the_plan.audio_bps).into(),
        hdr: hdr.map(str::to_string),
        on_progress: None,
    }
}

/// Sound is copied when MP4 can hold it and it is already as small as asked.
fn audio(media: &MediaInfo, mode: AudioMode, planned_bps: u64) -> &'static str {
    if !media.has_audio || mode == AudioMode::Mute {
        return "mute";
    }
    let too_big = mode == AudioMode::Compress
        && media
            .audio_bitrate_bps
            .is_none_or(|source| source as f64 > planned_bps as f64 * 1.05);
    if too_big || !can_copy_audio(media.audio_codec.as_deref()) {
        "aac"
    } else {
        "keep"
    }
}

fn fail(message: &str) -> Stop {
    Stop::Failed(message.to_string())
}

fn clock(sec: f64) -> String {
    let s = sec.max(0.0) as u64;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}
