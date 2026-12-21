//! Async FFmpeg job runner with semaphore concurrency, live progress events,
//! pause/resume/cancel, preview frame extraction, and verified delete-original.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Instant;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use chrono::Utc;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Mutex, RwLock, Semaphore};
use uuid::Uuid;

use crate::hardware;
use crate::history::HistoryDb;
use crate::models::{
    analyze_job_plan, choose_encoder, EnqueueJobRequest, HardwareCaps, HistoryRecord, JobOptions,
    JobProgressEvent, JobRecord, JobStatus, PreviewFrames,
};

#[derive(Default)]
struct InnerState {
    jobs: HashMap<String, JobRecord>,
    order: Vec<String>,
    pids: HashMap<String, u32>,
    cancelled: HashSet<String>,
    active_tasks: HashSet<String>,
}

/// Manages queued and active compression jobs.
#[derive(Clone)]
pub struct JobManager {
    inner: Arc<Mutex<InnerState>>,
    semaphore: Arc<RwLock<Arc<Semaphore>>>,
}

impl JobManager {
    pub fn new(concurrency: usize) -> Self {
        let permits = concurrency.clamp(1, 8);
        Self {
            inner: Arc::new(Mutex::new(InnerState::default())),
            semaphore: Arc::new(RwLock::new(Arc::new(Semaphore::new(permits)))),
        }
    }

    pub async fn set_concurrency(&self, concurrency: usize) {
        let permits = concurrency.clamp(1, 8);
        let mut sem = self.semaphore.write().await;
        *sem = Arc::new(Semaphore::new(permits));
    }

    pub async fn enqueue_jobs(
        &self,
        app: &AppHandle,
        caps: &HardwareCaps,
        default_output_dir: Option<&str>,
        requests: Vec<EnqueueJobRequest>,
    ) -> Result<Vec<JobRecord>, String> {
        let ffprobe = caps
            .ffprobe_path
            .as_deref()
            .ok_or_else(|| "ffprobe is not available to inspect input media".to_string())?;

        let mut added = Vec::with_capacity(requests.len());

        for req in requests {
            let media = match req.media {
                Some(info) => info,
                None => hardware::probe_file(ffprobe, &req.path)?,
            };

            let analysis = analyze_job_plan(&media, &req.options, caps, default_output_dir);
            let output_path = analysis.output_path.clone();
            let id = Uuid::new_v4().to_string();

            let record = JobRecord {
                id: id.clone(),
                media,
                options: req.options,
                analysis,
                output_path,
                status: JobStatus::Queued,
                progress_pct: 0.0,
                speed: None,
                eta_sec: None,
                output_bytes: None,
                error: None,
                created_at: Utc::now().to_rfc3339(),
                started_at: None,
                completed_at: None,
                deleted_original: false,
            };

            {
                let mut state = self.inner.lock().await;
                state.order.push(id.clone());
                state.jobs.insert(id, record.clone());
            }

            let _ = app.emit("job-status", &record);
            added.push(record);
        }

        Ok(added)
    }

    pub async fn start_queue(&self, app: AppHandle, caps: HardwareCaps, history: HistoryDb) -> usize {
        let to_start: Vec<String> = {
            let mut state = self.inner.lock().await;
            let ids: Vec<String> = state
                .order
                .iter()
                .filter(|id| {
                    state
                        .jobs
                        .get(*id)
                        .is_some_and(|job| job.status == JobStatus::Queued)
                        && !state.active_tasks.contains(*id)
                })
                .cloned()
                .collect();
            for id in &ids {
                state.active_tasks.insert(id.clone());
            }
            ids
        };

        let count = to_start.len();
        for job_id in to_start {
            let manager = self.clone();
            let app_clone = app.clone();
            let caps_clone = caps.clone();
            let history_clone = history.clone();

            tokio::spawn(async move {
                manager
                    .run_single_job(app_clone, caps_clone, history_clone, job_id)
                    .await;
            });
        }

        count
    }

    pub async fn pause_job(&self, app: &AppHandle, job_id: &str) -> Result<(), String> {
        let pid = {
            let mut state = self.inner.lock().await;
            let pid = state.pids.get(job_id).copied();
            let job = state
                .jobs
                .get_mut(job_id)
                .ok_or_else(|| format!("Job not found: {job_id}"))?;
            if job.status != JobStatus::Running {
                return Err("Only running jobs can be paused".to_string());
            }
            if pid.is_some() {
                job.status = JobStatus::Paused;
                let snapshot = job.clone();
                let _ = app.emit("job-status", &snapshot);
            }
            pid
        };

        match pid {
            Some(pid) => send_signal(pid, "STOP"),
            None => Err("No active process PID found for job".to_string()),
        }
    }

