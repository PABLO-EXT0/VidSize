//! Tauri command handlers exposed to the frontend.

use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::hardware;
use crate::models::{
    analyze_job_plan, AppSettings, EnqueueJobRequest, HardwareCaps, HistoryRecord, JobAnalysis,
    JobOptions, JobRecord, LifetimeStats, MediaInfo, PreviewFrames, UpdateInfo,
};
use crate::runner;
use crate::updater;
use crate::AppState;

#[tauri::command]
pub async fn get_hardware_caps(state: State<'_, AppState>) -> Result<HardwareCaps, String> {
    let caps = state.caps.read().await.clone();
    Ok(caps)
}

#[tauri::command]
pub async fn probe_files(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<MediaInfo>, String> {
    let caps = state.caps.read().await.clone();
    let ffprobe = caps
        .ffprobe_path
        .ok_or_else(|| "ffprobe binary not found".to_string())?;

    let mut results = Vec::with_capacity(paths.len());
    for path in paths {
        let ffprobe_clone = ffprobe.clone();
        let info = tokio::task::spawn_blocking(move || hardware::probe_file(&ffprobe_clone, &path))
            .await
            .map_err(|e| format!("Probe task panicked: {e}"))??;
        results.push(info);
    }

    Ok(results)
}

#[tauri::command]
pub async fn analyze_job(
    state: State<'_, AppState>,
    media: MediaInfo,
    options: JobOptions,
) -> Result<JobAnalysis, String> {
    let caps = state.caps.read().await.clone();
    let default_output_dir = state
        .history
        .get_settings()
        .ok()
        .and_then(|s| s.output_dir);
    Ok(analyze_job_plan(
        &media,
        &options,
        &caps,
        default_output_dir.as_deref(),
    ))
}

#[tauri::command]
pub async fn enqueue_jobs(
    app: AppHandle,
    state: State<'_, AppState>,
    jobs: Vec<EnqueueJobRequest>,
) -> Result<Vec<JobRecord>, String> {
    let caps = state.caps.read().await.clone();
    let default_output_dir = state
        .history
        .get_settings()
        .ok()
        .and_then(|s| s.output_dir);
    state
        .runner
        .enqueue_jobs(&app, &caps, default_output_dir.as_deref(), jobs)
        .await
}

#[tauri::command]
pub async fn start_queue(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    let caps = state.caps.read().await.clone();
    let history = state.history.clone();
    Ok(state.runner.start_queue(app, caps, history).await)
}

#[tauri::command]
pub async fn pause_job(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    state.runner.pause_job(&app, &job_id).await
}

#[tauri::command]
pub async fn resume_job(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    state.runner.resume_job(&app, &job_id).await
}

#[tauri::command]
pub async fn cancel_job(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    state.runner.cancel_job(&app, &job_id).await
}

#[tauri::command]
pub async fn remove_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.runner.remove_job(&job_id).await
}

#[tauri::command]
pub async fn generate_preview_frames(
    state: State<'_, AppState>,
    input_path: String,
    options: JobOptions,
    timestamp_sec: f64,
    job_id: Option<String>,
) -> Result<PreviewFrames, String> {
    let caps = state.caps.read().await.clone();
    runner::extract_preview_frames(&caps, &input_path, &options, timestamp_sec, job_id).await
}

#[tauri::command]
pub async fn get_history(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<HistoryRecord>, String> {
    state.history.get_history(limit.unwrap_or(200))
}

#[tauri::command]
pub async fn clear_history(state: State<'_, AppState>) -> Result<(), String> {
    state.history.clear_history()
}

#[tauri::command]
pub async fn get_stats(state: State<'_, AppState>) -> Result<LifetimeStats, String> {
    state.history.get_stats()
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state.history.get_settings()
}

#[tauri::command]
pub async fn save_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), String> {
    state.history.save_settings(&settings)?;
    state.runner.set_concurrency(settings.concurrency).await;
    Ok(())
}

#[tauri::command]
pub async fn open_path_in_explorer(app: AppHandle, path: String) -> Result<(), String> {
    let target = std::path::Path::new(&path);
    if !target.exists() {
        return Err(format!("Path does not exist: {path}"));
    }

    if target.is_file() {
        app.opener()
            .reveal_item_in_dir(target)
            .map_err(|e| format!("Failed to reveal file in explorer: {e}"))
    } else {
        app.opener()
            .open_path(path, None::<&str>)
            .map_err(|e| format!("Failed to open directory: {e}"))
    }
}

#[tauri::command]
pub async fn check_updates() -> Result<UpdateInfo, String> {
    updater::check_for_updates(None).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<String, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri_plugin_updater::UpdaterExt;
        let updater = app
            .updater()
            .map_err(|e| format!("Updater plugin unavailable: {e}"))?;
        let update = updater
            .check()
            .await
            .map_err(|e| format!("Failed to check for updates: {e}"))?;
        if let Some(update) = update {
            let mut downloaded = 0_usize;
            update
                .download_and_install(
                    |chunk_len, _content_len| {
                        downloaded += chunk_len;
                    },
                    || {},
                )
                .await
                .map_err(|e| format!("Failed to download/install update: {e}"))?;
            Ok(format!(
                "Update {} installed ({} bytes). Restart VidSize to apply.",
                update.version, downloaded
            ))
        } else {
            Ok("Already on the latest version.".to_string())
        }
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = app;
        Err("In-app auto-install is handled via the Android APK download link.".to_string())
    }
}
