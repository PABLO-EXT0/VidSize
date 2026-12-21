# VidSize

Smart cross-platform video compressor for **Linux**, **Windows**, and **Android** with a **Smoked Obsidian Gold** smart-glass UI (**Direction A: Obsidian Prism Studio**), Smart Quality Guard, and an **Ed25519-signed** CI updater feed.

## Features

- **Smart Quality Guard**: Probes source codec, bitrate, resolution, and HDR/10-bit flags before encoding. Enforces a minimum bits-per-pixel (BPP) quality floor, suggests 4K → 1080p downscaling when aggressive profiles risk blocking, and warns/auto-skips already tightly compressed clips.
- **Compression Profiles**: `Large` (archival crisp), `Medium` (smart balanced), `Small` (compact share), and `Target MB` (2-pass VBR).
- **Codec & Audio Controls**: H.265 (HEVC) default with 1-click H.264 (universal) and AV1 (max shrink) overrides, audio `Keep / Compress / Mute`, and optional clip trim.
- **Hardware Acceleration**:
  - **Desktop**: Bundled `ffmpeg`/`ffprobe` sidecar with auto-detected `NVENC`, `VAAPI`, `QSV`, `AMF`, and CPU fallback.
  - **Android**: Native Kotlin AndroidX `Media3 Transformer` / `MediaCodec` hardware encoder plugin.
- **Non-Destructive Safety**: Outputs to `<stem>_vidsize_<profile>.mp4` (or `Movies/VidSize` on Android) with an opt-in **Delete original after verified output** toggle.
- **Ed25519-Signed Updater Feed**: Protected by a GitHub `release` Environment with required reviewers. See [docs/UPDATER_SETUP.md](docs/UPDATER_SETUP.md).

## Development

```bash
npm install
npm run build
npm test
cargo test --workspace
```

### Tauri Desktop

```bash
npm run tauri dev
```

On Linux Wayland/NVIDIA setups if WebKit needs DMABUF disabled:

```bash
npm run tauri:dev:linux
```

## License

GNU General Public License v3.0 — see [LICENSE](LICENSE).
