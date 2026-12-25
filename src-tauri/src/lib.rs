//! VidSize: the app around the queue.

pub mod commands;
pub mod engine;
pub mod ffmpeg;
pub mod folder;
pub mod handoff;
pub mod history;
pub mod models;
pub mod mover;
pub mod process;
pub mod runner;
pub mod updater;

#[cfg(target_os = "android")]
mod android;

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Semaphore;

use crate::engine::Engine;
use crate::history::HistoryDb;
use crate::models::{JobProgressEvent, JobStatusEvent};
use crate::runner::{Events, Runner};

pub struct AppState {
    pub engine: Arc<dyn Engine>,
    pub history: HistoryDb,
    pub runner: Runner,
    /// Pictures for the interface are made two at a time, so a long queue of
    /// thumbnails does not slow down the encoding.
    pub pictures: Semaphore,
    /// Comparisons being made, by the name the interface gave each.
    previews: std::sync::Mutex<std::collections::HashMap<String, Arc<engine::Control>>>,
    pub watch: Arc<folder::Watch>,
    /// Videos VidSize was started with, until the interface takes them. Phones hold theirs in the plugin.
    pub shared: std::sync::Mutex<Vec<String>>,
}

impl AppState {
    fn previews(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, Arc<engine::Control>>> {
        self.previews.lock().unwrap_or_else(|e| e.into_inner())
    }
}

struct AppEvents(AppHandle);

impl Events for AppEvents {
    fn status(&self, event: JobStatusEvent) {
        let _ = self.0.emit("job-status", event);
    }

    fn progress(&self, event: JobProgressEvent) {
        let _ = self.0.emit("job-progress", event);
    }

    fn all_done(&self, finished: usize, failed: usize, saved_bytes: i64) {
        let watching = self.0.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
        if watching {
            return;
        }
        let notice = self.0.notification().builder().title("VidSize").body(done_message(finished, failed, saved_bytes));
        // Without a name Android shows a plain "i". This one lives in the Android plugin's resources.
        #[cfg(target_os = "android")]
        let notice = notice.icon("ic_stat_vidsize");
        let _ = notice.show();
    }

    fn busy(&self, _busy: bool) {
        #[cfg(target_os = "android")]
        android::keep_awake(&self.0, _busy);
    }
}

fn done_message(finished: usize, failed: usize, saved_bytes: i64) -> String {
    let videos = |n: usize| if n == 1 { "1 video".to_string() } else { format!("{n} videos") };
    let mb = saved_bytes.max(0) as f64 / 1024.0 / 1024.0;
    let saved = if mb >= 1024.0 { format!("{:.2} GB", mb / 1024.0) } else { format!("{mb:.0} MB") };
    match (finished, failed) {
        (0, f) => format!("{} could not be shrunk", videos(f)),
        (n, 0) => format!("{} done, {saved} back", videos(n)),
        (n, f) => format!("{} done, {saved} back. {} could not be shrunk", videos(n), videos(f)),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt().with_max_level(tracing::Level::INFO).try_init();

    let builder = tauri::Builder::default();
    // First, so a second start ends before it opens anything of its own.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        if let Some(state) = app.try_state::<AppState>() {
            state.shared.lock().unwrap().extend(handoff::files(args, std::path::Path::new(&cwd)));
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        let _ = app.emit("shared", ());
    }));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_android_encoder::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let history = HistoryDb::open_or_reset(&data_dir).map_err(std::io::Error::other)?;
            let settings = history.get_settings().unwrap_or_default();
            #[cfg(target_os = "android")]
            let engine: Arc<dyn Engine> = Arc::new(android::AndroidEngine::new(app.handle().clone()));
            #[cfg(not(target_os = "android"))]
            let engine: Arc<dyn Engine> = Arc::new(ffmpeg::FfmpegEngine::default());

            // Testing the graphics card takes a second or two, so start before anyone asks.
            let early = engine.clone();
            tauri::async_runtime::spawn(async move { early.caps().await });

            let events = Arc::new(AppEvents(app.handle().clone()));
            let runner = Runner::new(engine.clone(), events, history.clone(), settings.concurrency);
            #[cfg(desktop)]
            if let Err(e) = app.path().data_dir().map_err(std::io::Error::other).and_then(|d| handoff::announce(&d)) {
                tracing::warn!("other apps will not find VidSize: {e}");
            }
            #[cfg(desktop)]
            let shared = {
                let args = std::env::args_os().map(|a| a.to_string_lossy().into_owned());
                handoff::files(args, &std::env::current_dir().unwrap_or_default())
            };
            #[cfg(mobile)]
            let shared = Vec::new();
            app.manage(AppState {
                engine,
                history,
                runner,
                pictures: Semaphore::new(2),
                watch: Default::default(),
                previews: Default::default(),
                shared: std::sync::Mutex::new(shared),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_hardware_caps,
            commands::probe_files,
            commands::get_frames,
            commands::get_footage,
            commands::get_preview,
            commands::cancel_preview,
            commands::enqueue_jobs,
            commands::pause_job,
            commands::resume_job,
            commands::pause_all_jobs,
            commands::resume_all_jobs,
            commands::cancel_job,
            commands::delete_original,
            commands::get_history,
            commands::clear_history,
            commands::get_stats,
            commands::get_settings,
            commands::save_settings,
            commands::show_file,
            commands::check_updates,
            commands::install_update,
            commands::scan_folder,
            commands::set_done_with,
            commands::move_to_output,
            commands::take_shared,
            commands::send_videos,
            commands::get_app,
        ])
        .build(tauri::generate_context!())
        .expect("VidSize could not start")
        .run(|app, event| {
            // Leave no encoder running and no half-made file behind.
            if let tauri::RunEvent::Exit = event {
                let runner = app.state::<AppState>().runner.clone();
                tauri::async_runtime::block_on(runner.shut_down());
            }
        });
}
