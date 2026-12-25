//! What the interface can ask for.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::sync::Semaphore;
use vidsize_core::{JobOptions, MediaInfo};

use crate::models::{
    AppSettings, EnqueueRequest, FolderFile, FolderScan, Footage, HardwareCaps, HistoryRecord, LifetimeStats,
    PreviewClips, ProbeResult, UpdateInfo,
};
use crate::engine::{Control, CANCELLED};
use crate::{mover, updater, AppState};
#[cfg(not(target_os = "android"))]
use crate::handoff;
use tauri_plugin_android_encoder::SendVideosResponse;

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "mov", "mkv", "webm", "avi", "ts", "mts", "m2ts", "mpg", "mpeg", "wmv", "flv", "3gp", "ogv", "mxf", "vob",
];
const MAX_FOLDER_DEPTH: usize = 6;

#[tauri::command]
pub async fn get_hardware_caps(state: State<'_, AppState>) -> Result<HardwareCaps, String> {
    Ok(state.engine.caps().await)
}

/// Reads each path. Folders are searched for videos, and one bad file does not
/// hold up the rest.
#[tauri::command]
pub async fn probe_files(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<ProbeResult>, String> {
    let files = tauri::async_runtime::spawn_blocking(move || expand(paths)).await.map_err(|e| e.to_string())?;
    let at_once = Arc::new(Semaphore::new(4));
    let reads = files.into_iter().map(|path| {
        let (engine, at_once) = (state.engine.clone(), at_once.clone());
        async move {
            let _slot = at_once.acquire().await;
            match engine.probe(&path).await {
                Ok(media) => ProbeResult { path, media: Some(media), error: None },
                Err(error) => ProbeResult { path, media: None, error: Some(error) },
            }
        }
    });
    Ok(futures_util::future::join_all(reads).await)
}

/// What is in the watched folder that VidSize has not finished with.
#[tauri::command]
pub async fn scan_folder(state: State<'_, AppState>, folder: String) -> Result<FolderScan, String> {
    let done = state.history.done_with()?;
    let watch = state.watch.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::read_dir(&folder).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("The folder {folder} is gone. Choose a new one with the folder button."),
            _ => format!("The folder {folder} could not be opened: {e}"),
        })?;
        let mut found = Vec::new();
        search(Path::new(&folder), 0, &mut found);
        found.sort();
        Ok(watch.scan(found, |path, size| done.contains(&(path.to_string(), size)), Instant::now()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// These were removed or shrunk, and are not to be offered from the folder again.
#[tauri::command]
pub async fn set_done_with(state: State<'_, AppState>, files: Vec<FolderFile>) -> Result<(), String> {
    let files: Vec<_> = files.into_iter().map(|f| (f.path, f.size)).collect();
    state.history.set_done_with(&files)
}

/// Moves a video that is not being shrunk, as it is, into the "Save to" folder,
/// and returns its new path. The watched folder does not offer it again there.
#[tauri::command]
pub async fn move_to_output(state: State<'_, AppState>, path: String, size: u64) -> Result<String, String> {
    let folder = state.history.get_settings()?.output_dir.ok_or("Choose a folder under Save to in Settings first.")?;
    let history = state.history.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let moved = mover::move_into(Path::new(&path), Path::new(&folder), size, |to| {
            if let Err(e) = history.set_done_with(&[(to.to_string_lossy().into_owned(), size)]) {
                tracing::warn!("{e}");
            }
        })?;
        Ok(moved.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn expand(paths: Vec<String>) -> Vec<String> {
    let mut files = Vec::new();
    for path in paths {
        if Path::new(&path).is_dir() {
            let mut found = Vec::new();
            search(Path::new(&path), 0, &mut found);
            found.sort();
            files.extend(found.into_iter().map(|p| p.to_string_lossy().into_owned()));
        } else {
            files.push(path);
        }
    }
    files
}

pub fn is_video(path: &Path) -> bool {
    path.extension().is_some_and(|e| VIDEO_EXTENSIONS.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

fn search(dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        // Links are skipped so a loop cannot trap the search.
        let Ok(kind) = entry.file_type() else { continue };
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if kind.is_dir() && depth < MAX_FOLDER_DEPTH {
            search(&path, depth + 1, found);
        } else if kind.is_file() && is_video(&path) {
            found.push(path);
        }
    }
}

#[tauri::command]
pub async fn get_frames(
    state: State<'_, AppState>,
    media: MediaInfo,
    at: Vec<f64>,
    height: u32,
) -> Result<Vec<String>, String> {
    let _slot = state.pictures.acquire().await;
    state.engine.frames(&media, &at, height.clamp(60, 1080)).await
}

/// A few moving seconds of a video, for the water to be made of.
#[tauri::command]
pub async fn get_footage(
    state: State<'_, AppState>,
    media: MediaInfo,
    from: f64,
    height: u32,
) -> Result<Footage, String> {
    let _slot = state.pictures.acquire().await;
    state.engine.footage(&media, from, height.clamp(60, 1080)).await
}

/// `ticket` names this comparison, so that it can be called off.
#[tauri::command]
pub async fn get_preview(
    state: State<'_, AppState>,
    media: MediaInfo,
    options: JobOptions,
    at: f64,
    ticket: String,
    on_progress: Channel<f64>,
) -> Result<PreviewClips, String> {
    let control = Arc::new(Control::default());
    state.previews().insert(ticket.clone(), control.clone());
    let _slot = state.pictures.acquire().await;
    let report = |done: f64, _: Option<f64>| {
        let _ = on_progress.send(done);
    };
    let made = if control.is_cancelled() {
        Err(CANCELLED.to_string())
    } else {
        state.engine.preview(&media, &options, at, &control, &report).await
    };
    state.previews().remove(&ticket);
    made
}

#[tauri::command]
pub async fn cancel_preview(state: State<'_, AppState>, ticket: String) -> Result<(), String> {
    if let Some(control) = state.previews().get(&ticket) {
        control.cancel();
    }
    Ok(())
}

/// Adds jobs to the queue, which starts on its own.
#[tauri::command]
pub async fn enqueue_jobs(state: State<'_, AppState>, jobs: Vec<EnqueueRequest>) -> Result<(), String> {
    state.runner.enqueue(jobs);
    Ok(())
}

#[tauri::command]
pub async fn pause_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.runner.pause(&job_id, true)
}

#[tauri::command]
pub async fn resume_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.runner.pause(&job_id, false)
}

#[tauri::command]
pub async fn pause_all_jobs(state: State<'_, AppState>) -> Result<(), String> {
    let freeze = state.engine.caps().await.can_pause;
    state.runner.hold_all(freeze)
}

#[tauri::command]
pub async fn resume_all_jobs(state: State<'_, AppState>) -> Result<(), String> {
    state.runner.resume_all()
}

#[tauri::command]
pub async fn cancel_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.runner.cancel(&job_id);
    Ok(())
}

/// Deletes a finished job's original, after the person has confirmed the copy.
#[tauri::command]
pub async fn delete_original(state: State<'_, AppState>, job_id: String) -> Result<bool, String> {
    state.runner.delete_original(&job_id).await
}

#[tauri::command]
pub async fn get_history(state: State<'_, AppState>, limit: Option<usize>) -> Result<Vec<HistoryRecord>, String> {
    state.history.get_history(limit.unwrap_or(500))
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
pub async fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<(), String> {
    state.history.save_settings(&settings)?;
    state.runner.set_limit(settings.concurrency);
    Ok(())
}

/// Shows a finished file in the file manager, or plays it on a phone.
#[tauri::command]
pub async fn show_file(app: AppHandle, path: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_encoder::{AndroidEncoderExt, OpenVideoRequest};
        app.android_encoder().open_video(OpenVideoRequest { uri: path }).await.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_opener::OpenerExt;
        if !Path::new(&path).exists() {
            return Err("The file is no longer there. It may have been moved or deleted.".into());
        }
        app.opener().reveal_item_in_dir(&path).map_err(|e| format!("The folder could not be opened: {e}"))
    }
}

/// An AppImage and the Windows version replace themselves. A package from a
/// software manager must be updated by it.
fn can_install_updates() -> bool {
    !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some()
}

/// Videos another app sent to VidSize, each handed over once.
#[tauri::command]
pub async fn take_shared(app: AppHandle) -> Result<Vec<String>, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_encoder::AndroidEncoderExt;
        Ok(app.android_encoder().take_shared().await.map_err(|e| e.to_string())?.paths)
    }
    #[cfg(not(target_os = "android"))]
    {
        use tauri::Manager;
        Ok(std::mem::take(&mut *app.state::<AppState>().shared.lock().unwrap()))
    }
}

