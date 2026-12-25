//! What the rest of VidSize relies on: saved history and settings, the shapes
//! sent to the interface, and the update checks.

use rusqlite::Connection;
use vidsize_lib::history::HistoryDb;
use vidsize_lib::models::*;
use vidsize_lib::updater::{compare, verify, Asset, Manifest};

fn record(id: &str, original: u64, compressed: u64) -> HistoryRecord {
    HistoryRecord {
        id: id.into(),
        input_path: "/v/in.mp4".into(),
        output_path: "/v/out.mp4".into(),
        file_name: "in.mp4".into(),
        original_size_bytes: original,
        compressed_size_bytes: compressed,
        saved_bytes: original as i64 - compressed as i64,
        reduction_pct: 0.0,
        codec: "hevc".into(),
        profile: "medium".into(),
        encoder: "libx265".into(),
        width: 1920,
        height: 1080,
        duration_sec: 4.0,
        elapsed_sec: 2.0,
        completed_at: format!("2026-01-0{id}T00:00:00+00:00"),
        deleted_original: false,
    }
}

#[test]
fn an_old_history_gains_the_picture_size() {
    let dir = tempfile::tempdir().unwrap();
    let old = Connection::open(dir.path().join("vidsize.db")).unwrap();
    old.execute_batch(
        "CREATE TABLE history (id TEXT PRIMARY KEY, input_path TEXT NOT NULL, output_path TEXT NOT NULL,
            file_name TEXT NOT NULL, original_bytes INTEGER NOT NULL, compressed_bytes INTEGER NOT NULL,
            saved_bytes INTEGER NOT NULL, reduction_pct REAL NOT NULL, codec TEXT NOT NULL, profile TEXT NOT NULL,
            encoder TEXT NOT NULL, duration_sec REAL NOT NULL, elapsed_sec REAL NOT NULL,
            completed_at TEXT NOT NULL, deleted_original INTEGER NOT NULL DEFAULT 0);
         INSERT INTO history VALUES ('1','a','b','c',100,40,60,60.0,'hevc','medium','libx265',1,1,'2025-01-01',0);",
    )
    .unwrap();
    drop(old);
    let history = HistoryDb::open_or_reset(dir.path()).unwrap();
    history.insert_record(&record("2", 100, 40)).unwrap();
    let rows = history.get_history(10).unwrap();
    assert_eq!((rows[0].width, rows[0].height), (1920, 1080));
    assert_eq!(
        (rows[1].id.as_str(), rows[1].width, rows[1].height),
        ("1", 0, 0)
    );
    assert!(!dir.path().join("vidsize.damaged.db").exists());
}

#[test]
fn a_damaged_history_is_set_aside() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("vidsize.db"), vec![7u8; 4096]).unwrap();
    let history = HistoryDb::open_or_reset(dir.path()).unwrap();
    assert!(history.get_history(10).unwrap().is_empty());
    history.insert_record(&record("1", 100, 40)).unwrap();
    assert_eq!(
        std::fs::read(dir.path().join("vidsize.damaged.db")).unwrap(),
        vec![7u8; 4096]
    );
}

#[test]
fn stats_add_up_and_settings_are_kept() {
    let dir = tempfile::tempdir().unwrap();
    let history = HistoryDb::open(dir.path()).unwrap();
    assert_eq!(history.get_stats().unwrap(), LifetimeStats::default());
    history.insert_record(&record("1", 1000, 400)).unwrap();
    history.insert_record(&record("2", 3000, 600)).unwrap();
    let stats = history.get_stats().unwrap();
    assert_eq!(
        stats,
        LifetimeStats {
            jobs_completed: 2,
            total_original_bytes: 4000,
            total_compressed_bytes: 1000,
            total_saved_bytes: 3000,
            avg_reduction_pct: 75.0,
        }
    );
    history.clear_history().unwrap();
    assert_eq!(history.get_stats().unwrap().jobs_completed, 0);

    let settings = AppSettings {
        output_dir: Some("/out".into()),
        watch_folder: Some("/videos".into()),
        delete_original_after_verify: true,
        concurrency: 5,
        default_profile: "small".into(),
        default_codec: "av1".into(),
    };
    history.save_settings(&settings).unwrap();
    assert_eq!(
        HistoryDb::open(dir.path()).unwrap().get_settings().unwrap(),
        settings
    );
}

