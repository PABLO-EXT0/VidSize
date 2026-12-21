use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::CoreError;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MediaInfo {
    pub path: String,
    pub file_name: String,
    pub duration_sec: f64,
    pub size_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bitrate_bps: u64,
    pub video_codec: String,
    pub pix_fmt: String,
    pub is_10bit_hdr: bool,
    pub audio_codec: Option<String>,
    pub audio_bitrate_bps: Option<u64>,
    pub has_audio: bool,
}

/// Parses the JSON output produced by:
/// `ffprobe -v quiet -print_format json -show_format -show_streams <path>`
pub fn parse_ffprobe_json(
    json: &str,
    path: &str,
    size_bytes: u64,
) -> Result<MediaInfo, CoreError> {
    let root: Value = serde_json::from_str(json)?;

    let streams = root
        .get("streams")
        .and_then(Value::as_array)
        .ok_or(CoreError::NoVideoStream)?;

    let video_stream = select_video_stream(streams).ok_or(CoreError::NoVideoStream)?;
    let audio_stream = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(Value::as_str) == Some("audio"));

    let format = root.get("format");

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
        .and_then(parse_fps)
        .filter(|&f| f > 0.0)
        .or_else(|| video_stream.get("r_frame_rate").and_then(parse_fps))
        .unwrap_or(0.0);

    let duration_sec = format
        .and_then(|f| f.get("duration"))
        .and_then(parse_f64)
        .or_else(|| video_stream.get("duration").and_then(parse_f64))
        .unwrap_or(0.0);

    if !duration_sec.is_finite() || duration_sec < 0.0 {
        return Err(CoreError::InvalidDuration(duration_sec));
    }

    let video_codec = video_stream
        .get("codec_name")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_lowercase();

    let pix_fmt = video_stream
        .get("pix_fmt")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_lowercase();

    let color_transfer = video_stream
        .get("color_transfer")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();

    let is_10bit_hdr = is_10bit_or_hdr(&pix_fmt, &color_transfer);

    let bitrate_bps = format
        .and_then(|f| f.get("bit_rate"))
        .and_then(parse_u64)
        .filter(|&b| b > 0)
        .or_else(|| {
            video_stream
                .get("bit_rate")
                .and_then(parse_u64)
                .filter(|&b| b > 0)
        })
        .unwrap_or_else(|| {
            if duration_sec > 0.0 {
                ((size_bytes as f64) * 8.0 / duration_sec).round() as u64
            } else {
                0
            }
        });

    let has_audio = audio_stream.is_some();
    let audio_codec = audio_stream
        .and_then(|s| s.get("codec_name"))
        .and_then(Value::as_str)
        .map(|s| s.to_lowercase());
    let audio_bitrate_bps = audio_stream
        .and_then(|s| s.get("bit_rate"))
        .and_then(parse_u64)
        .filter(|&b| b > 0);

    let file_name = extract_file_name(path);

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

fn select_video_stream(streams: &[Value]) -> Option<&Value> {
    let mut fallback: Option<&Value> = None;
    for stream in streams {
        if stream.get("codec_type").and_then(Value::as_str) != Some("video") {
            continue;
        }
        let attached_pic = stream
            .get("disposition")
            .and_then(|d| d.get("attached_pic"))
            .and_then(parse_u64)
            .unwrap_or(0);
        if attached_pic == 0 {
            return Some(stream);
        }
        if fallback.is_none() {
            fallback = Some(stream);
        }
    }
    fallback
}

fn is_10bit_or_hdr(pix_fmt: &str, color_transfer: &str) -> bool {
    let ten_bit_fmt = pix_fmt.contains("10le")
        || pix_fmt.contains("10be")
        || pix_fmt.contains("p010")
        || pix_fmt.contains("p012")
        || pix_fmt.contains("12le")
        || pix_fmt.contains("12be")
        || pix_fmt.contains("yuv420p10")
        || pix_fmt.contains("yuv422p10")
        || pix_fmt.contains("yuv444p10");
    let hdr_transfer = matches!(color_transfer, "smpte2084" | "arib-std-b67");
    ten_bit_fmt || hdr_transfer
}

fn parse_fps(v: &Value) -> Option<f64> {
    match v {
        Value::String(s) => {
            if let Some((num_s, den_s)) = s.split_once('/') {
                let num: f64 = num_s.trim().parse().ok()?;
                let den: f64 = den_s.trim().parse().ok()?;
                if den > 0.0 && num.is_finite() && den.is_finite() {
                    Some(num / den)
                } else {
                    None
                }
            } else {
                s.trim().parse::<f64>().ok().filter(|f| f.is_finite())
            }
        }
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        _ => None,
    }
}

