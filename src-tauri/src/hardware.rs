//! FFmpeg / ffprobe discovery, hardware encoder detection, and media probing.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;

use crate::models::{HardwareCaps, MediaInfo};

/// Locates a binary by checking bundled sidecars next to the executable first,
/// then falling back to the system `PATH`.
pub fn find_binary(name: &str) -> Option<PathBuf> {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = sidecar_candidates(exe_dir, name);
            for candidate in candidates {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    find_in_path(name)
}

fn sidecar_candidates(exe_dir: &Path, name: &str) -> Vec<PathBuf> {
    let mut list = Vec::new();
    let exe_suffix = if cfg!(windows) { ".exe" } else { "" };

    // Direct sidecar next to app executable
    list.push(exe_dir.join(format!("{name}{exe_suffix}")));
    list.push(exe_dir.join("binaries").join(format!("{name}{exe_suffix}")));

    // Common Tauri target-triple sidecar filenames
    let triples = [
        "x86_64-unknown-linux-gnu",
        "aarch64-unknown-linux-gnu",
        "x86_64-pc-windows-msvc",
        "aarch64-pc-windows-msvc",
        "x86_64-apple-darwin",
        "aarch64-apple-darwin",
    ];
    for triple in triples {
        list.push(exe_dir.join(format!("{name}-{triple}{exe_suffix}")));
        list.push(
            exe_dir
                .join("binaries")
                .join(format!("{name}-{triple}{exe_suffix}")),
        );
    }

    list
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let exe_suffix = if cfg!(windows) { ".exe" } else { "" };
    let file_name = format!("{name}{exe_suffix}");

    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(&file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    None
}

/// Detects FFmpeg/ffprobe paths and queries supported hardware encoders.
pub fn detect_hardware_caps() -> HardwareCaps {
    let ffmpeg = find_binary("ffmpeg");
    let ffprobe = find_binary("ffprobe");

    let mut caps = HardwareCaps {
        has_ffmpeg: ffmpeg.is_some(),
        has_ffprobe: ffprobe.is_some(),
        ffmpeg_path: ffmpeg.as_ref().map(|p| p.to_string_lossy().to_string()),
        ffprobe_path: ffprobe.as_ref().map(|p| p.to_string_lossy().to_string()),
        platform: std::env::consts::OS.to_string(),
        ..HardwareCaps::default()
    };

    if let Some(ffmpeg_bin) = ffmpeg {
        if let Ok(output) = Command::new(&ffmpeg_bin)
            .args(["-hide_banner", "-encoders"])
            .output()
        {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                caps.has_nvenc_hevc = has_encoder(&stdout, "hevc_nvenc");
                caps.has_nvenc_h264 = has_encoder(&stdout, "h264_nvenc");
                caps.has_nvenc_av1 = has_encoder(&stdout, "av1_nvenc");
                caps.has_vaapi_hevc = has_encoder(&stdout, "hevc_vaapi");
                caps.has_qsv_hevc = has_encoder(&stdout, "hevc_qsv");
                caps.has_amf_hevc = has_encoder(&stdout, "hevc_amf");
                caps.has_mediacodec_hevc = has_encoder(&stdout, "hevc_mediacodec");
            }
        }
    }

    caps.summary = build_summary(&caps);
    caps
}

fn has_encoder(encoders_output: &str, name: &str) -> bool {
    encoders_output.lines().any(|line| {
        let mut parts = line.split_whitespace();
        let _flags = parts.next();
        parts.next() == Some(name)
    })
}

fn build_summary(caps: &HardwareCaps) -> String {
    if !caps.has_ffmpeg {
        return "FFmpeg not found (install FFmpeg or bundle sidecar)".to_string();
    }

    let mut hw = Vec::new();
    if caps.has_nvenc_hevc {
        hw.push("NVENC HEVC");
    }
    if caps.has_nvenc_h264 {
        hw.push("NVENC H.264");
    }
    if caps.has_nvenc_av1 {
        hw.push("NVENC AV1");
    }
    if caps.has_vaapi_hevc {
        hw.push("VAAPI HEVC");
    }
    if caps.has_qsv_hevc {
        hw.push("QSV HEVC");
    }
    if caps.has_amf_hevc {
        hw.push("AMF HEVC");
    }
    if caps.has_mediacodec_hevc {
        hw.push("MediaCodec HEVC");
    }

    if hw.is_empty() {
        "CPU encoding only (libx265 / libx264 / libsvtav1)".to_string()
    } else {
        format!("Hardware ready: {}", hw.join(", "))
    }
}

/// Probes a single media file using `ffprobe` and returns structured `MediaInfo`.
pub fn probe_file(ffprobe_path: &str, path: &str) -> Result<MediaInfo, String> {
    let input_path = Path::new(path);
    if !input_path.exists() {
        return Err(format!("File does not exist: {path}"));
    }

    let output = Command::new(ffprobe_path)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            path,
        ])
        .output()
        .map_err(|e| format!("Failed to execute ffprobe: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffprobe failed for {path}: {}", stderr.trim()));
    }

    let json: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Failed to parse ffprobe JSON output: {e}"))?;

    parse_ffprobe_json(path, &json)
}

