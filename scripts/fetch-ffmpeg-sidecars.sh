#!/usr/bin/env bash
set -euo pipefail

# Fetches static GPL FFmpeg and FFprobe binaries (BtbN/FFmpeg-Builds) and places
# them into src-tauri/binaries/ with Tauri target-triple suffixes.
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

TARGET="${1:-$(detect_target)}"

case "$TARGET" in
  x86_64-unknown-linux-gnu)
    ARCHIVE_NAME="ffmpeg-master-latest-linux64-gpl.tar.xz"
    ;;
  aarch64-unknown-linux-gnu)
    ARCHIVE_NAME="ffmpeg-master-latest-linuxarm64-gpl.tar.xz"
    ;;
  *)
    echo "Unsupported Linux target triple: $TARGET" >&2
    exit 1
    ;;
esac

DOWNLOAD_URL="https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/${ARCHIVE_NAME}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading FFmpeg GPL static build for $TARGET..."
curl -fsSL -o "$TMP_DIR/$ARCHIVE_NAME" "$DOWNLOAD_URL"

echo "Extracting ffmpeg and ffprobe..."
tar -xJf "$TMP_DIR/$ARCHIVE_NAME" -C "$TMP_DIR"

EXTRACTED_BIN_DIR="$(find "$TMP_DIR" -maxdepth 3 -type d -name bin | head -n 1)"
if [ -z "$EXTRACTED_BIN_DIR" ] || [ ! -f "$EXTRACTED_BIN_DIR/ffmpeg" ] || [ ! -f "$EXTRACTED_BIN_DIR/ffprobe" ]; then
  echo "Failed to locate ffmpeg/ffprobe inside archive" >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
cp "$EXTRACTED_BIN_DIR/ffmpeg" "$BIN_DIR/ffmpeg-${TARGET}"
cp "$EXTRACTED_BIN_DIR/ffprobe" "$BIN_DIR/ffprobe-${TARGET}"
chmod 0755 "$BIN_DIR/ffmpeg-${TARGET}" "$BIN_DIR/ffprobe-${TARGET}"

echo "Installed sidecars:"
ls -lh "$BIN_DIR/ffmpeg-${TARGET}" "$BIN_DIR/ffprobe-${TARGET}"
