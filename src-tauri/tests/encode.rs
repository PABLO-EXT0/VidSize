//! Real encodes of small generated clips.

mod common;

use std::path::Path;
use vidsize_lib::engine::Control;

use common::*;
use vidsize_core::{plan, types::is_software, AudioMode, Codec, JobOptions, Profile};
use vidsize_lib::engine::Engine;
use vidsize_lib::models::JobStatus;

fn output(event: &vidsize_lib::models::JobStatusEvent) -> &str {
    event.output_path.as_deref().unwrap()
}

#[tokio::test]
async fn detection_lists_only_encoders_that_work() {
    let caps = engine().caps().await;
    for name in ["libx265", "libx264", "libsvtav1"] {
        assert!(
            caps.encoding.has(name),
            "{name} is missing from {:?}",
            caps.encoding.encoders
        );
    }
    // A machine with a graphics card may list more, and each of those must really encode.
    for name in caps
        .encoding
        .encoders
        .iter()
        .filter(|e| !is_software(e) && !e.ends_with("_vaapi"))
    {
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=640x360:d=0.3",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            name,
            "-f",
            "null",
            "-",
        ]);
    }
}

#[tokio::test]
async fn every_codec_makes_a_playable_mp4_near_the_planned_size() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "320x240", 4);
    let info = media(&source).await;
    let caps = engine().caps().await.encoding;
    for (codec, name) in [
        (Codec::Hevc, "hevc"),
        (Codec::H264, "h264"),
        (Codec::Av1, "av1"),
    ] {
        let options = JobOptions {
            output_dir: Some(text(&dir.path().join(name)).into()),
            ..options(codec)
        };
        let planned = plan(&info, &options, &caps).output_bytes as f64;
        let done = press(&source, options).await;
        let made = probe_json(output(&done));
        let video = stream(&made, "video").unwrap();
        assert_eq!(video["codec_name"], name);
        if codec == Codec::Hevc {
            assert_eq!(video["codec_tag_string"], "hvc1");
        }
        assert!(stream(&made, "audio").is_some());
        let ratio = done.output_size_bytes.unwrap() as f64 / planned;
        assert!(
            (0.4..1.6).contains(&ratio),
            "{name} came out at {ratio:.2} of the plan"
        );
    }
}

#[tokio::test]
async fn an_exact_size_is_never_exceeded() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "320x240", 2);
    for codec in Codec::ALL {
        for mb in [0.12, 0.35] {
            let out = dir.path().join(format!("{}-{mb}", codec.as_str()));
            let done = press(
                &source,
                JobOptions {
                    output_dir: Some(text(&out).into()),
                    ..exact(codec, mb)
                },
            )
            .await;
            let size = done.output_size_bytes.unwrap();
            assert!(
                size as f64 <= mb * 1024.0 * 1024.0,
                "{} made {size} bytes for {mb} MB",
                codec.as_str()
            );
        }
    }
}

#[tokio::test]
async fn an_impossible_size_fails_and_leaves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mp4", "320x240", 4);
    // 0.03 MB is under what the lowest picture rate alone needs, but not absurdly so.
    for codec in Codec::ALL {
        let done = bench(1)
            .run(job("tiny", &source, exact(codec, 0.03)).await)
            .await;
        assert_eq!(done.status, JobStatus::Failed, "{}", codec.as_str());
        assert!(done
            .error_message
            .unwrap()
            .contains("cannot be made that small"));
        assert_eq!(names(dir.path()), ["in.mp4"]);
    }
}

#[tokio::test]
async fn an_upright_video_stays_upright_when_shrunk() {
    let dir = tempfile::tempdir().unwrap();
    let flat = dir.path().join("flat.mp4");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=2000x1200:r=10:d=1,noise=alls=12:allf=t",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        text(&flat),
    ]);
    let turned = dir.path().join("turned.mp4");
    ffmpeg(&[
        "-display_rotation",
        "90",
        "-i",
        text(&flat),
        "-c",
        "copy",
        text(&turned),
    ]);
    let info = media(&turned).await;
    assert_eq!((info.width, info.height), (1200, 2000));
    let done = press(
        &turned,
        JobOptions {
            downscale_1080: true,
            ..options(Codec::H264)
        },
    )
    .await;
    let made = media(Path::new(output(&done))).await;
    assert_eq!((made.width, made.height), (1080, 1800));
}

