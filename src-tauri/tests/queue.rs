//! The queue: files on disk, cancelling, pausing and limits.

mod common;

use std::path::{Path, PathBuf};
use std::time::Duration;

use common::*;
use vidsize_core::{AudioMode, Codec, JobOptions};
use vidsize_lib::models::JobStatus::*;

fn deleting(options: JobOptions) -> JobOptions {
    JobOptions {
        delete_original: true,
        ..options
    }
}

/// Long enough that it cannot finish before a test has acted on it.
fn long_clip(dir: &Path) -> PathBuf {
    let path = dir.join("long.mp4");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=640x360:r=30:d=40",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        text(&path),
    ]);
    path
}

/// Ids and states of the processes whose command line mentions `marker`.
#[cfg(target_os = "linux")]
fn processes(marker: &Path) -> Vec<(String, char, u64)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir("/proc").unwrap().flatten() {
        let dir = entry.path();
        let Ok(line) = std::fs::read(dir.join("cmdline")) else {
            continue;
        };
        if !String::from_utf8_lossy(&line).contains(text(marker)) {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(dir.join("stat")) else {
            continue;
        };
        let fields: Vec<&str> = stat
            .rsplit(')')
            .next()
            .unwrap()
            .split_whitespace()
            .collect();
        let state = fields[0].chars().next().unwrap();
        let ticks = fields[11].parse::<u64>().unwrap() + fields[12].parse::<u64>().unwrap();
        if state != 'Z' {
            found.push((
                entry.file_name().to_string_lossy().into_owned(),
                state,
                ticks,
            ));
        }
    }
    found
}

#[tokio::test]
async fn the_original_is_deleted_only_when_asked() {
    let dir = tempfile::tempdir().unwrap();
    let kept = clip(dir.path(), "kept.mp4", "160x120", 2);
    let done = press(&kept, options(Codec::H264)).await;
    assert!(!done.deleted_original && kept.exists());

    let gone = clip(dir.path(), "gone.mp4", "160x120", 2);
    let bench = bench(1);
    let done = bench
        .run(job("gone", &gone, deleting(options(Codec::H264))).await)
        .await;
    assert_eq!(done.status, Success, "{:?}", done.error_message);
    assert!(done.deleted_original && !gone.exists());
    let rows = bench.history.get_history(10).unwrap();
    assert!(
        rows.len() == 1
            && rows[0].deleted_original
            && (rows[0].width, rows[0].height) == (160, 120)
    );
}

/// SVT-AV1 prints a banner whatever it is told, which must not read as damage.
#[tokio::test]
async fn an_av1_copy_is_trusted_enough_to_replace_the_original() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "160x120", 2);
    let done = press(&source, deleting(options(Codec::Av1))).await;
    assert!(done.deleted_original, "the original was kept");
}