    pub async fn resume_job(&self, app: &AppHandle, job_id: &str) -> Result<(), String> {
        let pid = {
            let mut state = self.inner.lock().await;
            let pid = state.pids.get(job_id).copied();
            let job = state
                .jobs
                .get_mut(job_id)
                .ok_or_else(|| format!("Job not found: {job_id}"))?;
            if job.status != JobStatus::Paused {
                return Err("Only paused jobs can be resumed".to_string());
            }
            if pid.is_some() {
                job.status = JobStatus::Running;
                let snapshot = job.clone();
                let _ = app.emit("job-status", &snapshot);
            }
            pid
        };

        match pid {
            Some(pid) => send_signal(pid, "CONT"),
            None => Err("No active process PID found for job".to_string()),
        }
    }

    pub async fn cancel_job(&self, app: &AppHandle, job_id: &str) -> Result<(), String> {
        let (pid, output_path, snapshot) = {
            let mut state = self.inner.lock().await;
            state.cancelled.insert(job_id.to_string());
            let pid = state.pids.remove(job_id);
            let job = state
                .jobs
                .get_mut(job_id)
                .ok_or_else(|| format!("Job not found: {job_id}"))?;
            job.status = JobStatus::Cancelled;
            job.completed_at = Some(Utc::now().to_rfc3339());
            let output_path = job.output_path.clone();
            let snapshot = job.clone();
            (pid, output_path, snapshot)
        };

        if let Some(pid) = pid {
            // Ensure paused processes wake up to exit immediately.
            let _ = send_signal(pid, "CONT");
            let _ = send_signal(pid, "KILL");
        }

        let _ = tokio::fs::remove_file(&output_path).await;
        let _ = app.emit("job-status", &snapshot);
        Ok(())
    }

    pub async fn remove_job(&self, job_id: &str) -> Result<(), String> {
        let mut state = self.inner.lock().await;
        if let Some(job) = state.jobs.get(job_id) {
            if job.status == JobStatus::Running || job.status == JobStatus::Paused {
                return Err("Cannot remove an active job; cancel it first".to_string());
            }
        }
        state.jobs.remove(job_id);
        state.order.retain(|id| id != job_id);
        state.pids.remove(job_id);
        state.cancelled.remove(job_id);
        state.active_tasks.remove(job_id);
        Ok(())
    }

    async fn run_single_job(
        &self,
        app: AppHandle,
        caps: HardwareCaps,
        history: HistoryDb,
        job_id: String,
    ) {
        let sem = self.semaphore.read().await.clone();
        let _permit = match sem.acquire_owned().await {
            Ok(p) => p,
            Err(_) => {
                let mut state = self.inner.lock().await;
                state.active_tasks.remove(&job_id);
                return;
            }
        };

        // Re-check cancellation before spawning FFmpeg.
        let (job_snapshot, ffmpeg_bin) = {
            let mut state = self.inner.lock().await;
            if state.cancelled.contains(&job_id) {
                state.active_tasks.remove(&job_id);
                return;
            }
            let Some(ffmpeg_bin) = caps.ffmpeg_path.clone() else {
                if let Some(job) = state.jobs.get_mut(&job_id) {
                    job.status = JobStatus::Failed;
                    job.error = Some("FFmpeg binary not found".to_string());
                    job.completed_at = Some(Utc::now().to_rfc3339());
                    let _ = app.emit("job-status", job.clone());
                }
                state.active_tasks.remove(&job_id);
                return;
            };
            let Some(job) = state.jobs.get_mut(&job_id) else {
                state.active_tasks.remove(&job_id);
                return;
            };
            job.status = JobStatus::Running;
            job.started_at = Some(Utc::now().to_rfc3339());
            let snap = job.clone();
            let _ = app.emit("job-status", &snap);
            (snap, ffmpeg_bin)
        };

        if let Some(parent) = Path::new(&job_snapshot.output_path).parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }

