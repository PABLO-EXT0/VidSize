# VidSize

Smart cross-platform video compressor for **Linux**, **Windows**, and **Android** with a living **Tide** UI (the video is the water, the window is the tank, and you pull the waterline to the size you want), Smart Quality Guard, and an **Ed25519-signed** CI updater feed.

## Features

- **Smart Quality Guard**: Probes source codec, bitrate, resolution, and HDR/10-bit flags before encoding. Enforces a minimum bits-per-pixel (BPP) quality floor, suggests 4K → 1080p downscaling when aggressive profiles risk blocking, and warns/auto-skips already tightly compressed clips.
- **Compression Profiles**: `Large` (archival crisp), `Medium` (smart balanced), `Small` (compact share), and `Target MB` (2-pass VBR).
- **Codec & Audio Controls**: H.265 (HEVC) default with 1-click H.264 (universal) and AV1 (max shrink) overrides, sound that is heavy made lighter by itself (AAC, 128 kbps stereo, 80 mono), or `Keep / Mute`, and optional clip trim.
- **Hardware Acceleration**:
  - **Desktop**: The Linux and Windows release builds include FFmpeg 8.1 (installed as `vidsize-ffmpeg`/`vidsize-ffprobe`), with auto-detected `NVENC`, `VAAPI`, `QSV`, `AMF`, and CPU fallback.
  - **Android**: Native Kotlin AndroidX `Media3 Transformer` / `MediaCodec` hardware encoder plugin.
- **Send to VidSize (Android)**: share one or several videos from a gallery (such as Sleeve) and they are added here, ready to shrink.
- **Non-Destructive Safety**: Outputs to `<stem>_vidsize_<profile>.mp4` (or `Movies/VidSize` on Android) with an opt-in **Delete original after verified output** toggle.
- **Ed25519-Signed Updater Feed**: Protected by a GitHub `release` Environment with required reviewers. See [docs/UPDATER_SETUP.md](docs/UPDATER_SETUP.md).

## Working with the other apps

A finished video, on the main screen or on the Shelf, can be sent to Boxcar, and on a phone to Sleeve or
straight into Sleeve's Locked. Boxcar, Grabbit and Sleeve can send videos to VidSize the same way. On a
computer each app notes where it was started from, so an app is found once it has been opened.

## Development

```bash
npm install
npm run build
npm test
cargo test --workspace
```

The tests and development builds need `ffmpeg` and `ffprobe` on your `PATH`. CI uses the same pinned build that VidSize ships, fetched by `scripts/fetch-ffmpeg-sidecars.sh` (or `.ps1`); other versions can give different results.

### Building a package with FFmpeg inside

```bash
bash scripts/fetch-ffmpeg-sidecars.sh
npx tauri build --bundles deb,appimage --config src-tauri/tauri.bundle.conf.json
```

Without the extra `--config`, the package does not include FFmpeg. The release workflow also restores the original FFmpeg files inside the AppImage after Tauri's packaging tool has modified them. A signed updater build needs the signing key; add `--config '{"bundle":{"createUpdaterArtifacts":false}}'` for an unsigned local build.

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

The desktop packages include unmodified GPL builds of [FFmpeg](https://ffmpeg.org) from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds). Its licence and a source notice are installed with the app.

## Uninstall

Windows: Settings > Apps > Installed apps > VidSize > Uninstall.

## Code signing policy

Windows releases are not signed yet. This project is applying to SignPath Foundation. Once accepted: free code
signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

Author, reviewer and approver: [PABLO-EXT0](https://github.com/PABLO-EXT0)

## Privacy

VidSize has no telemetry and no analytics. Videos are processed on your device and are never uploaded. It uses the
network only to check GitHub for a newer version when it starts or when you ask, and to download an update.
