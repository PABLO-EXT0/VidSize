use serde_json::Value;

use crate::types::MediaInfo;
use crate::CoreError;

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

    let coded_width = video_stream
        .get("width")
        .and_then(parse_u64)
        .unwrap_or(0) as u32;
    let coded_height = video_stream
        .get("height")
        .and_then(parse_u64)
        .unwrap_or(0) as u32;
    // Phones store upright video sideways with a note to turn it.
    let (width, height) = if is_sideways(video_stream) {
        (coded_height, coded_width)
    } else {
        (coded_width, coded_height)
    };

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
        .filter(|d| d.is_finite() && *d > 0.0)
        .unwrap_or(0.0);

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

    let is_hdr = matches!(color_transfer.as_str(), "smpte2084" | "arib-std-b67");
    let is_10bit = is_high_depth(&pix_fmt);
    let is_interlaced = video_stream
        .get("field_order")
        .and_then(Value::as_str)
        .is_some_and(|f| matches!(f, "tt" | "bb" | "tb" | "bt"));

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
        is_10bit,
        is_hdr,
        is_interlaced,
        video_stream: video_stream.get("index").and_then(parse_u64).unwrap_or(0) as u32,
        has_audio,
        audio_codec,
        audio_bitrate_bps,
        audio_channels: audio_stream
            .and_then(|s| s.get("channels"))
            .and_then(parse_u64)
            .unwrap_or(0) as u32,
        audio_tracks: count_streams(streams, "audio"),
        subtitle_tracks: count_streams(streams, "subtitle"),
    })
}

/// The first moving picture. Cover art does not count, so a song with a cover is not a video.
fn select_video_stream(streams: &[Value]) -> Option<&Value> {
    streams.iter().find(|s| {
        s.get("codec_type").and_then(Value::as_str) == Some("video")
            && s.get("disposition")
                .and_then(|d| d.get("attached_pic"))
                .and_then(parse_u64)
                .unwrap_or(0)
                == 0
    })
}

fn count_streams(streams: &[Value], kind: &str) -> u32 {
    streams
        .iter()
        .filter(|s| s.get("codec_type").and_then(Value::as_str) == Some(kind))
        .count() as u32
}

fn is_sideways(stream: &Value) -> bool {
    let from_matrix = stream
        .get("side_data_list")
        .and_then(Value::as_array)
        .and_then(|list| list.iter().find_map(|d| d.get("rotation").and_then(parse_f64)));
    let from_tag = stream
        .get("tags")
        .and_then(|t| t.get("rotate"))
        .and_then(parse_f64);
    from_matrix
        .or(from_tag)
        .is_some_and(|deg| (deg.abs() / 90.0).round() as i64 % 2 == 1)
}

fn is_high_depth(pix_fmt: &str) -> bool {
    ["10le", "10be", "12le", "12be", "p010", "p012", "p210", "p016"]
        .iter()
        .any(|depth| pix_fmt.contains(depth))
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
        assert!(info.is_10bit && info.is_hdr);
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
        assert!(!info.is_10bit && !info.is_hdr);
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
        assert!(info.is_hdr && !info.is_10bit);
    }

    #[test]
    fn upright_phone_video_is_taller_than_wide() {
        for side in [
            r#""side_data_list": [{ "side_data_type": "Display Matrix", "rotation": -90 }]"#,
            r#""tags": { "rotate": "270" }"#,
        ] {
            let json = format!(
                r#"{{"streams":[{{"codec_type":"video","codec_name":"hevc","width":3840,"height":2160,{side}}}],"format":{{"duration":"5"}}}}"#
            );
            let info = parse_ffprobe_json(&json, "IMG_1.mov", 1_000).unwrap();
            assert_eq!((info.width, info.height), (2160, 3840));
        }
    }

    #[test]
    fn a_song_with_cover_art_is_not_a_video() {
        let json = r#"{"streams":[
            {"codec_type":"audio","codec_name":"mp3"},
            {"codec_type":"video","codec_name":"mjpeg","width":500,"height":500,"disposition":{"attached_pic":1}}
        ],"format":{"duration":"200"}}"#;
        assert!(matches!(parse_ffprobe_json(json, "song.mp3", 1), Err(CoreError::NoVideoStream)));
    }
}