/// Hands videos to Boxcar or Sleeve. Sleeve is only on phones.
#[tauri::command]
pub async fn send_videos(app: AppHandle, to: String, paths: Vec<String>) -> Result<SendVideosResponse, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_encoder::{AndroidEncoderExt, SendVideosRequest};
        let request = SendVideosRequest { app: to, paths };
        app.android_encoder().send_videos(request).await.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        use tauri::Manager;
        if to != "boxcar" {
            return Err("Sleeve is only on phones.".into());
        }
        let data = app.path().data_dir().map_err(|e| e.to_string())?;
        let (there, gone): (Vec<_>, Vec<_>) = paths.into_iter().partition(|p| Path::new(p).is_file());
        let mut answer = SendVideosResponse { installed: true, sent: 0, gone: gone.len() as u32 };
        if there.is_empty() {
            return Ok(answer);
        }
        let Some(program) = handoff::find(&data, &to) else {
            answer.installed = false;
            return Ok(answer);
        };
        handoff::start(&program, &there).map_err(|e| format!("Boxcar did not start: {e}"))?;
        answer.sent = there.len() as u32;
        Ok(answer)
    }
}

/// Where to get an app that is not installed: Orbit, or else its download page.
#[tauri::command]
pub async fn get_app(app: AppHandle, name: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let page = match name.as_str() {
        "boxcar" => "https://vortexmc.space/boxcar/",
        _ => "https://github.com/PABLO-EXT0/Sleeve/releases",
    };
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_encoder::AndroidEncoderExt;
        if app.android_encoder().open_orbit().await.map_err(|e| e.to_string())?.opened {
            return Ok(());
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        use tauri::Manager;
        let data = app.path().data_dir().map_err(|e| e.to_string())?;
        if let Some(orbit) = handoff::find(&data, "orbit") {
            return handoff::start(&orbit, &[]).map_err(|e| format!("Orbit did not start: {e}"));
        }
    }
    app.opener().open_url(page, None::<&str>).map_err(|e| format!("The page could not be opened: {e}"))
}