#[tokio::test]
async fn trim_and_mute() {
    let dir = tempfile::tempdir().unwrap();
    let source = clip(dir.path(), "in.mkv", "320x240", 4);
    let trimmed = JobOptions {
        trim_start_sec: Some(1.0),
        trim_end_sec: Some(2.5),
        ..options(Codec::H264)
    };
    let done = press(&source, trimmed).await;
    assert!(
        (duration(output(&done)) - 1.5).abs() < 0.15,
        "{}",
        duration(output(&done))
    );
    let muted = JobOptions {
        audio_mode: AudioMode::Mute,
        profile: Profile::Small,
        ..options(Codec::H264)
    };
    let done = press(&source, muted).await;
    assert!(stream(&probe_json(output(&done)), "audio").is_none());
}

#[tokio::test]
async fn pcm_sound_becomes_aac() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("camera.mov");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=320x240:r=30:d=2,noise=alls=12:allf=t",
        "-f",
        "lavfi",
        "-i",
        "sine=d=2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "pcm_s16le",
        text(&source),
    ]);
    let done = press(&source, options(Codec::H264)).await;
    assert_eq!(
        stream(&probe_json(output(&done)), "audio").unwrap()["codec_name"],
        "aac"
    );
}

#[tokio::test]
async fn hdr_is_kept_in_h265_and_turned_into_bt709_in_h264() {
    let dir = tempfile::tempdir().unwrap();
    // The second file says it is HDR and leaves the rest of its colour unsaid.
    for (name, params) in [
        (
            "full.mp4",
            "log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
        ),
        ("bare.mp4", "log-level=error:transfer=arib-std-b67"),
    ] {
        let source = dir.path().join(name);
        ffmpeg(&[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x240:r=30:d=1,noise=alls=12:allf=t",
            "-vf",
            "format=yuv420p10le",
            "-c:v",
            "libx265",
            "-preset",
            "ultrafast",
            "-crf",
            "16",
            "-x265-params",
            params,
            text(&source),
        ]);
        assert!(media(&source).await.is_hdr);

        let done = press(&source, options(Codec::H264)).await;
        let video = stream(&probe_json(output(&done)), "video").unwrap();
        assert_eq!(video["pix_fmt"], "yuv420p");
        if engine().caps().await.encoding.can_tonemap {
            for key in ["color_transfer", "color_primaries", "color_space"] {
                assert_eq!(video[key], "bt709", "{name} {key}");
            }
        }

        if name == "full.mp4" {
            let done = press(&source, options(Codec::Hevc)).await;
            let video = stream(&probe_json(output(&done)), "video").unwrap();
            assert_eq!(video["pix_fmt"], "yuv420p10le");
            assert_eq!(video["color_transfer"], "smpte2084");
            assert_eq!(video["color_primaries"], "bt2020");
            assert_eq!(video["color_space"], "bt2020nc");
        }
    }
}

#[tokio::test]
async fn a_recording_with_no_stored_length_works() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("recording.webm");
    // Written to a pipe, FFmpeg cannot go back to fill in the length.
    let bytes = ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=320x240:r=30:d=2,noise=alls=12:allf=t",
        "-c:v",
        "libvpx",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
        "-b:v",
        "3M",
        "-f",
        "webm",
        "pipe:1",
    ]);
    std::fs::write(&source, bytes).unwrap();
    assert!(probe_json(text(&source))["format"]["duration"].is_null());
    let info = media(&source).await;
    assert!(
        (info.duration_sec - 2.0).abs() < 0.2,
        "{}",
        info.duration_sec
    );
    press(&source, options(Codec::H264)).await;
}

#[tokio::test]
async fn a_file_cut_short_fails_and_keeps_the_original() {
    let dir = tempfile::tempdir().unwrap();
    // Two lengths: the second is so short that a whole second of slack would hide the damage.
    for seconds in [6, 2] {
        let whole = clip(dir.path(), "whole.mkv", "320x240", seconds);
        let bytes = std::fs::read(&whole).unwrap();
        std::fs::remove_file(&whole).unwrap();
        let source = dir.path().join("cut.mkv");
        std::fs::write(&source, &bytes[..bytes.len() * 55 / 100]).unwrap();
        let options = JobOptions {
            delete_original: true,
            ..options(Codec::H264)
        };
        let done = bench(1).run(job("cut", &source, options).await).await;
        assert_eq!(done.status, JobStatus::Failed, "{seconds} s");
        assert!(done.error_message.unwrap().contains("damaged"));
        assert_eq!(names(dir.path()), ["cut.mkv"]);
    }
}

