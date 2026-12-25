//! The FFmpeg engine: finding the programs, testing encoders, reading files,
//! pictures for the interface, and the encode itself.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::{Mutex, OnceCell};
use vidsize_core::{
    args::TONEMAP, build_passes, output_file_name, parse_ffprobe_json, plan, plan::MB, Codec,
    EncoderCaps, JobOptions, MediaInfo, Note, Plan, Profile,
};

use crate::engine::{segment, Control, Engine, Finished, OnProgress, Stop, Task, CANCELLED};
use crate::models::{EnqueueRequest, Footage, HardwareCaps, PreviewClips};
use crate::process::command;

const MISSING: &str = "VidSize's video tools are missing. Installing VidSize again puts them back.";

pub struct FfmpegEngine {
    ffmpeg: Option<String>,
    ffprobe: Option<String>,
    caps: OnceCell<HardwareCaps>,
    /// Held while a finished file takes its name, so two jobs never pick the same one.
    naming: Mutex<()>,
}

impl Default for FfmpegEngine {
    fn default() -> Self {
        Self::new(find_binary("ffmpeg"), find_binary("ffprobe"))
    }
}

/// The copy shipped with VidSize first, then whatever the system has.
pub fn find_binary(name: &str) -> Option<String> {
    let suffix = std::env::consts::EXE_SUFFIX;
    let bundled = std::env::current_exe().ok().and_then(|exe| {
        let path = exe.parent()?.join(format!("vidsize-{name}{suffix}"));
        path.is_file().then_some(path)
    });
    let on_path = || {
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|dir| dir.join(format!("{name}{suffix}")))
            .find(|p| p.is_file())
    };
    bundled
        .or_else(on_path)
        .map(|p| p.to_string_lossy().into_owned())
}

