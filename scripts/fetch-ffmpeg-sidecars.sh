#!/usr/bin/env bash
set -euo pipefail

# Fetches static GPL FFmpeg and FFprobe binaries (BtbN/FFmpeg-Builds) and places
# them into src-tauri/binaries/ with Tauri target-triple suffixes, named
# vidsize-ffmpeg / vidsize-ffprobe so the .deb does not clash with the
# distribution's own /usr/bin/ffmpeg. Also writes the FFmpeg licence and source
# notice there, which tauri.bundle.conf.json ships with the app.
#
# Usage:
#   bash scripts/fetch-ffmpeg-sidecars.sh [target-triple]
#
# Supported targets:
#   x86_64-unknown-linux-gnu   (default on Linux x86_64)
#   aarch64-unknown-linux-gnu  (default on Linux arm64)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BIN_DIR="$REPO_ROOT/src-tauri/binaries"

detect_target() {
  local arch
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64)
      echo "x86_64-unknown-linux-gnu"
      ;;
    aarch64|arm64)
      echo "aarch64-unknown-linux-gnu"
      ;;
    *)
      echo "Unsupported architecture: $arch" >&2
      exit 1
      ;;
  esac
}

# Pinned FFmpeg 8.1 static GPL build. Use a month-end autobuild tag when you
# update: BtbN keeps those for about two years, but deletes daily ones quickly.
# Update the tag, version and checksums here and in the .ps1 script together.
RELEASE_TAG="autobuild-2026-11-30-12-45"
FFMPEG_VERSION="n8.1.3-1018-g945159fc5b"

TARGET="${1:-$(detect_target)}"

case "$TARGET" in
  x86_64-unknown-linux-gnu)
    ARCHIVE_NAME="ffmpeg-${FFMPEG_VERSION}-linux64-gpl-8.1.tar.xz"
    SHA256="3bd3f0fbc19de29dc1ab395ca8539cd4f202d6a95be6a7ff7a8e2ddb966f92da"
    ;;
  aarch64-unknown-linux-gnu)
    ARCHIVE_NAME="ffmpeg-${FFMPEG_VERSION}-linuxarm64-gpl-8.1.tar.xz"
    SHA256="ecc3b94e08441bbb1d1ed4e1d27c6000d8f8e7069a74661db639b8228fce6fdd"
    ;;
  *)
    echo "Unsupported Linux target triple: $TARGET" >&2
    exit 1
    ;;
esac

DOWNLOAD_URL="https://github.com/BtbN/FFmpeg-Builds/releases/download/${RELEASE_TAG}/${ARCHIVE_NAME}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading FFmpeg GPL static build for $TARGET..."
curl -fsSL --retry 3 -o "$TMP_DIR/$ARCHIVE_NAME" "$DOWNLOAD_URL"

echo "$SHA256  $TMP_DIR/$ARCHIVE_NAME" | sha256sum -c -

echo "Extracting ffmpeg and ffprobe..."
tar -xJf "$TMP_DIR/$ARCHIVE_NAME" -C "$TMP_DIR"

EXTRACTED_BIN_DIR="$(find "$TMP_DIR" -maxdepth 3 -type d -name bin | head -n 1)"
if [ -z "$EXTRACTED_BIN_DIR" ] || [ ! -f "$EXTRACTED_BIN_DIR/ffmpeg" ] || [ ! -f "$EXTRACTED_BIN_DIR/ffprobe" ]; then
  echo "Failed to locate ffmpeg/ffprobe inside archive" >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
FFMPEG_OUT="$BIN_DIR/vidsize-ffmpeg-${TARGET}"
FFPROBE_OUT="$BIN_DIR/vidsize-ffprobe-${TARGET}"
cp "$EXTRACTED_BIN_DIR/ffmpeg" "$FFMPEG_OUT"
cp "$EXTRACTED_BIN_DIR/ffprobe" "$FFPROBE_OUT"
chmod 0755 "$FFMPEG_OUT" "$FFPROBE_OUT"

cp "$(dirname "$EXTRACTED_BIN_DIR")/LICENSE.txt" "$BIN_DIR/FFmpeg-LICENSE.txt"
cat > "$BIN_DIR/FFmpeg-NOTICE.txt" <<EOF
VidSize ships FFmpeg and FFprobe (as vidsize-ffmpeg and vidsize-ffprobe),
unmodified static GPL builds of FFmpeg ${FFMPEG_VERSION}. See FFmpeg-LICENSE.txt.

Build: ${DOWNLOAD_URL}
Build scripts: https://github.com/BtbN/FFmpeg-Builds
FFmpeg source: https://github.com/FFmpeg/FFmpeg (commit ${FFMPEG_VERSION##*-g})
EOF

echo "Installed sidecars:"
ls -lh "$FFMPEG_OUT" "$FFPROBE_OUT"