        let started = Instant::now();
        let mut child = match Command::new(&ffmpeg_bin)
            .args(&job_snapshot.analysis.ffmpeg_args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                self.finish_failed(&app, &job_id, format!("Failed to start FFmpeg: {e}"))
                    .await;
                return;
            }
        };

        if let Some(pid) = child.id() {
            let mut state = self.inner.lock().await;
            state.pids.insert(job_id.clone(), pid);
        }

        let total_duration = job_snapshot.analysis.effective_duration_sec.max(0.1);
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        // Drain stderr concurrently to prevent pipe deadlocks and capture error context.
        let stderr_handle = tokio::spawn(async move {
            let mut buf = String::new();
            if let Some(mut s) = stderr {
                let _ = s.read_to_string(&mut buf).await;
            }
            buf
        });

        let mut current_out_sec = 0.0_f64;
        let mut current_size = 0_u64;
        let mut current_speed = "0x".to_string();

        if let Some(stdout) = stdout {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some((key, val)) = line.split_once('=') {
                    match key.trim() {
                        "out_time_us" => {
                            if let Ok(us) = val.trim().parse::<f64>() {
                                current_out_sec = (us / 1_000_000.0).max(0.0);
                            }
                        }
                        "out_time_ms" => {
                            if let Ok(us) = val.trim().parse::<f64>() {
                                // FFmpeg emits microseconds even under out_time_ms key.
                                current_out_sec = (us / 1_000_000.0).max(0.0);
                            }
                        }
                        "total_size" => {
                            if let Ok(bytes) = val.trim().parse::<u64>() {
                                current_size = bytes;
                            }
                        }
                        "speed" => {
                            current_speed = val.trim().to_string();
                        }
                        "progress" => {
                            let percent = ((current_out_sec / total_duration) * 100.0)
                                .clamp(0.0, 99.9);
                            let eta_sec = parse_speed_multiplier(&current_speed).and_then(|mult| {
                                if mult > 0.01 {
                                    Some(((total_duration - current_out_sec).max(0.0)) / mult)
                                } else {
                                    None
                                }
                            });

                            let event = JobProgressEvent {
                                job_id: job_id.clone(),
                                percent,
                                out_time_sec: current_out_sec,
                                total_duration_sec: total_duration,
                                speed: current_speed.clone(),
                                size_bytes: current_size,
                                eta_sec,
                            };

                            {
                                let mut state = self.inner.lock().await;
                                if let Some(job) = state.jobs.get_mut(&job_id) {
                                    job.progress_pct = percent;
                                    job.speed = Some(current_speed.clone());
                                    job.eta_sec = eta_sec;
                                    job.output_bytes = Some(current_size);
                                }
                            }

                            let _ = app.emit("job-progress", &event);
                        }
                        _ => {}
                    }
                }
            }
        }

        let wait_result = child.wait().await;
        let stderr_text = stderr_handle.await.unwrap_or_default();

        // Clean up PID tracking.
        let was_cancelled = {
            let mut state = self.inner.lock().await;
            state.pids.remove(&job_id);
            state.cancelled.contains(&job_id)
        };

        if was_cancelled {
            let _ = tokio::fs::remove_file(&job_snapshot.output_path).await;
            let mut state = self.inner.lock().await;
            state.active_tasks.remove(&job_id);
            return;
        }

        let status = match wait_result {
            Ok(s) => s,
            Err(e) => {
                self.finish_failed(&app, &job_id, format!("FFmpeg wait error: {e}"))
                    .await;
                return;
            }
        };

        if !status.success() {
            let _ = tokio::fs::remove_file(&job_snapshot.output_path).await;
            let tail: String = stderr_text
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            let msg = if tail.trim().is_empty() {
                format!("FFmpeg exited with status {status}")
            } else {
                format!("FFmpeg failed: {tail}")
            };
            self.finish_failed(&app, &job_id, msg).await;
            return;
        }

        // Verify output exists and is non-empty.
        let output_meta = match tokio::fs::metadata(&job_snapshot.output_path).await {
            Ok(m) if m.len() > 0 => m,
            _ => {
                self.finish_failed(
                    &app,
                    &job_id,
                    "Output file is missing or empty after encode".to_string(),
                )
                .await;
                return;
            }
        };

        let compressed_bytes = output_meta.len();
        let mut deleted_original = false;

        // Verified opt-in original file deletion.
        if job_snapshot
            .options
            .delete_original_after_verify
            .unwrap_or(false)
        {
            if verify_output_with_ffprobe(&caps, &job_snapshot.output_path) {
                if tokio::fs::remove_file(&job_snapshot.media.path)
                    .await
                    .is_ok()
                {
                    deleted_original = true;
                }
            }
        }

        let elapsed_sec = started.elapsed().as_secs_f64();
        let saved_bytes = job_snapshot.media.size_bytes as i64 - compressed_bytes as i64;
        let reduction_pct = if job_snapshot.media.size_bytes > 0 {
            (saved_bytes as f64 / job_snapshot.media.size_bytes as f64) * 100.0
        } else {
            0.0
        };
        let completed_at = Utc::now().to_rfc3339();

        let history_record = HistoryRecord {
            id: job_id.clone(),
            input_path: job_snapshot.media.path.clone(),
            output_path: job_snapshot.output_path.clone(),
            file_name: job_snapshot.media.file_name.clone(),
            original_bytes: job_snapshot.media.size_bytes,
            compressed_bytes,
            saved_bytes,
            reduction_pct,
            codec: job_snapshot.options.codec.as_str().to_string(),
            profile: job_snapshot.options.profile.as_str().to_string(),
            encoder: job_snapshot.analysis.encoder.clone(),
            duration_sec: job_snapshot.analysis.effective_duration_sec,
            elapsed_sec,
            completed_at: completed_at.clone(),
            deleted_original,
        };
        let _ = history.insert_record(&history_record);

        let completed_snapshot = {
            let mut state = self.inner.lock().await;
            state.active_tasks.remove(&job_id);
            let Some(job) = state.jobs.get_mut(&job_id) else {
                return;
            };
            job.status = JobStatus::Completed;
            job.progress_pct = 100.0;
            job.eta_sec = Some(0.0);
            job.output_bytes = Some(compressed_bytes);
            job.completed_at = Some(completed_at);
            job.deleted_original = deleted_original;
            job.clone()
        };

        let _ = app.emit(
            "job-progress",
            &JobProgressEvent {
                job_id: job_id.clone(),
                percent: 100.0,
                out_time_sec: total_duration,
                total_duration_sec: total_duration,
                speed: current_speed,
                size_bytes: compressed_bytes,
                eta_sec: Some(0.0),
            },
        );
        let _ = app.emit("job-status", &completed_snapshot);

        // Send completion notification (best-effort across desktop & mobile).
        let saved_mb = (saved_bytes as f64) / (1024.0 * 1024.0);
        let notif_body = if saved_bytes >= 0 {
            format!(
                "{} finished — saved {:.1} MB ({:.0}%)",
                completed_snapshot.media.file_name, saved_mb, reduction_pct
            )
        } else {
            format!("{} finished compressing", completed_snapshot.media.file_name)
        };
        let _ = app
            .notification()
            .builder()
            .title("VidSize Complete")
            .body(notif_body)
            .show();
    }

    async fn finish_failed(&self, app: &AppHandle, job_id: &str, message: String) {
        let mut state = self.inner.lock().await;
        state.active_tasks.remove(job_id);
        if let Some(job) = state.jobs.get_mut(job_id) {
            job.status = JobStatus::Failed;
            job.error = Some(message);
            job.completed_at = Some(Utc::now().to_rfc3339());
            let _ = app.emit("job-status", job.clone());
        }
    }
}

