//! VidSize Tauri v2 desktop/mobile backend.

pub mod commands;
pub mod hardware;
pub mod history;
pub mod models;
pub mod runner;
pub mod updater;

use std::sync::Arc;

use tauri::Manager;
use tokio::sync::RwLock;

use crate::history::HistoryDb;
use crate::models::HardwareCaps;
use crate::runner::JobManager;

pub struct AppState {
    pub caps: Arc<RwLock<HardwareCaps>>,
    pub history: HistoryDb,
    pub runner: JobManager,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .try_init();

    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_android_encoder::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_shell::init());
    }

    builder
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("vidsize"));
            let history = HistoryDb::open(&app_data_dir)
                .map_err(|e| std::io::Error::other(e))?;
            let settings = history.get_settings().unwrap_or_default();
            let caps = hardware::detect_hardware_caps();
            let runner = JobManager::new(settings.concurrency);

            app.manage(AppState {
                caps: Arc::new(RwLock::new(caps)),
                history,
                runner,
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_hardware_caps,
            commands::probe_files,
            commands::analyze_job,
            commands::enqueue_jobs,
            commands::start_queue,
            commands::pause_job,
            commands::resume_job,
            commands::cancel_job,
            commands::remove_job,
            commands::generate_preview_frames,
            commands::get_history,
            commands::clear_history,
            commands::get_stats,
            commands::get_settings,
            commands::save_settings,
            commands::open_path_in_explorer,
            commands::check_updates,
            commands::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VidSize");
}