#[tokio::test]
async fn the_original_stays_when_something_in_it_would_be_lost() {
    let dir = tempfile::tempdir().unwrap();
    let plain = clip(dir.path(), "plain.mp4", "160x120", 3);
    let trim = JobOptions {
        trim_end_sec: Some(1.5),
        ..options(Codec::H264)
    };
    assert!(!press(&plain, deleting(trim)).await.deleted_original);
    assert!(plain.exists());

    let two = dir.path().join("two-tracks.mkv");
    ffmpeg(&[
        "-i",
        text(&plain),
        "-map",
        "0:v",
        "-map",
        "0:a",
        "-map",
        "0:a",
        "-c",
        "copy",
        text(&two),
    ]);
    for audio_mode in [AudioMode::Keep, AudioMode::Mute] {
        let asked = JobOptions {
            audio_mode,
            ..options(Codec::H264)
        };
        assert!(
            !press(&two, deleting(asked)).await.deleted_original,
            "{audio_mode:?}"
        );
        assert!(two.exists());
    }

    let words = dir.path().join("words.srt");
    std::fs::write(&words, "1\n00:00:00,000 --> 00:00:01,000\nhello\n").unwrap();
    let subtitled = dir.path().join("subtitled.mkv");
    ffmpeg(&[
        "-i",
        text(&plain),
        "-i",
        text(&words),
        "-c",
        "copy",
        "-c:s",
        "srt",
        text(&subtitled),
    ]);
    assert!(
        !press(&subtitled, deleting(options(Codec::H264)))
            .await
            .deleted_original
    );
    assert!(subtitled.exists());

    // Damage in the middle: the copy is full length, but something went missing.
    let damaged = dir.path().join("damaged.mkv");
    ffmpeg(&["-i", text(&plain), "-c", "copy", text(&damaged)]);
    let mut bytes = std::fs::read(&damaged).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle..middle + 2000].fill(0);
    std::fs::write(&damaged, bytes).unwrap();
    let done = bench(1)
        .run(job("hurt", &damaged, deleting(options(Codec::H264))).await)
        .await;
    assert_eq!(done.status, Success, "{:?}", done.error_message);
    assert!(!done.deleted_original && damaged.exists());
}

#[tokio::test]
async fn nothing_is_overwritten_or_left_behind() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "160x120", 2);
    std::fs::write(dir.path().join("in_vidsize_medium.mp4"), b"mine").unwrap();
    let bench = bench(3);
    let mut jobs = Vec::new();
    for id in ["a", "b", "c"] {
        jobs.push(job(id, &source, options(Codec::H264)).await);
    }
    bench.runner.enqueue(jobs);
    for id in ["a", "b", "c"] {
        assert_eq!(bench.end_of(id).await.status, Success);
    }
    assert_eq!(
        std::fs::read(dir.path().join("in_vidsize_medium.mp4")).unwrap(),
        b"mine"
    );
    assert_eq!(
        names(dir.path()),
        [
            "in.mp4",
            "in_vidsize_medium.mp4",
            "in_vidsize_medium_2.mp4",
            "in_vidsize_medium_3.mp4",
            "in_vidsize_medium_4.mp4"
        ]
    );
    until("the queue to report it is idle", || {
        bench.seen.all_done.lock().unwrap().len() == 1
    })
    .await;
    assert_eq!(*bench.seen.busy.lock().unwrap(), [true, false]);
    assert_eq!(bench.seen.all_done.lock().unwrap()[0].0, 3);
}

#[tokio::test]
async fn a_very_long_name_is_shortened() {
    let dir = tempfile::tempdir().unwrap();
    // 240 bytes is a legal name, but not once an ending is added to it.
    let name = format!("{}.mp4", "é".repeat(118));
    let source = clip(dir.path(), "short.mp4", "160x120", 1);
    let long = dir.path().join(name);
    // Windows limits the whole path, so there may be no such file to start with.
    if std::fs::rename(&source, &long).is_ok() {
        press(&long, options(Codec::H264)).await;
    }
}

#[tokio::test]
async fn cancel_at_every_stage() {
    let dir = tempfile::tempdir().unwrap();
    let source = long_clip(dir.path());
    let short = clip(dir.path(), "short.mp4", "160x120", 1);
    let bench = bench(1);
    let slow = || job("slow", &source, options(Codec::Hevc));

    // Right after adding it.
    bench.runner.enqueue(vec![slow().await]);
    bench.runner.cancel("slow");
    assert_eq!(bench.end_of("slow").await.status, Cancelled);

    // While running, with another waiting, under the same id as before.
    bench.seen.statuses.lock().unwrap().clear();
    bench.runner.enqueue(vec![
        slow().await,
        job("waiting", &short, options(Codec::H264)).await,
    ]);
    until("progress", || bench.seen.has_progress("slow")).await;
    bench.runner.cancel("waiting");
    assert_eq!(bench.seen.history_of("waiting"), [Queued, Cancelled]);
    assert!(names(dir.path()).iter().any(|n| n.ends_with(".part")));
    bench.runner.cancel("slow");
    assert_eq!(bench.end_of("slow").await.status, Cancelled);
    assert_eq!(names(dir.path()), ["long.mp4", "short.mp4"]);

    // After it finished: the file stays.
    let done = bench
        .run(job("short", &short, options(Codec::H264)).await)
        .await;
    bench.runner.cancel("short");
    assert!(Path::new(done.output_path.as_deref().unwrap()).exists());
    assert_eq!(
        bench.seen.history_of("short"),
        [Queued, Compressing, Success]
    );
    assert!(!bench.runner.is_busy());
}

