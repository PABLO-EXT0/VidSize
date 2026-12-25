//! What the queue needs from whatever does the encoding: FFmpeg on computers,
//! the phone's own encoder on Android.

use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tokio::sync::watch;

use crate::models::{EnqueueRequest, Footage, HardwareCaps, PreviewClips};
use crate::process;
use vidsize_core::{JobOptions, MediaInfo, Plan};

pub type Task<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, PartialEq)]
pub enum Stop {
    Cancelled,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Finished {
    pub output_path: String,
    pub size_bytes: u64,
    pub encoder: String,
    pub note: Option<String>,
    /// The new file was opened, is full length, and holds everything the original did.
    pub is_faithful: bool,
}

pub type OnProgress<'a> = &'a (dyn Fn(f64, Option<f64>) + Send + Sync);

/// How much Compare plays.
pub const PREVIEW_SEC: f64 = 5.0;
pub const CANCELLED: &str = "Cancelled";

/// Where the seconds Compare plays begin, and how many there are: around `at`,
/// inside what is kept. A shorter video is played whole.
pub fn segment(plan: &Plan, at: f64) -> (f64, f64) {
    let length = PREVIEW_SEC.min(plan.duration_sec);
    let start = (at - length / 2.0).clamp(
        plan.start_sec,
        plan.start_sec + (plan.duration_sec - length).max(0.0),
    );
    (start, length)
}

pub trait Engine: Send + Sync + 'static {
    fn caps(&self) -> Task<'_, HardwareCaps>;
    fn probe<'a>(&'a self, path: &'a str) -> Task<'a, Result<MediaInfo, String>>;
    /// Pictures at the given seconds, as data URLs no taller than `height`.
    fn frames<'a>(
        &'a self,
        media: &'a MediaInfo,
        at: &'a [f64],
        height: u32,
    ) -> Task<'a, Result<Vec<String>, String>>;
    /// A few moving seconds from `from`, no taller than `height`. One by one
    /// unless the engine knows a quicker way, so fewer of them.
    fn footage<'a>(
        &'a self,
        media: &'a MediaInfo,
        from: f64,
        height: u32,
    ) -> Task<'a, Result<Footage, String>> {
        const FPS: f64 = 10.0;
        const COUNT: usize = 24;
        Box::pin(async move {
            let start = from.min(media.duration_sec - COUNT as f64 / FPS).max(0.0);
            let at: Vec<f64> = (0..COUNT)
                .map(|i| start + i as f64 / FPS)
                .take_while(|t| *t < media.duration_sec)
                .collect();
            Ok(Footage {
                fps: FPS,
                frames: self.frames(media, &at, height).await?,
            })
        })
    }
    /// A few seconds around `at`, shrunk for real, beside the same seconds of the original.
    fn preview<'a>(
        &'a self,
        media: &'a MediaInfo,
        options: &'a JobOptions,
        at: f64,
        control: &'a Control,
        on_progress: OnProgress<'a>,
    ) -> Task<'a, Result<PreviewClips, String>>;
    /// `on_progress` takes a fraction from 0 to 1 and the speed, if known.
    fn encode<'a>(
        &'a self,
        job: &'a EnqueueRequest,
        control: &'a Control,
        on_progress: OnProgress<'a>,
    ) -> Task<'a, Result<Finished, Stop>>;
    /// Deletes a video the person has asked to be rid of, if it is still the size
    /// it was. False means they changed their mind when the system asked.
    fn remove_original<'a>(
        &'a self,
        path: &'a str,
        size_bytes: u64,
    ) -> Task<'a, Result<bool, String>> {
        Box::pin(async move {
            let now = std::fs::metadata(path).map_err(|_| {
                "The original is no longer there. It may have been moved or deleted.".to_string()
            })?;
            if now.len() != size_bytes {
                return Err("The original has changed since it was shrunk, so it was kept.".into());
            }
            std::fs::remove_file(path)
                .map_err(|e| format!("The original could not be deleted: {e}"))?;
            Ok(true)
        })
    }
}

/// Pause and cancel for one job, safe to use from any thread at any moment.
pub struct Control {
    cancel: watch::Sender<bool>,
    state: Mutex<ControlState>,
}

struct ControlState {
    pid: Option<u32>,
    paused: bool,
    running_since: Option<Instant>,
    ran_for: Duration,
}

impl Default for Control {
    fn default() -> Self {
        Self {
            cancel: watch::channel(false).0,
            state: Mutex::new(ControlState {
                pid: None,
                paused: false,
                running_since: None,
                ran_for: Duration::ZERO,
            }),
        }
    }
}

impl Control {
    fn state(&self) -> std::sync::MutexGuard<'_, ControlState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn cancel(&self) {
        self.cancel.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.cancel.borrow()
    }

    pub async fn cancelled(&self) {
        let _ = self.cancel.subscribe().wait_for(|c| *c).await;
    }

    /// Tracks the process doing the work. A pause asked for between two passes
    /// takes effect here.
    pub fn attach(&self, pid: Option<u32>) -> Result<(), String> {
        let mut s = self.state();
        s.pid = pid;
        match (pid, s.paused) {
            (Some(pid), true) => process::set_paused(pid, true),
            _ => Ok(()),
        }
    }

    pub fn start_clock(&self) {
        let mut s = self.state();
        if !s.paused {
            s.running_since = Some(Instant::now());
        }
    }

    pub fn set_paused(&self, paused: bool) -> Result<(), String> {
        let mut s = self.state();
        if s.paused == paused {
            return Ok(());
        }
        if let Some(pid) = s.pid {
            process::set_paused(pid, paused)?;
        }
        s.paused = paused;
        if paused {
            if let Some(since) = s.running_since.take() {
                s.ran_for += since.elapsed();
            }
        } else {
            s.running_since = Some(Instant::now());
        }
        Ok(())
    }

    pub fn is_paused(&self) -> bool {
        self.state().paused
    }

    /// Working time, without the pauses.
    pub fn elapsed(&self) -> Duration {
        let s = self.state();
        s.ran_for + s.running_since.map_or(Duration::ZERO, |t| t.elapsed())
    }
}
