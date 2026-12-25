//! Bundled SQLite persistence for compression history, lifetime stats, and app settings.

use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};

use crate::models::{AppSettings, HistoryRecord, LifetimeStats};

#[derive(Clone)]
pub struct HistoryDb {
    conn: Arc<Mutex<Connection>>,
}

impl HistoryDb {
    /// Opens the history, starting a fresh one if the file is damaged. The
    /// damaged file is kept beside it, and VidSize always starts.
    pub fn open_or_reset(app_data_dir: &Path) -> Result<Self, String> {
        Self::open(app_data_dir).or_else(|reason| {
            tracing::error!("history could not be opened, starting a new one: {reason}");
            let path = app_data_dir.join("vidsize.db");
            let _ = std::fs::rename(&path, app_data_dir.join("vidsize.damaged.db"));
            Self::open(app_data_dir)
                .or_else(|_| Self::set_up(Connection::open_in_memory().map_err(|e| e.to_string())?))
        })
    }

    /// Opens or initializes `vidsize.db` inside `app_data_dir`.
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(app_data_dir)
            .map_err(|e| format!("Failed to create app data directory: {e}"))?;

        let db_path = app_data_dir.join("vidsize.db");
        let conn = Connection::open(&db_path).map_err(|e| {
            format!(
                "Failed to open SQLite database at {}: {e}",
                db_path.display()
            )
        })?;
        Self::set_up(conn)
    }

    fn set_up(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS history (
                id TEXT PRIMARY KEY,
                input_path TEXT NOT NULL,
                output_path TEXT NOT NULL,
                file_name TEXT NOT NULL,
                original_bytes INTEGER NOT NULL,
                compressed_bytes INTEGER NOT NULL,
                saved_bytes INTEGER NOT NULL,
                reduction_pct REAL NOT NULL,
                codec TEXT NOT NULL,
                profile TEXT NOT NULL,
                encoder TEXT NOT NULL,
                duration_sec REAL NOT NULL,
                elapsed_sec REAL NOT NULL,
                completed_at TEXT NOT NULL,
                deleted_original INTEGER NOT NULL DEFAULT 0,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS done_with (
                path TEXT NOT NULL,
                bytes INTEGER NOT NULL,
                PRIMARY KEY (path, bytes)
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize database schema: {e}"))?;

        // Versions up to 0.1.6 did not store the picture size.
        for column in ["width", "height"] {
            let known = conn
                .prepare(&format!("SELECT {column} FROM history LIMIT 0"))
                .is_ok();
            if !known {
                conn.execute_batch(&format!(
                    "ALTER TABLE history ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"
                ))
                .map_err(|e| format!("Failed to update the history table: {e}"))?;
            }
        }

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn insert_record(&self, record: &HistoryRecord) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;

        conn.execute(
            "
            INSERT OR REPLACE INTO history (
                id, input_path, output_path, file_name,
                original_bytes, compressed_bytes, saved_bytes, reduction_pct,
                codec, profile, encoder, duration_sec, elapsed_sec,
                completed_at, deleted_original, width, height
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
            ",
            params![
                record.id,
                record.input_path,
                record.output_path,
                record.file_name,
                record.original_size_bytes as i64,
                record.compressed_size_bytes as i64,
                record.saved_bytes,
                record.reduction_pct,
                record.codec,
                record.profile,
                record.encoder,
                record.duration_sec,
                record.elapsed_sec,
                record.completed_at,
                record.deleted_original as i64,
                record.width,
                record.height,
            ],
        )
        .map_err(|e| format!("Failed to insert history record: {e}"))?;

        Ok(())
    }

    pub fn mark_original_deleted(&self, id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;
        conn.execute(
            "UPDATE history SET deleted_original = 1 WHERE id = ?1",
            params![id],
        )
        .map_err(|e| format!("Failed to update history record: {e}"))?;
        Ok(())
    }

    pub fn get_history(&self, limit: usize) -> Result<Vec<HistoryRecord>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;

        let mut stmt = conn
            .prepare(
                "
                SELECT
                    id, input_path, output_path, file_name,
                    original_bytes, compressed_bytes, saved_bytes, reduction_pct,
                    codec, profile, encoder, duration_sec, elapsed_sec,
                    completed_at, deleted_original, width, height
                FROM history
                ORDER BY completed_at DESC
                LIMIT ?1
                ",
            )
            .map_err(|e| format!("Failed to prepare history query: {e}"))?;

        let rows = stmt
            .query_map(params![limit.max(1) as i64], |row| {
                let original_bytes: i64 = row.get(4)?;
                let compressed_bytes: i64 = row.get(5)?;
                let deleted_original: i64 = row.get(14)?;
                Ok(HistoryRecord {
                    id: row.get(0)?,
                    input_path: row.get(1)?,
                    output_path: row.get(2)?,
                    file_name: row.get(3)?,
                    original_size_bytes: original_bytes.max(0) as u64,
                    compressed_size_bytes: compressed_bytes.max(0) as u64,
                    saved_bytes: row.get(6)?,
                    reduction_pct: row.get(7)?,
                    codec: row.get(8)?,
                    profile: row.get(9)?,
                    encoder: row.get(10)?,
                    duration_sec: row.get(11)?,
                    elapsed_sec: row.get(12)?,
                    completed_at: row.get(13)?,
                    deleted_original: deleted_original != 0,
                    width: row.get(15)?,
                    height: row.get(16)?,
                })
            })
            .map_err(|e| format!("Failed to query history: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("Failed to read history row: {e}"))?);
        }
        Ok(out)
    }

    /// Remembers videos that were removed or shrunk, so the folder does not offer them again.
    pub fn set_done_with(&self, files: &[(String, u64)]) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;
        for (path, bytes) in files {
            conn.execute(
                "INSERT OR IGNORE INTO done_with (path, bytes) VALUES (?1, ?2)",
                params![path, *bytes as i64],
            )
            .map_err(|e| format!("Failed to remember a video: {e}"))?;
        }
        Ok(())
    }

    pub fn done_with(&self) -> Result<std::collections::HashSet<(String, u64)>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;
        // The history counts too, for videos shrunk before this list existed.
        let mut query = conn
            .prepare("SELECT path, bytes FROM done_with UNION SELECT input_path, original_bytes FROM history")
            .map_err(|e| format!("Failed to read the remembered videos: {e}"))?;
        let rows = query
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?.max(0) as u64,
                ))
            })
            .map_err(|e| format!("Failed to read the remembered videos: {e}"))?;
        rows.collect::<Result<_, _>>()
            .map_err(|e| format!("Failed to read the remembered videos: {e}"))
    }

    pub fn clear_history(&self) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;
        conn.execute(
            "INSERT OR IGNORE INTO done_with SELECT input_path, original_bytes FROM history",
            [],
        )
        .map_err(|e| format!("Failed to clear history: {e}"))?;
        conn.execute("DELETE FROM history", [])
            .map_err(|e| format!("Failed to clear history: {e}"))?;
        Ok(())
    }

    pub fn get_stats(&self) -> Result<LifetimeStats, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;

        let stats = conn
            .query_row(
                "
                SELECT
                    COUNT(*),
                    COALESCE(SUM(saved_bytes), 0),
                    COALESCE(SUM(original_bytes), 0),
                    COALESCE(SUM(compressed_bytes), 0),
                    COALESCE(SUM(saved_bytes) * 100.0 / NULLIF(SUM(original_bytes), 0), 0.0)
                FROM history
                ",
                [],
                |row| {
                    let count: i64 = row.get(0)?;
                    let saved: i64 = row.get(1)?;
                    let original: i64 = row.get(2)?;
                    let compressed: i64 = row.get(3)?;
                    let avg_pct: f64 = row.get(4)?;
                    Ok(LifetimeStats {
                        jobs_completed: count.max(0) as u64,
                        total_saved_bytes: saved,
                        total_original_bytes: original.max(0) as u64,
                        total_compressed_bytes: compressed.max(0) as u64,
                        avg_reduction_pct: avg_pct,
                    })
                },
            )
            .map_err(|e| format!("Failed to query lifetime stats: {e}"))?;

        Ok(stats)
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;

        let mut settings = AppSettings::default();

        if let Some(val) = get_setting(&conn, "output_dir")? {
            settings.output_dir = if val.trim().is_empty() {
                None
            } else {
                Some(val)
            };
        }
        if let Some(val) = get_setting(&conn, "delete_original_after_verify")? {
            settings.delete_original_after_verify = val == "true" || val == "1";
        }
        if let Some(val) = get_setting(&conn, "concurrency")? {
            if let Ok(parsed) = val.parse::<usize>() {
                settings.concurrency = parsed.clamp(1, 8);
            }
        }
        if let Some(val) = get_setting(&conn, "default_profile")? {
            if !val.trim().is_empty() {
                settings.default_profile = val;
            }
        }
        settings.watch_folder = get_setting(&conn, "watch_folder")?.filter(|v| !v.is_empty());
        if let Some(val) = get_setting(&conn, "default_codec")? {
            if !val.trim().is_empty() {
                settings.default_codec = val;
            }
        }

        Ok(settings)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "History DB lock poisoned".to_string())?;

        set_setting(
            &conn,
            "output_dir",
            settings.output_dir.as_deref().unwrap_or(""),
        )?;
        set_setting(
            &conn,
            "delete_original_after_verify",
            if settings.delete_original_after_verify {
                "true"
            } else {
                "false"
            },
        )?;
        set_setting(
            &conn,
            "concurrency",
            &settings.concurrency.clamp(1, 8).to_string(),
        )?;
        set_setting(&conn, "default_profile", &settings.default_profile)?;
        set_setting(&conn, "default_codec", &settings.default_codec)?;
        set_setting(
            &conn,
            "watch_folder",
            settings.watch_folder.as_deref().unwrap_or(""),
        )?;

        Ok(())
    }
}

fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read setting '{key}': {e}"))
}

fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
        params![key, value],
    )
    .map_err(|e| format!("Failed to save setting '{key}': {e}"))?;
    Ok(())
}