fn parse_f64(v: &Value) -> Option<f64> {
    match v {
        Value::String(s) => s.trim().parse::<f64>().ok(),
        Value::Number(n) => n.as_f64(),
        _ => None,
    }
}

fn parse_u64(v: &Value) -> Option<u64> {
    match v {
        Value::String(s) => s.trim().parse::<u64>().ok(),
        Value::Number(n) => n
            .as_u64()
            .or_else(|| n.as_f64().filter(|&f| f >= 0.0).map(|f| f as u64)),
        _ => None,
    }
}

pub(crate) fn extract_file_name(path: &str) -> String {
    path.rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_4k_hdr_ffprobe_json() {
        let json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "hevc",
                    "width": 3840,
                    "height": 2160,
                    "pix_fmt": "yuv420p10le",
                    "color_transfer": "smpte2084",
                    "avg_frame_rate": "60000/1001",
                    "r_frame_rate": "60/1",
                    "bit_rate": "25000000"
                },
                {
                    "codec_type": "audio",
                    "codec_name": "aac",
                    "bit_rate": "192000"
                }
            ],
            "format": {
                "duration": "120.5",
                "bit_rate": "25200000"
            }
        }"#;

        let info = parse_ffprobe_json(json, "/videos/clip.mov", 380_000_000).unwrap();
        assert_eq!(info.file_name, "clip.mov");
        assert_eq!(info.width, 3840);
        assert_eq!(info.height, 2160);
        assert_eq!(info.video_codec, "hevc");
        assert_eq!(info.pix_fmt, "yuv420p10le");
        assert!(info.is_10bit_hdr);
        assert!((info.fps - 59.94005994).abs() < 0.01);
        assert!((info.duration_sec - 120.5).abs() < 0.001);
        assert_eq!(info.bitrate_bps, 25_200_000);
        assert!(info.has_audio);
        assert_eq!(info.audio_codec.as_deref(), Some("aac"));
        assert_eq!(info.audio_bitrate_bps, Some(192_000));
    }

    #[test]
    fn skips_attached_pic_and_derives_bitrate() {
        let json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "mjpeg",
                    "width": 500,
                    "height": 500,
                    "disposition": { "attached_pic": 1 }
                },
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1920,
                    "height": 1080,
                    "pix_fmt": "yuv420p",
                    "r_frame_rate": "30/1",
                    "duration": "10.0"
                }
            ],
            "format": {}
        }"#;

        let info = parse_ffprobe_json(json, r"C:\media\demo.mp4", 10_000_000).unwrap();
        assert_eq!(info.file_name, "demo.mp4");
        assert_eq!(info.video_codec, "h264");
        assert_eq!(info.width, 1920);
        assert_eq!(info.height, 1080);
        assert!(!info.is_10bit_hdr);
        assert!(!info.has_audio);
        assert_eq!(info.audio_codec, None);
        assert_eq!(info.bitrate_bps, 8_000_000);
    }

    #[test]
    fn errors_when_no_video_stream() {
        let json = r#"{
            "streams": [
                { "codec_type": "audio", "codec_name": "mp3" }
            ],
            "format": { "duration": "60.0" }
        }"#;

        let err = parse_ffprobe_json(json, "/tmp/audio.mp3", 1_000_000).unwrap_err();
        assert!(matches!(err, CoreError::NoVideoStream));
    }

    #[test]
    fn handles_zero_denominator_fps() {
        let json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1280,
                    "height": 720,
                    "pix_fmt": "yuv420p",
                    "avg_frame_rate": "0/0",
                    "r_frame_rate": "24/1"
                }
            ],
            "format": { "duration": "5.0", "bit_rate": "4000000" }
        }"#;

        let info = parse_ffprobe_json(json, "test.mp4", 2_500_000).unwrap();
        assert!((info.fps - 24.0).abs() < 0.001);
    }

    #[test]
    fn detects_hdr_from_transfer_function() {
        let json = r#"{
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "hevc",
                    "width": 1920,
                    "height": 1080,
                    "pix_fmt": "yuv420p",
                    "color_transfer": "arib-std-b67",
                    "avg_frame_rate": "30/1"
                }
            ],
            "format": { "duration": "10.0", "bit_rate": "8000000" }
        }"#;

        let info = parse_ffprobe_json(json, "hlg.mp4", 10_000_000).unwrap();
        assert!(info.is_10bit_hdr);
    }
}