#[tokio::test]
async fn pause_stops_the_work_and_resume_finishes_it() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "640x360", 6);
    let bench = bench(1);
    bench
        .runner
        .enqueue(vec![job("p", &source, options(Codec::Hevc)).await]);
    until("progress", || bench.seen.has_progress("p")).await;
    bench.runner.pause("p", true).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let reports = bench.seen.progress.lock().unwrap().len();
    #[cfg(target_os = "linux")]
    let before = processes(dir.path());
    tokio::time::sleep(Duration::from_millis(700)).await;
    #[cfg(target_os = "linux")]
    {
        let after = processes(dir.path());
        assert!(
            !after.is_empty() && after.iter().all(|p| p.1 == 'T'),
            "{after:?}"
        );
        assert_eq!(before, after, "it used processor time while paused");
    }
    assert_eq!(bench.seen.progress.lock().unwrap().len(), reports);
    assert!(bench.seen.ended("p").is_none());
    bench.runner.pause("p", false).unwrap();
    assert_eq!(bench.end_of("p").await.status, Success);
    assert_eq!(
        bench.seen.history_of("p"),
        [Queued, Compressing, Paused, Compressing, Success]
    );
    assert!(bench.runner.pause("p", true).is_err());
}

#[tokio::test]
async fn a_paused_job_can_be_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let source = long_clip(dir.path());
    let bench = bench(1);
    // Paused at once, before FFmpeg has even started.
    bench
        .runner
        .enqueue(vec![job("p", &source, options(Codec::Hevc)).await]);
    bench.runner.pause("p", true).unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(bench.seen.ended("p").is_none());
    bench.runner.cancel("p");
    assert_eq!(bench.end_of("p").await.status, Cancelled);
    assert_eq!(
        bench.seen.history_of("p"),
        [Queued, Compressing, Paused, Cancelled]
    );
    assert_eq!(names(dir.path()), ["long.mp4"]);
}

#[tokio::test]
async fn the_limit_can_be_changed_while_jobs_run() {
    let dir = tempfile::tempdir().unwrap();
    let source = long_clip(dir.path());
    let bench = bench(1);
    let mut jobs = Vec::new();
    for id in ["a", "b", "c", "d"] {
        jobs.push(job(id, &source, options(Codec::Hevc)).await);
    }
    bench.runner.enqueue(jobs);
    let started = |id: &str| bench.seen.history_of(id).contains(&Compressing);
    // Starting happens before these calls return, so there is nothing to wait for.
    assert!(started("a") && !started("b"));
    bench.runner.set_limit(3);
    assert!(started("b") && started("c") && !started("d"));
    bench.runner.set_limit(1);
    for id in ["a", "b"] {
        bench.runner.cancel(id);
        bench.end_of(id).await;
        assert!(!started("d"), "after {id}");
    }
    bench.runner.cancel("c");
    until("the last one to start", || started("d")).await;
    bench.runner.cancel("d");
    bench.end_of("d").await;
}

