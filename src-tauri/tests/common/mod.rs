//! Helpers: clips made on the spot with FFmpeg, and a queue that remembers
//! what it reported.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use vidsize_core::{Codec, JobOptions, MediaInfo, Profile};
use vidsize_lib::engine::Engine;
use vidsize_lib::ffmpeg::{find_binary, FfmpegEngine};
use vidsize_lib::history::HistoryDb;
use vidsize_lib::models::{EnqueueRequest, JobProgressEvent, JobStatus, JobStatusEvent};
use vidsize_lib::runner::{Events, Runner};

pub fn ffmpeg_path() -> String {
    find_binary("ffmpeg").expect("these tests need ffmpeg on PATH")
}

pub fn ffprobe_path() -> String {
    find_binary("ffprobe").expect("these tests need ffprobe on PATH")
}

/// One engine for the whole test program, so encoders are only tested once.
pub fn engine() -> Arc<FfmpegEngine> {
    static ENGINE: OnceLock<Arc<FfmpegEngine>> = OnceLock::new();
    ENGINE
        .get_or_init(|| Arc::new(FfmpegEngine::default()))
        .clone()
}

pub fn ffmpeg(args: &[&str]) -> Vec<u8> {
    let out = Command::new(ffmpeg_path())
        .args(["-hide_banner", "-nostdin", "-v", "error", "-y"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "ffmpeg {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out.stdout
}

pub fn text(path: &Path) -> &str {
    path.to_str().unwrap()
}

/// A noisy moving test picture with a tone, as H.264 and AAC.
pub fn clip(dir: &Path, name: &str, size: &str, seconds: u32) -> PathBuf {
    let path = dir.join(name);
    let video = format!("testsrc2=s={size}:r=30:d={seconds},noise=alls=12:allf=t");
    let sound = format!("sine=frequency=440:d={seconds}");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        &video,
        "-f",
        "lavfi",
        "-i",
        &sound,
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "20",
        "-c:a",
        "aac",
        "-shortest",
        text(&path),
    ]);
    path
}

/// Everything ffprobe says about a file.
pub fn probe_json(path: &str) -> serde_json::Value {
    let out = Command::new(ffprobe_path())
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            path,
        ])
        .output()
        .unwrap();
    assert!(out.status.success(), "ffprobe could not open {path}");
    serde_json::from_slice(&out.stdout).unwrap()
}

pub fn stream(info: &serde_json::Value, kind: &str) -> Option<serde_json::Value> {
    info["streams"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["codec_type"] == kind)
        .cloned()
}

pub fn duration(path: &str) -> f64 {
    probe_json(path)["format"]["duration"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap()
}

/// Decodes the whole file, so a broken one cannot pass.
pub fn assert_plays(path: &str) {
    let out = Command::new(ffmpeg_path())
        .args(["-v", "error", "-nostdin", "-i", path, "-f", "null", "-"])
        .output()
        .unwrap();
    assert!(
        out.status.success() && out.stderr.is_empty(),
        "{path}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

pub fn names(dir: &Path) -> Vec<String> {
    let mut list: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    list.sort();
    list
}

pub fn options(codec: Codec) -> JobOptions {
    JobOptions {
        codec,
        ..Default::default()
    }
}

pub fn exact(codec: Codec, mb: f64) -> JobOptions {
    JobOptions {
        profile: Profile::Custom,
        custom_target_mb: Some(mb),
        ..options(codec)
    }
}

pub async fn media(path: &Path) -> MediaInfo {
    engine().probe(text(path)).await.unwrap()
}

pub async fn job(id: &str, path: &Path, options: JobOptions) -> EnqueueRequest {
    EnqueueRequest {
        id: id.into(),
        media: media(path).await,
        options,
    }
}

#[derive(Default)]
pub struct Recorder {
    pub statuses: Mutex<Vec<JobStatusEvent>>,
    pub progress: Mutex<Vec<JobProgressEvent>>,
    pub busy: Mutex<Vec<bool>>,
    pub all_done: Mutex<Vec<(usize, usize, i64)>>,
}

impl Recorder {
    pub fn history_of(&self, id: &str) -> Vec<JobStatus> {
        self.statuses
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.job_id == id)
            .map(|e| e.status)
            .collect()
    }

    pub fn ended(&self, id: &str) -> Option<JobStatusEvent> {
        use JobStatus::*;
        self.statuses
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|e| e.job_id == id)
            .filter(|e| matches!(e.status, Success | Failed | Cancelled))
            .cloned()
    }

    pub fn has_progress(&self, id: &str) -> bool {
        self.progress.lock().unwrap().iter().any(|p| p.job_id == id)
    }
}

pub struct Shared(pub Arc<Recorder>);

impl Events for Shared {
    fn status(&self, event: JobStatusEvent) {
        self.0.statuses.lock().unwrap().push(event);
    }
    fn progress(&self, event: JobProgressEvent) {
        self.0.progress.lock().unwrap().push(event);
    }
    fn all_done(&self, finished: usize, failed: usize, saved_bytes: i64) {
        self.0
            .all_done
            .lock()
            .unwrap()
            .push((finished, failed, saved_bytes));
    }
    fn busy(&self, busy: bool) {
        self.0.busy.lock().unwrap().push(busy);
    }
}

pub struct Bench {
    pub runner: Runner,
    pub seen: Arc<Recorder>,
    pub history: HistoryDb,
    _data: tempfile::TempDir,
}

pub fn bench_with(engine: Arc<dyn Engine>, limit: usize) -> Bench {
    let data = tempfile::tempdir().unwrap();
    let history = HistoryDb::open(data.path()).unwrap();
    let seen = Arc::new(Recorder::default());
    let runner = Runner::new(
        engine,
        Arc::new(Shared(seen.clone())),
        history.clone(),
        limit,
    );
    Bench {
        runner,
        seen,
        history,
        _data: data,
    }
}

pub fn bench(limit: usize) -> Bench {
    bench_with(engine(), limit)
}

pub async fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(90);
    while !ready() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

impl Bench {
    pub async fn end_of(&self, id: &str) -> JobStatusEvent {
        until(&format!("{id} to end"), || self.seen.ended(id).is_some()).await;
        self.seen.ended(id).unwrap()
    }

    pub async fn run(&self, job: EnqueueRequest) -> JobStatusEvent {
        let id = job.id.clone();
        self.runner.enqueue(vec![job]);
        self.end_of(&id).await
    }
}

/// Runs one job on the shared engine and expects it to work.
pub async fn press(path: &Path, options: JobOptions) -> JobStatusEvent {
    let done = bench(1).run(job("one", path, options).await).await;
    assert_eq!(done.status, JobStatus::Success, "{:?}", done.error_message);
    assert_plays(done.output_path.as_deref().unwrap());
    done
}