#[tokio::test]
async fn unreadable_files_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let junk = dir.path().join("notvideo.mp4");
    std::fs::write(&junk, b"this is not a video").unwrap();
    assert!(engine()
        .probe(text(&junk))
        .await
        .unwrap_err()
        .contains("damaged or is not a video"));
    assert!(engine()
        .probe(text(&dir.path().join("gone.mp4")))
        .await
        .is_err());
}

#[tokio::test]
async fn frames_and_preview_are_jpegs_of_the_same_moment() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let dir = tempfile::tempdir().unwrap();
    let save = |url: &str, name: &str| {
        let data = url
            .strip_prefix("data:image/jpeg;base64,")
            .expect("a JPEG data URL");
        let path = dir.path().join(name);
        std::fs::write(&path, STANDARD.decode(data).unwrap()).unwrap();
        let video = stream(&probe_json(text(&path)), "video").unwrap();
        (
            path,
            video["width"].as_u64().unwrap(),
            video["height"].as_u64().unwrap(),
        )
    };
    let likeness = |a: &Path, b: &Path| {
        let out = std::process::Command::new(ffmpeg_path())
            .args([
                "-hide_banner",
                "-nostdin",
                "-i",
                text(a),
                "-i",
                text(b),
                "-lavfi",
                "ssim",
                "-f",
                "null",
                "-",
            ])
            .output()
            .unwrap();
        let log = String::from_utf8_lossy(&out.stderr).into_owned();
        log.rsplit("All:")
            .next()
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse::<f64>()
            .unwrap()
    };

    // An awkward size, above 1080p, and odd to halve.
    let source = dir.path().join("big.mp4");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=2038x1146:r=15:d=3",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        text(&source),
    ]);
    let info = media(&source).await;

    let frames = engine().frames(&info, &[0.0, 1.5, 99.0], 90).await.unwrap();
    assert_eq!(frames.len(), 3);
    assert_eq!(save(&frames[1], "thumb.jpg").2, 90);

    let footage = engine().footage(&info, 99.0, 90).await.unwrap();
    // Three seconds at twelve a second, give or take one at the end.
    assert!(
        (35..=37).contains(&footage.frames.len()),
        "{} frames",
        footage.frames.len()
    );
    let (first, last) = (
        save(&footage.frames[0], "first.jpg"),
        save(&footage.frames[34], "last.jpg"),
    );
    assert_eq!((first.2, last.2), (90, 90));
    assert!(
        likeness(&first.0, &last.0) < 0.99,
        "the footage does not move"
    );

    let options = JobOptions {
        downscale_1080: true,
        ..options(Codec::Hevc)
    };
    let control = Control::default();
    let engine = engine();
    let clips = engine
        .preview(&info, &options, 1.5, &control, &|_, _| {})
        .await
        .unwrap();
    // Shorter than five seconds, so all three of them, frame for frame.
    assert_eq!(clips.before.len(), clips.after.len());
    assert!(
        (44..=46).contains(&clips.before.len()),
        "{} frames",
        clips.before.len()
    );
    let before = save(&clips.before[10], "before.jpg");
    let after = save(&clips.after[10], "after.jpg");
    assert_eq!((before.1, before.2), (after.1, after.2));
    let elsewhere = save(&clips.after[35], "later.jpg");
    let (same, other) = (
        likeness(&before.0, &after.0),
        likeness(&before.0, &elsewhere.0),
    );
    assert!(
        same > other + 0.02,
        "same moment {same}, another moment {other}"
    );

    control.cancel();
    let stopped = engine
        .preview(&info, &options, 1.5, &control, &|_, _| {})
        .await;
    assert_eq!(stopped.unwrap_err(), "Cancelled");
}

#[tokio::test]
async fn a_folder_is_searched_and_one_bad_file_does_not_stop_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("more")).unwrap();
    clip(dir.path(), "a.mp4", "160x120", 1);
    clip(
        &dir.path().join("more"),
        "we'ird — ünï %d name.MP4.mp4",
        "160x120",
        1,
    );
    std::fs::write(dir.path().join("broken.mp4"), b"junk").unwrap();
    std::fs::write(dir.path().join("notes.txt"), b"junk").unwrap();
    std::fs::write(dir.path().join(".hidden.mp4"), b"junk").unwrap();
    let files = vidsize_lib::commands::expand(vec![text(dir.path()).into()]);
    assert_eq!(files.len(), 3, "{files:?}");
    let mut good = 0;
    for file in &files {
        good += usize::from(engine().probe(file).await.is_ok());
    }
    assert_eq!(good, 2);
    let odd = files.iter().find(|f| f.contains("ird")).unwrap();
    press(Path::new(odd), options(Codec::H264)).await;
}