#[tokio::test]
async fn shutting_down_leaves_no_process_and_no_half_file() {
    let dir = tempfile::tempdir().unwrap();
    let source = long_clip(dir.path());
    let bench = bench(2);
    let mut jobs = Vec::new();
    for id in ["a", "b", "c"] {
        jobs.push(job(id, &source, options(Codec::Hevc)).await);
    }
    bench.runner.enqueue(jobs);
    until("progress", || {
        bench.seen.has_progress("a") && bench.seen.has_progress("b")
    })
    .await;
    bench.runner.pause("b", true).unwrap();
    bench.runner.shut_down().await;
    assert!(!bench.runner.is_busy());
    assert_eq!(names(dir.path()), ["long.mp4"]);
    #[cfg(target_os = "linux")]
    assert_eq!(processes(dir.path()), []);
}

#[tokio::test]
async fn an_unwritable_folder_is_explained() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "160x120", 1);
    // A file where the folder should be: not even an administrator can write into that.
    let blocked = dir.path().join("blocked");
    std::fs::write(&blocked, b"").unwrap();
    let options = JobOptions {
        output_dir: Some(text(&blocked).into()),
        ..options(Codec::H264)
    };
    let done = bench(1).run(job("x", &source, options).await).await;
    assert_eq!(done.status, Failed);
    let message = done.error_message.unwrap();
    assert!(
        message.contains("cannot save to") && message.contains("Choose another folder"),
        "{message}"
    );
}

/// A stand-in for FFmpeg that claims an NVIDIA encoder. It passes the quick
/// test if `passes_test`, and always fails on a real video.
#[cfg(unix)]
fn fake_graphics_card(
    dir: &Path,
    passes_test: bool,
) -> std::sync::Arc<vidsize_lib::ffmpeg::FfmpegEngine> {
    use std::os::unix::fs::PermissionsExt;
    let script = dir.join("ffmpeg.sh");
    let test_result = if passes_test { 0 } else { 1 };
    let real = ffmpeg_path();
    std::fs::write(
        &script,
        format!(
            r#"#!/bin/sh
case "$*" in
  *-encoders*) "{real}" "$@"; echo " V....D h264_nvenc stand-in"; exit 0 ;;
  *sample.mkv*h264_nvenc*) exit {test_result} ;;
  *h264_nvenc*) echo "Cannot load libcuda" >&2; exit 1 ;;
  *_nvenc*|*_qsv*|*_vaapi*|*_amf*) exit 1 ;;
esac
exec "{real}" "$@"
"#
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    // Another test starting a process just now can briefly keep the script "busy".
    while std::process::Command::new(&script)
        .arg("-version")
        .output()
        .is_err()
    {
        std::thread::sleep(Duration::from_millis(20));
    }
    std::sync::Arc::new(vidsize_lib::ffmpeg::FfmpegEngine::new(
        Some(text(&script).into()),
        Some(ffprobe_path()),
    ))
}

#[cfg(unix)]
#[tokio::test]
async fn a_failing_graphics_card_falls_back_to_the_processor() {
    use vidsize_lib::engine::Engine;
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "160x120", 1);

    let broken = fake_graphics_card(dir.path(), false);
    assert!(
        !broken.caps().await.encoding.has("h264_nvenc"),
        "it failed its test"
    );

    let other = tempfile::tempdir().unwrap();
    let flaky = fake_graphics_card(other.path(), true);
    assert!(flaky.caps().await.encoding.has("h264_nvenc"));
    let bench = bench_with(flaky, 1);
    let done = bench
        .run(job("x", &source, options(Codec::H264)).await)
        .await;
    assert_eq!(done.status, Success, "{:?}", done.error_message);
    assert_eq!(done.encoder.as_deref(), Some("libx264"));
    assert!(done.note.unwrap().contains("processor"));
}