/// The interface reads these names. Changing one means changing `src/types/vidsize.ts`.
#[test]
fn the_names_sent_to_the_interface() {
    fn keys(value: impl serde::Serialize) -> Vec<String> {
        let mut keys: Vec<String> = serde_json::to_value(value)
            .unwrap()
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        keys.sort();
        keys
    }
    assert_eq!(
        keys(HardwareCaps::default()),
        [
            "can_pause",
            "can_tonemap",
            "encoders",
            "ffmpeg_path",
            "ffprobe_path",
            "platform",
            "vaapi_device"
        ]
    );
    assert_eq!(
        keys(JobStatusEvent::new("x", JobStatus::Queued)),
        [
            "deleted_original",
            "encoder",
            "error_message",
            "job_id",
            "note",
            "output_path",
            "output_size_bytes",
            "status"
        ]
    );
    assert_eq!(
        keys(JobProgressEvent {
            job_id: "x".into(),
            progress_pct: 1.0,
            speed: None,
            eta_sec: None
        }),
        ["eta_sec", "job_id", "progress_pct", "speed"]
    );
    assert_eq!(
        serde_json::to_value(JobStatus::Compressing).unwrap(),
        "compressing"
    );
}

// A throwaway key made with `tauri signer generate`, used for this file only.
const KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEzRjM5RjkxRjQzNjUxQTYKUldTbVVUYjBrWi96RTkrTlBtODJ2aWRtUkl5SWFja0JsdWZQOU9CUmZSdG1TdnJuVlFJSGU1M3oK";
const OTHER_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDVBRkM5ODQ4MkE0MzdFOUEKUldTYWZrTXFTSmo4V3NQY2J0WDJuS29yVVpWKy9lSUxUdzVhalE2bzhQRWhpVm9lT29uOVZObzAK";
const SIGNATURE: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTbVVUYjBrWi96RXd3S0tWdXptdkNKOE1tZCtEMitqQ21PNklxc3BRdGZpeHdvYTVsUFNHRUJaQWVkSFY3bkJlRHFmeE5HU2phZWtuNVhpK2xJVG1xUmx4KzFxTlF4TncwPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3ODk0MDEwCWZpbGU6cGF5bG9hZC5iaW4KU0tFSzhjVmJDQ1ZnKy9YT0MzZm5YbldjMU1tdVpacnFwaVNQTWYxejhzWW5tc2VzOVFndlluR1c2c2N5NzBGYzVGM2Y1aHBDS2dzV0VIbFZUWHUyQ2c9PQo=";
const PAYLOAD: &[u8] = b"VidSize updater test payload\n";

#[test]
fn only_a_genuine_update_is_accepted() {
    let asset = Asset {
        url: String::new(),
        signature: SIGNATURE.into(),
        sha256: Some("20ffbf978c9b0dc23af866ee67febf5f53e1c10ade819ad8ba41342c563c31c4".into()),
    };
    verify(PAYLOAD, &asset, KEY).unwrap();
    assert!(verify(b"VidSize updater test payloaD\n", &asset, KEY).is_err());
    assert!(verify(PAYLOAD, &asset, OTHER_KEY).is_err());
    assert!(verify(
        PAYLOAD,
        &Asset {
            signature: String::new(),
            ..asset.clone()
        },
        KEY
    )
    .is_err());
    assert!(verify(
        PAYLOAD,
        &Asset {
            sha256: Some("00".into()),
            ..asset
        },
        KEY
    )
    .is_err());
}

#[test]
fn versions_are_compared() {
    let manifest: Manifest = serde_json::from_str(
        r#"{"version":"0.2.0","platforms":{"linux-x86_64":{"url":"u","signature":"s"}}}"#,
    )
    .unwrap();
    let offers = |current, platform| {
        compare(&manifest, current, platform, true)
            .unwrap()
            .update_available
    };
    assert!(offers("0.1.9", "linux-x86_64"));
    assert!(!offers("0.2.0", "linux-x86_64"));
    assert!(!offers("0.10.0", "linux-x86_64"));
    assert!(
        !offers("0.1.0", "windows-x86_64"),
        "nothing to download for it"
    );
}