fn verify_output_with_ffprobe(caps: &HardwareCaps, output_path: &str) -> bool {
    let Some(ffprobe) = caps.ffprobe_path.as_deref() else {
        return false;
    };
    hardware::probe_file(ffprobe, output_path)
        .map(|info| info.width > 0 && info.height > 0 && info.size_bytes > 0)
        .unwrap_or(false)
}

fn parse_speed_multiplier(speed: &str) -> Option<f64> {
    let cleaned = speed.trim().trim_end_matches('x').trim();
    if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("n/a") {
        return None;
    }
    cleaned.parse::<f64>().ok()
}

#[cfg(unix)]
fn send_signal(pid: u32, signal: &str) -> Result<(), String> {
    let arg = format!("-{signal}");
    let status = std::process::Command::new("kill")
        .args([&arg, &pid.to_string()])
        .status()
        .map_err(|e| format!("Failed to send {signal} signal to pid {pid}: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("kill {arg} {pid} exited with {status}"))
    }
}

#[cfg(not(unix))]
fn send_signal(_pid: u32, signal: &str) -> Result<(), String> {
    Err(format!(
        "Process signal '{signal}' is only supported on Unix platforms"
    ))
}

/// Extracts an original frame and a fast compressed sample frame as base64 data URLs
/// for the Before/After comparison slider.
pub async fn extract_preview_frames(
    caps: &HardwareCaps,
    input_path: &str,
    opts: &JobOptions,
    timestamp_sec: f64,
    job_id: Option<String>,
) -> Result<PreviewFrames, String> {
    let ffmpeg = caps
        .ffmpeg_path
        .as_deref()
        .ok_or_else(|| "FFmpeg binary not found".to_string())?;
    let ffprobe = caps
        .ffprobe_path
        .as_deref()
        .ok_or_else(|| "ffprobe binary not found".to_string())?;

    let media = hardware::probe_file(ffprobe, input_path)?;
    let safe_ts = timestamp_sec.clamp(0.0, (media.duration_sec - 0.5).max(0.0));
    let analysis = analyze_job_plan(&media, opts, caps, None);

    let temp_dir = std::env::temp_dir().join("vidsize_previews");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| format!("Failed to create preview temp dir: {e}"))?;

    let token = Uuid::new_v4().to_string();
    let orig_jpg: PathBuf = temp_dir.join(format!("{token}_orig.jpg"));
    let sample_mp4: PathBuf = temp_dir.join(format!("{token}_sample.mp4"));
    let comp_jpg: PathBuf = temp_dir.join(format!("{token}_comp.jpg"));

    // 1. Extract original frame (scaled down to max 1280px wide for fast IPC transfer).
    let orig_status = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-ss",
            &format!("{safe_ts:.3}"),
            "-i",
            input_path,
            "-frames:v",
            "1",
            "-vf",
            "scale='min(1280,iw)':-2",
            "-q:v",
            "3",
            orig_jpg.to_str().unwrap_or_default(),
        ])
        .status()
        .await
        .map_err(|e| format!("Failed to extract original preview frame: {e}"))?;

    if !orig_status.success() {
        cleanup_temp(&[&orig_jpg, &sample_mp4, &comp_jpg]).await;
        return Err("FFmpeg failed to extract original preview frame".to_string());
    }

    // 2. Encode a fast 1.5s sample clip using target bitrate & encoder.
    let (encoder, _) = choose_encoder(opts.codec, caps);
    let video_kbps = (analysis.target_video_bitrate_bps / 1000).max(120);
    let preview_encoder = if encoder == "hevc_vaapi" {
        "libx265"
    } else {
        encoder
    };
    let mut sample_args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-y".to_string(),
        "-ss".to_string(),
        format!("{safe_ts:.3}"),
        "-i".to_string(),
        input_path.to_string(),
        "-t".to_string(),
        "1.5".to_string(),
        "-an".to_string(),
        "-c:v".to_string(),
        preview_encoder.to_string(),
        "-b:v".to_string(),
        format!("{video_kbps}k"),
    ];
    if preview_encoder == "libx265" || preview_encoder == "libx264" {
        sample_args.extend(["-preset".to_string(), "ultrafast".to_string()]);
    }
    sample_args.push(sample_mp4.to_string_lossy().to_string());

    let sample_status = Command::new(ffmpeg)
        .args(&sample_args)
        .status()
        .await
        .map_err(|e| format!("Failed to encode sample preview clip: {e}"))?;

    if !sample_status.success() {
        cleanup_temp(&[&orig_jpg, &sample_mp4, &comp_jpg]).await;
        return Err("FFmpeg failed to encode sample preview clip".to_string());
    }

    // 3. Extract compressed frame from the encoded sample clip.
    let comp_status = Command::new(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            sample_mp4.to_str().unwrap_or_default(),
            "-frames:v",
            "1",
            "-vf",
            "scale='min(1280,iw)':-2",
            "-q:v",
            "3",
            comp_jpg.to_str().unwrap_or_default(),
        ])
        .status()
        .await
        .map_err(|e| format!("Failed to extract compressed preview frame: {e}"))?;

    if !comp_status.success() {
        cleanup_temp(&[&orig_jpg, &sample_mp4, &comp_jpg]).await;
        return Err("FFmpeg failed to extract compressed preview frame".to_string());
    }

    let orig_bytes = tokio::fs::read(&orig_jpg)
        .await
        .map_err(|e| format!("Failed to read original preview frame: {e}"))?;
    let comp_bytes = tokio::fs::read(&comp_jpg)
        .await
        .map_err(|e| format!("Failed to read compressed preview frame: {e}"))?;

    cleanup_temp(&[&orig_jpg, &sample_mp4, &comp_jpg]).await;

    let original_data_url = format!("data:image/jpeg;base64,{}", STANDARD.encode(&orig_bytes));
    let compressed_data_url = format!("data:image/jpeg;base64,{}", STANDARD.encode(&comp_bytes));

    Ok(PreviewFrames {
        job_id,
        timestamp_sec: safe_ts,
        original_data_url,
        compressed_data_url,
        original_bytes: orig_bytes.len() as u64,
        compressed_bytes: comp_bytes.len() as u64,
    })
}

async fn cleanup_temp(paths: &[&PathBuf]) {
    for p in paths {
        let _ = tokio::fs::remove_file(p).await;
    }
}