#[tauri::command]
pub async fn check_updates(app: AppHandle) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    updater::compare(&updater::fetch_manifest().await?, &current, &updater::platform_key(), can_install_updates())
}

/// Installs the newest version and restarts into it. Refuses while videos are being shrunk.
#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.runner.is_busy() {
        return Err("Videos are still being shrunk. Update when they are done.".into());
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_updater::UpdaterExt;
        let failed = |e: tauri_plugin_updater::Error| format!("The update could not be installed: {e}");
        let update = app.updater().map_err(failed)?.check().await.map_err(failed)?;
        let update = update.ok_or("You already have the newest version")?;
        update.download_and_install(|_, _| {}, || {}).await.map_err(failed)?;
        // The new start must not take the old one for the app that is already open.
        tauri_plugin_single_instance::destroy(&app);
        app.restart();
    }
    #[cfg(mobile)]
    {
        use tauri::Manager;
        use tauri_plugin_android_encoder::{AndroidEncoderExt, InstallVerifiedApkRequest};
        let key = app.config().plugins.0.get("updater").and_then(|u| u.get("pubkey")).and_then(|k| k.as_str());
        let key = key.ok_or("This build has no release key")?.to_string();
        let manifest = updater::fetch_manifest().await?;
        let bytes = updater::download_verified(&manifest, &updater::platform_key(), &key).await?;
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let apk = dir.join("VidSize-update.apk");
        std::fs::write(&apk, bytes).map_err(|e| format!("The update could not be saved: {e}"))?;
        let request = InstallVerifiedApkRequest { apk_path: apk.to_string_lossy().into_owned() };
        let answer = app.android_encoder().install_verified_apk(request).await.map_err(|e| e.to_string())?;
        if answer.launched { Ok(()) } else { Err(answer.message) }
    }
}