#[tokio::test]
async fn pause_all_holds_the_line_until_resumed() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "640x360", 6);
    let bench = bench(1);
    bench.runner.enqueue(vec![
        job("a", &source, options(Codec::Hevc)).await,
        job("b", &source, options(Codec::Hevc)).await,
    ]);
    until("progress", || bench.seen.has_progress("a")).await;
    bench.runner.hold_all(true).unwrap();
    // Neither a bigger limit nor anything new starts while held.
    bench.runner.set_limit(3);
    bench
        .runner
        .enqueue(vec![job("c", &source, options(Codec::Hevc)).await]);
    assert_eq!(bench.seen.history_of("a"), [Queued, Compressing, Paused]);
    assert_eq!(bench.seen.history_of("b"), [Queued]);
    assert_eq!(bench.seen.history_of("c"), [Queued]);
    bench.runner.resume_all().unwrap();
    for id in ["a", "b", "c"] {
        assert_eq!(bench.end_of(id).await.status, Success);
    }
}

/// The phone's encoder cannot freeze, so a running job is stopped and redone.
#[tokio::test]
async fn pause_all_without_freezing_starts_the_job_over() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "640x360", 6);
    let bench = bench(1);
    bench
        .runner
        .enqueue(vec![job("a", &source, options(Codec::Hevc)).await]);
    until("progress", || bench.seen.has_progress("a")).await;
    bench.runner.hold_all(false).unwrap();
    until("the queue to stop working", || {
        *bench.seen.busy.lock().unwrap() == [true, false]
    })
    .await;
    assert!(bench.runner.is_busy(), "the job is still in the line");
    assert!(bench.seen.ended("a").is_none());
    assert_eq!(names(dir.path()), ["in.mp4"]);
    bench.runner.resume_all().unwrap();
    assert_eq!(bench.end_of("a").await.status, Success);
    assert_eq!(
        bench.seen.history_of("a"),
        [Queued, Compressing, Queued, Compressing, Success]
    );
}

#[tokio::test]
async fn stopping_everything_held_ends_the_pause() {
    let dir = tempfile::tempdir().unwrap();
    let source = long_clip(dir.path());
    let bench = bench(1);
    bench.runner.enqueue(vec![
        job("a", &source, options(Codec::Hevc)).await,
        job("b", &source, options(Codec::Hevc)).await,
    ]);
    bench.runner.hold_all(false).unwrap();
    // Stopped before it had finished being set aside.
    bench.runner.cancel("a");
    bench.runner.cancel("b");
    assert_eq!(bench.end_of("a").await.status, Cancelled);
    until("idle", || !bench.runner.is_busy()).await;
    bench
        .runner
        .enqueue(vec![job("c", &source, options(Codec::Hevc)).await]);
    assert!(bench.seen.history_of("c").contains(&Compressing));
    bench.runner.cancel("c");
    bench.end_of("c").await;
}

#[tokio::test]
async fn the_original_can_be_deleted_after_the_copy_is_checked() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "160x120", 2);
    let bench = bench(1);
    assert!(
        bench.runner.delete_original("a").await.is_err(),
        "nothing has been pressed"
    );

    let done = bench
        .run(job("a", &source, options(Codec::H264)).await)
        .await;
    assert!(source.exists());
    assert_eq!(bench.runner.delete_original("a").await, Ok(true));
    assert!(!source.exists() && Path::new(&done.output_path.unwrap()).exists());
    assert!(bench.history.get_history(1).unwrap()[0].deleted_original);
    assert!(bench.runner.delete_original("a").await.is_err());
}

#[tokio::test]
async fn the_original_is_kept_if_the_copy_is_gone_or_the_original_changed() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "160x120", 2);
    let bench = bench(1);
    let done = bench
        .run(job("a", &source, options(Codec::H264)).await)
        .await;
    std::fs::remove_file(done.output_path.unwrap()).unwrap();
    assert!(bench.runner.delete_original("a").await.is_err());
    assert!(source.exists());

    bench
        .run(job("b", &source, options(Codec::H264)).await)
        .await;
    std::fs::write(&source, b"something else now").unwrap();
    assert!(bench.runner.delete_original("b").await.is_err());
    assert!(source.exists());
}