/// Parses raw `ffprobe -print_format json -show_format -show_streams` JSON into `MediaInfo`.
pub fn parse_ffprobe_json(path: &str, json: &Value) -> Result<MediaInfo, String> {
    let streams = json
        .get("streams")
        .and_then(Value::as_array)
        .ok_or_else(|| "ffprobe output missing 'streams' array".to_string())?;

    let video_stream = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(Value::as_str) == Some("video"))
        .ok_or_else(|| format!("No video stream found in {path}"))?;

    let audio_stream = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(Value::as_str) == Some("audio"));

    let format = json.get("format");

    let file_name = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path)
        .to_string();

    let duration_sec = format
        .and_then(|f| f.get("duration"))
        .and_then(parse_f64)
        .or_else(|| video_stream.get("duration").and_then(parse_f64))
        .unwrap_or(0.0);

    let size_bytes = format
        .and_then(|f| f.get("size"))
        .and_then(parse_u64)
        .or_else(|| std::fs::metadata(path).ok().map(|m| m.len()))
        .unwrap_or(0);

    let width = video_stream
        .get("width")
        .and_then(parse_u64)
        .unwrap_or(0) as u32;
    let height = video_stream
        .get("height")
        .and_then(parse_u64)
        .unwrap_or(0) as u32;

    let fps = video_stream
        .get("avg_frame_rate")
        .and_then(Value::as_str)
        .and_then(parse_fraction)
        .filter(|v| *v > 0.0)
        .or_else(|| {
            video_stream
                .get("r_frame_rate")
                .and_then(Value::as_str)
                .and_then(parse_fraction)
        })
        .unwrap_or(30.0);

    let bitrate_bps = format
        .and_then(|f| f.get("bit_rate"))
        .and_then(parse_u64)
        .or_else(|| video_stream.get("bit_rate").and_then(parse_u64))
        .unwrap_or_else(|| {
            if duration_sec > 0.0 {
                ((size_bytes as f64 * 8.0) / duration_sec).round() as u64
            } else {
                0
            }
        });

    let video_codec = video_stream
        .get("codec_name")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();

    let pix_fmt = video_stream
        .get("pix_fmt")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();

    let color_transfer = video_stream
        .get("color_transfer")
        .and_then(Value::as_str)
        .unwrap_or("");
    let color_primaries = video_stream
        .get("color_primaries")
        .and_then(Value::as_str)
        .unwrap_or("");

    let pix_lower = pix_fmt.to_ascii_lowercase();
    let is_10bit_hdr = pix_lower.contains("10le")
        || pix_lower.contains("10be")
        || pix_lower.contains("p010")
        || pix_lower.contains("12le")
        || color_transfer.eq_ignore_ascii_case("smpte2084")
        || color_transfer.eq_ignore_ascii_case("arib-std-b67")
        || color_primaries.eq_ignore_ascii_case("bt2020");

    let audio_codec = audio_stream
        .and_then(|s| s.get("codec_name"))
        .and_then(Value::as_str)
        .map(|s| s.to_string());
    let audio_bitrate_bps = audio_stream.and_then(|s| s.get("bit_rate")).and_then(parse_u64);
    let has_audio = audio_stream.is_some();

    Ok(MediaInfo {
        path: path.to_string(),
        file_name,
        duration_sec,
        size_bytes,
        width,
        height,
        fps,
        bitrate_bps,
        video_codec,
        pix_fmt,
        is_10bit_hdr,
        audio_codec,
        audio_bitrate_bps,
        has_audio,
    })
}

fn parse_f64(value: &Value) -> Option<f64> {
    if let Some(n) = value.as_f64() {
        Some(n)
    } else {
        value.as_str().and_then(|s| s.parse::<f64>().ok())
    }
}

fn parse_u64(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_u64() {
        Some(n)
    } else {
        value
            .as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .or_else(|| value.as_f64().map(|f| f.max(0.0).round() as u64))
    }
}

fn parse_fraction(raw: &str) -> Option<f64> {
    let mut parts = raw.split('/');
    let num = parts.next()?.parse::<f64>().ok()?;
    let den = parts.next().and_then(|d| d.parse::<f64>().ok()).unwrap_or(1.0);
    if den == 0.0 {
        None
    } else {
        Some(num / den)
    }
}