/// A folder of our own that is removed when it goes out of scope.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self, String> {
        let dir = std::env::temp_dir().join(format!("vidsize-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("VidSize could not make a working folder: {e}"))?;
        Ok(Self(dir))
    }

    fn file(&self, name: &str) -> String {
        self.0.join(name).to_string_lossy().into_owned()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// An unfinished output that disappears unless it is kept.
struct Partial {
    path: PathBuf,
    kept: bool,
}

impl Drop for Partial {
    fn drop(&mut self) {
        if !self.kept {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

impl FfmpegEngine {
    pub fn new(ffmpeg: Option<String>, ffprobe: Option<String>) -> Self {
        Self {
            ffmpeg,
            ffprobe,
            caps: OnceCell::new(),
            naming: Mutex::new(()),
        }
    }

    fn ffmpeg(&self) -> Result<&str, String> {
        self.ffmpeg.as_deref().ok_or_else(|| MISSING.to_string())
    }

    /// Runs FFmpeg to the end and returns its error text if it failed.
    async fn run(&self, args: &[String]) -> Result<(), String> {
        let out = command(self.ffmpeg()?)
            .args(args)
            .output()
            .await
            .map_err(|e| format!("FFmpeg did not start: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    async fn detect(&self) -> HardwareCaps {
        let mut caps = HardwareCaps {
            ffmpeg_path: self.ffmpeg.clone(),
            ffprobe_path: self.ffprobe.clone(),
            platform: std::env::consts::OS.to_string(),
            can_pause: true,
            encoding: EncoderCaps::default(),
        };
        let Some(ffmpeg) = self.ffmpeg.as_deref() else {
            return caps;
        };
        let built_in = list_names(ffmpeg, "-encoders").await;
        caps.encoding.can_tonemap = {
            let filters = list_names(ffmpeg, "-filters").await;
            ["zscale", "tonemap"]
                .iter()
                .all(|f| filters.iter().any(|n| n == f))
        };

        let Ok(scratch) = Scratch::new() else {
            return caps;
        };
        let sample = scratch.file("sample.mkv");
        let made = self
            .run(&strings(&[
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=640x360:r=30:d=0.4",
                "-pix_fmt",
                "yuv420p",
                "-c:v",
                "ffv1",
                &sample,
            ]))
            .await;
        if made.is_err() {
            return caps;
        }
        let media = MediaInfo {
            path: sample,
            duration_sec: 0.4,
            size_bytes: 200_000,
            width: 640,
            height: 360,
            fps: 30.0,
            video_codec: "ffv1".into(),
            ..Default::default()
        };

        let mut tests = Vec::new();
        for codec in Codec::ALL {
            for encoder in codec
                .encoders()
                .iter()
                .copied()
                .filter(|e| built_in.iter().any(|b| b == e))
            {
                let devices = if encoder.ends_with("_vaapi") {
                    render_devices()
                } else {
                    vec![None]
                };
                for device in devices {
                    tests.push((codec, encoder, device));
                }
            }
        }
        let results = futures_join(tests.iter().enumerate().map(
            |(i, (codec, encoder, device))| {
                let (media, scratch) = (&media, &scratch);
                async move {
                    let options = JobOptions {
                        codec: *codec,
                        ..Default::default()
                    };
                    let trial = EncoderCaps {
                        encoders: vec![encoder.to_string()],
                        vaapi_device: device.clone(),
                        can_tonemap: false,
                    };
                    let p = plan(media, &options, &trial);
                    let passes = build_passes(
                        media,
                        &options,
                        &p,
                        &trial,
                        encoder,
                        1_000_000,
                        &scratch.file(&format!("{i}.mp4")),
                    );
                    let run = self.run(&passes[0]);
                    matches!(
                        tokio::time::timeout(Duration::from_secs(12), run).await,
                        Ok(Ok(()))
                    )
                }
            },
        ))
        .await;
        for ((_, encoder, device), works) in tests.into_iter().zip(results) {
            if works && !caps.encoding.has(encoder) {
                caps.encoding.encoders.push(encoder.to_string());
                if device.is_some() && caps.encoding.vaapi_device.is_none() {
                    caps.encoding.vaapi_device = device;
                }
            }
        }
        tracing::info!("encoders that work here: {:?}", caps.encoding.encoders);
        caps
    }

    async fn probe_file(&self, path: &str) -> Result<MediaInfo, String> {
        let ffprobe = self.ffprobe.as_deref().ok_or_else(|| MISSING.to_string())?;
        let size = match tokio::fs::metadata(path).await {
            Ok(m) if m.is_file() => m.len(),
            _ => return Err("The file is no longer there".into()),
        };
        let run = command(ffprobe)
            .args([
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                "-i",
                path,
            ])
            .output();
        let out = tokio::time::timeout(Duration::from_secs(30), run)
            .await
            .map_err(|_| "This file took too long to open".to_string())?
            .map_err(|e| format!("ffprobe did not start: {e}"))?;
        if !out.status.success() {
            return Err("This file is damaged or is not a video".into());
        }
        let mut media = parse_ffprobe_json(&String::from_utf8_lossy(&out.stdout), path, size)
            .map_err(|e| e.to_string())?;
        if media.duration_sec <= 0.0 {
            media.duration_sec = self.measure_duration(path, media.video_stream).await?;
            media.bitrate_bps = (size as f64 * 8.0 / media.duration_sec.max(0.1)) as u64;
        }
        if media.duration_sec < 0.1 || media.width == 0 || media.height == 0 {
            return Err("There is no video in this file".into());
        }
        Ok(media)
    }

    /// Browser recordings do not store their length, so read through once.
    async fn measure_duration(&self, path: &str, stream: u32) -> Result<f64, String> {
        let out = command(self.ffmpeg()?)
            .args([
                "-v",
                "error",
                "-nostats",
                "-progress",
                "pipe:1",
                "-i",
                path,
                "-map",
                &format!("0:{stream}"),
            ])
            .args(["-c", "copy", "-f", "null", "-"])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&out.stdout);
        let last = text
            .lines()
            .rev()
            .find_map(|l| l.strip_prefix("out_time_us=")?.trim().parse::<f64>().ok());
        Ok(last.unwrap_or(0.0) / 1_000_000.0)
    }

    async fn encode_job(
        &self,
        job: &EnqueueRequest,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<Finished, Stop> {
        let (media, options) = (&job.media, &job.options);
        // Testing the graphics card can take a while, and a cancel should not wait for it.
        let caps = tokio::select! {
            caps = self.caps() => caps.encoding,
            _ = control.cancelled() => return Err(Stop::Cancelled),
        };
        let the_plan = plan(media, options, &caps);
        if !Path::new(&media.path).is_file() {
            return Err(fail(
                "The original is no longer there. It may have been moved or renamed.",
            ));
        }
        let first = caps.pick(options.codec).ok_or_else(|| {
            fail("This copy of FFmpeg cannot make that kind of video. Try another codec.")
        })?;

        let folder = match options
            .output_dir
            .as_deref()
            .filter(|d| !d.trim().is_empty())
        {
            Some(dir) => PathBuf::from(dir),
            None => Path::new(&media.path)
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_default(),
        };
        let cannot_save = |e: std::io::Error| {
            fail(&format!(
                "VidSize cannot save to {}: {}. Choose another folder in Settings.",
                folder.display(),
                plain_io(&e)
            ))
        };
        std::fs::create_dir_all(&folder).map_err(cannot_save)?;
        let mut partial = Partial {
            path: folder.join(format!(".vidsize-{}.part", uuid::Uuid::new_v4())),
            kept: false,
        };
        std::fs::File::create(&partial.path).map_err(cannot_save)?;

        control.start_clock();
        let mut encoder = first;
        let mut note = None;
        let mut result = self
            .encode_to_size(
                job,
                &the_plan,
                &caps,
                encoder,
                &partial.path,
                control,
                on_progress,
            )
            .await;
        if let (Err(Stop::Failed(reason)), Some(software)) = (&result, caps.software(options.codec))
        {
            if software != encoder {
                tracing::warn!("{encoder} failed, using {software}: {reason}");
                note = Some(
                    "The graphics card could not handle this one, so the processor did it."
                        .to_string(),
                );
                encoder = software;
                result = self
                    .encode_to_size(
                        job,
                        &the_plan,
                        &caps,
                        encoder,
                        &partial.path,
                        control,
                        on_progress,
                    )
                    .await;
            }
        }
        let warnings = result?;

        let made = self
            .probe_file(&partial.path.to_string_lossy())
            .await
            .map_err(|_| {
                fail("The new file did not open, so it was thrown away. The original is untouched.")
            })?;
        // A second of slack, but never more than a fifth of a very short clip.
        let slack = (the_plan.duration_sec * 0.02)
            .max(1.0)
            .min(the_plan.duration_sec * 0.2);
        let is_short = made.duration_sec < the_plan.duration_sec - slack;
        if is_short && !warnings.is_empty() {
            return Err(fail(&format!(
                "The file is damaged {} in, so nothing was saved. The original is untouched.",
                clock(the_plan.start_sec + made.duration_sec)
            )));
        }
        if made.size_bytes >= the_plan.source_bytes {
            return Err(fail("It came out no smaller than the original, so nothing was saved. The original is untouched."));
        }

        // Windows only flushes a file that is open for writing.
        std::fs::File::options()
            .write(true)
            .open(&partial.path)
            .and_then(|f| f.sync_all())
            .ok();
        let output_path = {
            let _naming = self.naming.lock().await;
            if control.is_cancelled() {
                return Err(Stop::Cancelled);
            }
            let target = free_name(&folder, &output_file_name(media, options));
            std::fs::rename(&partial.path, &target).map_err(|e| {
                fail(&format!(
                    "The new file could not be saved: {}",
                    plain_io(&e)
                ))
            })?;
            partial.kept = true;
            target
        };
        // Muting hides the note about extra sound tracks, but they are lost all the same.
        let lost_tracks =
            media.audio_tracks > 1 || the_plan.notes.contains(&Note::SubtitlesDropped);
        Ok(Finished {
            output_path: output_path.to_string_lossy().into_owned(),
            size_bytes: made.size_bytes,
            encoder: encoder.to_string(),
            note,
            is_faithful: !is_short && warnings.is_empty() && !the_plan.is_trimmed && !lost_tracks,
        })
    }

    /// Encodes once, then again a little lower if an exact MB target was missed.
    /// Returns whatever FFmpeg complained about along the way.
    #[allow(clippy::too_many_arguments)]
    async fn encode_to_size(
        &self,
        job: &EnqueueRequest,
        the_plan: &Plan,
        caps: &EncoderCaps,
        encoder: &str,
        output: &Path,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<String, Stop> {
        // The number that was asked for. The planned size is bigger when it cannot be reached.
        let limit = job
            .options
            .custom_target_mb
            .filter(|mb| job.options.profile == Profile::Custom && *mb > 0.0)
            .map(|mb| (mb * MB) as u64);
        let scratch = Scratch::new().map_err(Stop::Failed)?;
        let mut bps = the_plan.video_bps;
        for attempt in 0..3 {
            let passes = build_passes(
                &job.media,
                &job.options,
                the_plan,
                caps,
                encoder,
                bps,
                &output.to_string_lossy(),
            );
            let count = passes.len() as f64;
            let mut warnings = String::new();
            for (i, args) in passes.iter().enumerate() {
                let step = |done: f64, speed| on_progress((i as f64 + done) / count, speed);
                warnings = self
                    .run_pass(args, &scratch.0, the_plan.duration_sec, control, &step)
                    .await?;
            }
            let size = std::fs::metadata(output).map(|m| m.len()).unwrap_or(0);
            // A short clip gives the encoder little time to settle on its rate, and is quick to redo.
            let limit = limit.or_else(|| {
                (attempt == 0 && the_plan.duration_sec < 30.0)
                    .then_some(the_plan.output_bytes * 5 / 4)
            });
            match limit {
                Some(limit) if size > limit && attempt < 2 => {
                    let sound = the_plan.audio_bps as f64 * the_plan.duration_sec / 8.0;
                    let ratio = (limit as f64 - sound).max(1.0) / (size as f64 - sound).max(1.0);
                    let lower = (bps as f64 * ratio * 0.97) as u64;
                    if lower < 50_000 && job.options.profile != Profile::Custom {
                        return Ok(warnings);
                    } else if lower < 50_000 {
                        return Err(fail("This clip cannot be made that small. Try a bigger size, a shorter clip or no sound."));
                    }
                    tracing::info!(
                        "{size} bytes is over the {limit} limit, trying again at {lower} bps"
                    );
                    bps = lower;
                }
                Some(limit) if size > limit => {
                    return Err(fail("This clip cannot be made that small. Try a bigger size, a shorter clip or no sound."));
                }
                _ => return Ok(warnings),
            }
        }
        unreachable!("the last attempt always returns")
    }

    async fn run_pass(
        &self,
        args: &[String],
        dir: &Path,
        duration: f64,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<String, Stop> {
        if control.is_cancelled() {
            return Err(Stop::Cancelled);
        }
        let mut child = command(self.ffmpeg().map_err(Stop::Failed)?)
            .args(args)
            .current_dir(dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| fail(&format!("FFmpeg did not start: {e}")))?;
        let stdout = child.stdout.take().expect("stdout is piped");
        let mut stderr = child.stderr.take().expect("stderr is piped");
        // Keep only the start and the end: a broken file can print an error per frame.
        let errors = tokio::spawn(async move {
            let (mut text, mut chunk) = (Vec::new(), [0u8; 4096]);
            while let Ok(n) = stderr.read(&mut chunk).await {
                if n == 0 {
                    break;
                }
                text.extend_from_slice(&chunk[..n]);
                if text.len() > 64 * 1024 {
                    text.drain(16 * 1024..48 * 1024);
                }
            }
            String::from_utf8_lossy(&text).trim().to_string()
        });

        let _ = control.attach(child.id());
        let work = async {
            let mut lines = BufReader::new(stdout).lines();
            let (mut at, mut speed) = (0.0, None);
            while let Ok(Some(line)) = lines.next_line().await {
                match line.split_once('=') {
                    Some(("out_time_us", v)) => {
                        at = v.trim().parse::<f64>().map_or(at, |us| us / 1_000_000.0)
                    }
                    Some(("speed", v)) => {
                        speed = v.trim().trim_end_matches('x').parse::<f64>().ok()
                    }
                    Some(("progress", _)) => on_progress((at / duration).clamp(0.0, 1.0), speed),
                    _ => {}
                }
            }
            child.wait().await
        };
        let status = tokio::select! {
            status = work => Some(status),
            _ = control.cancelled() => None,
        };
        let _ = control.attach(None);
        let Some(status) = status else {
            let _ = child.kill().await;
            return Err(Stop::Cancelled);
        };
        let errors = errors.await.unwrap_or_default();
        match status {
            Ok(s) if s.success() => Ok(errors),
            Ok(_) => Err(fail(&explain(&errors))),
            Err(e) => Err(fail(&format!("FFmpeg stopped: {e}"))),
        }
    }

    async fn picture(&self, input: &[&str], stream: u32, filter: &str) -> Result<String, String> {
        let mut args = strings(&["-v", "error", "-nostdin"]);
        args.extend(input.iter().map(|s| s.to_string()));
        args.extend(strings(&[
            "-map",
            &format!("0:{stream}"),
            "-frames:v",
            "1",
            "-vf",
            filter,
            "-q:v",
            "3",
            "-f",
            "image2pipe",
            "-c:v",
            "mjpeg",
            "pipe:1",
        ]));
        let out = command(self.ffmpeg()?)
            .args(args)
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if !out.status.success() || out.stdout.is_empty() {
            return Err("That part of the video could not be read".into());
        }
        Ok(data_url(&out.stdout))
    }

    /// Read in one go, which takes about as long as one still from a long clip.
    async fn moving(&self, media: &MediaInfo, from: f64, height: u32) -> Result<Footage, String> {
        const FPS: f64 = 12.0;
        const COUNT: f64 = 48.0;
        let length = COUNT / FPS;
        let start = from.min(media.duration_sec - length).max(0.0);
        // Made small before the colours are converted, which is the slow part.
        let tone = if media.is_hdr && self.caps().await.encoding.can_tonemap {
            format!("{TONEMAP},")
        } else {
            String::new()
        };
        let filter = format!("fps={FPS},scale=-2:'min({height},ih)',{tone}format=yuvj420p");
        let out = command(self.ffmpeg()?)
            .args([
                "-v",
                "error",
                "-nostdin",
                "-ss",
                &format!("{start:.3}"),
                "-t",
                &format!("{length:.3}"),
                "-i",
                &media.path,
            ])
            .args([
                "-map",
                &format!("0:{}", media.video_stream),
                "-frames:v",
                &COUNT.to_string(),
                "-vf",
                &filter,
            ])
            .args(["-q:v", "5", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        let frames: Vec<_> = split_jpegs(&out.stdout).map(data_url).collect();
        if frames.is_empty() {
            return Err("That part of the video could not be read".into());
        }
        Ok(Footage { fps: FPS, frames })
    }

    /// Every frame of a stretch of a video, as data URLs.
    async fn frames_of(
        &self,
        input: &[&str],
        stream: u32,
        filter: &str,
        control: &Control,
    ) -> Result<Vec<String>, String> {
        let mut run = command(self.ffmpeg()?);
        run.args(["-v", "error", "-nostdin"])
            .args(input)
            .args([
                "-map",
                &format!("0:{stream}"),
                "-vf",
                filter,
                "-q:v",
                "3",
                "-f",
                "image2pipe",
                "-c:v",
                "mjpeg",
                "pipe:1",
            ])
            .kill_on_drop(true);
        let out = tokio::select! {
            out = run.output() => out.map_err(|e| e.to_string())?,
            _ = control.cancelled() => return Err(CANCELLED.into()),
        };
        let frames: Vec<_> = split_jpegs(&out.stdout).map(data_url).collect();
        if !out.status.success() || frames.is_empty() {
            return Err("That part of the video could not be read".into());
        }
        Ok(frames)
    }

    async fn make_preview(
        &self,
        media: &MediaInfo,
        options: &JobOptions,
        at: f64,
        control: &Control,
        on_progress: OnProgress<'_>,
    ) -> Result<PreviewClips, String> {
        let caps = self.caps().await.encoding;
        let the_plan = plan(media, options, &caps);
        let encoder = caps
            .pick(options.codec)
            .ok_or("No encoder for that codec")?;
        let (start, length) = segment(&the_plan, at);
        let moment = JobOptions {
            trim_start_sec: Some(start),
            trim_end_sec: Some(start + length),
            audio_mode: vidsize_core::AudioMode::Mute,
            // One pass at the planned rate is close enough to look at.
            profile: Profile::Medium,
            ..options.clone()
        };
        let mut sample_plan = plan(media, &moment, &caps);
        sample_plan.start_sec = start;
        sample_plan.duration_sec = length;
        sample_plan.is_trimmed = true;
        let scratch = Scratch::new()?;
        let sample = scratch.file("sample.mp4");
        // Shrinking is most of the wait. Reading the frames back is the rest.
        let shrinking = |done: f64, speed: Option<f64>| on_progress(done * 0.85, speed);
        let mut done = Err(Stop::Cancelled);
        for candidate in [Some(encoder), caps.software(options.codec)]
            .into_iter()
            .flatten()
        {
            let passes = build_passes(
                media,
                &moment,
                &sample_plan,
                &caps,
                candidate,
                the_plan.video_bps,
                &sample,
            );
            done = self
                .run_pass(&passes[0], &scratch.0, length, control, &shrinking)
                .await;
            if !matches!(done, Err(Stop::Failed(_))) {
                break;
            }
        }
        match done {
            Ok(_) => {}
            Err(Stop::Cancelled) => return Err(CANCELLED.into()),
            Err(Stop::Failed(e)) => return Err(e),
        }
        on_progress(0.85, None);

        let source_fps = if media.fps > 0.0 { media.fps } else { 30.0 };
        let fps = source_fps.min(15.0);
        // Both sides are shown at the same size, so shrinking to 1080p is visible.
        // The height is worked out once: the shrunken copy could round differently.
        let width = (media.width.min(1280) / 2 * 2).max(2);
        let height =
            ((width as f64 * media.height as f64 / media.width.max(1) as f64 / 2.0).round() as u32
                * 2)
            .max(2);
        let view = |hdr: bool| {
            let tone = if hdr && caps.can_tonemap {
                format!("{TONEMAP},")
            } else {
                String::new()
            };
            // `fps` first, so both sides count frames the same way even if the source's vary.
            format!("fps={fps},{tone}scale={width}:{height}:flags=bicubic,format=yuvj420p")
        };
        let (from, len) = (format!("{start:.3}"), format!("{length:.3}"));
        let still_hdr = media.is_hdr && options.codec != Codec::H264;
        let (before_filter, after_filter) = (view(media.is_hdr), view(still_hdr));
        let source = ["-ss", &from, "-t", &len, "-i", &media.path];
        let pressed = ["-i", &sample];
        let (before, after) = tokio::join!(
            self.frames_of(&source, media.video_stream, &before_filter, control),
            self.frames_of(&pressed, 0, &after_filter, control),
        );
        let (mut before, mut after) = (before?, after?);
        let count = before.len().min(after.len());
        before.truncate(count);
        after.truncate(count);
        on_progress(1.0, None);
        Ok(PreviewClips { fps, before, after })
    }
}

impl Engine for FfmpegEngine {
    fn caps(&self) -> Task<'_, HardwareCaps> {
        Box::pin(async move { self.caps.get_or_init(|| self.detect()).await.clone() })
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
        Box::pin(async move {
            let tone = if media.is_hdr && self.caps().await.encoding.can_tonemap {
                format!("{TONEMAP},")
            } else {
                String::new()
            };
            let filter = format!("{tone}scale=-2:'min({height},ih)',format=yuvj420p");
            let mut list = Vec::with_capacity(at.len());
            for t in at {
                let t = t.clamp(0.0, (media.duration_sec - 0.2).max(0.0));
                // Sound can outlast the picture, and slow video has long gaps: step back.
                let mut shot = Err(String::new());
                for back in [0.0, 1.5, t] {
                    let at = format!("{:.3}", (t - back).max(0.0));
                    shot = self
                        .picture(
                            &["-ss", &at, "-i", &media.path],
                            media.video_stream,
                            &filter,
                        )
                        .await;
                    if shot.is_ok() {
                        break;
                    }
                }
                list.push(shot?);
            }
            Ok(list)
        })
    }

    fn footage<'a>(
        &'a self,
        media: &'a MediaInfo,
        from: f64,
        height: u32,
    ) -> Task<'a, Result<Footage, String>> {
        Box::pin(self.moving(media, from, height))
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
}

fn data_url(jpeg: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg))
}

/// The pictures in a stream of JPEGs. Inside a picture an FF is always followed
/// by something else, so FF D9 only ever means the end of one.
fn split_jpegs(stream: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut rest = stream;
    std::iter::from_fn(move || {
        let end = rest.windows(2).position(|w| w == [0xFF, 0xD9])? + 2;
        let (picture, after) = rest.split_at(end);
        rest = after;
        Some(picture)
    })
}

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn fail(message: &str) -> Stop {
    Stop::Failed(message.to_string())
}

async fn futures_join<F: std::future::Future>(all: impl Iterator<Item = F>) -> Vec<F::Output> {
    futures_util::future::join_all(all).await
}

async fn list_names(ffmpeg: &str, what: &str) -> Vec<String> {
    let Ok(out) = command(ffmpeg).args(["-hide_banner", what]).output().await else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines()
        .filter_map(|l| l.split_whitespace().nth(1))
        .map(str::to_string)
        .collect()
}

fn render_devices() -> Vec<Option<String>> {
    let Ok(dir) = std::fs::read_dir("/dev/dri") else {
        return Vec::new();
    };
    let mut list: Vec<_> = dir
        .flatten()
        .map(|e| e.path().to_string_lossy().into_owned())
        .filter(|p| p.contains("renderD"))
        .collect();
    list.sort();
    list.into_iter().map(Some).collect()
}

fn free_name(folder: &Path, name: &str) -> PathBuf {
    let stem = name.trim_end_matches(".mp4");
    (1..)
        .map(|n| {
            if n == 1 {
                name.to_string()
            } else {
                format!("{stem}_{n}.mp4")
            }
        })
        .map(|n| folder.join(n))
        .find(|p| !p.exists())
        .expect("some number is free")
}

fn clock(sec: f64) -> String {
    let s = sec.max(0.0) as u64;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}

fn plain_io(e: &std::io::Error) -> String {
    use std::io::ErrorKind::*;
    match e.kind() {
        PermissionDenied => "it is not allowed to write there".into(),
        ReadOnlyFilesystem => "it is read-only".into(),
        StorageFull => "the disk is full".into(),
        NotFound => "the folder is gone".into(),
        _ => e.to_string(),
    }
}

/// Turns FFmpeg's last words into something a person can act on.
fn explain(errors: &str) -> String {
    let has = |s: &str| errors.contains(s);
    if has("No space left on device") {
        "The disk is full, so nothing was saved. The original is untouched.".into()
    } else if has("Invalid data found")
        || has("moov atom not found")
        || has("could not find corresponding")
    {
        "This file is damaged and could not be read. The original is untouched.".into()
    } else if has("Permission denied") {
        "VidSize is not allowed to open this file.".into()
    } else {
        let last = errors
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("no reason given");
        format!("FFmpeg could not shrink this one: {last}")
    }
}
