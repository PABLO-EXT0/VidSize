<#
.SYNOPSIS
  Fetches static GPL FFmpeg and FFprobe binaries (BtbN/FFmpeg-Builds) and places
  them into src-tauri/binaries/ with Tauri target-triple suffixes, named
  vidsize-ffmpeg / vidsize-ffprobe, plus the FFmpeg licence and source notice.

.PARAMETER Target
  Rust/Tauri target triple. Defaults to x86_64-pc-windows-msvc.
#>
param(
  [string]$Target = "x86_64-pc-windows-msvc"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..")
$BinDir = Join-Path $RepoRoot "src-tauri\binaries"

# Pinned FFmpeg 8.1 static GPL build. Use a month-end autobuild tag when you
# update: BtbN keeps those for about two years, but deletes daily ones quickly.
# Update the tag, version and checksums here and in the .sh script together.
$ReleaseTag = "autobuild-2026-11-30-12-45"
$FfmpegVersion = "n8.1.3-1018-g945159fc5b"

switch ($Target) {
  "x86_64-pc-windows-msvc" {
    $ArchiveName = "ffmpeg-$FfmpegVersion-win64-gpl-8.1.zip"
    $Sha256 = "69f58130894c67902d03a475cc3faec8ed621118f803b32a954d430035762264"
  }
  "aarch64-pc-windows-msvc" {
    $ArchiveName = "ffmpeg-$FfmpegVersion-winarm64-gpl-8.1.zip"
    $Sha256 = "2c33782b84f6f6693a6a850a0905cfe570cc49016514c72c4c20b71ae52bfdd8"
  }
  default {
    throw "Unsupported Windows target triple: $Target"
  }
}

$DownloadUrl = "https://github.com/BtbN/FFmpeg-Builds/releases/download/$ReleaseTag/$ArchiveName"
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vidsize-ffmpeg-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
  $ArchivePath = Join-Path $TmpDir $ArchiveName
  Write-Host "Downloading FFmpeg GPL static build for $Target..."
  Invoke-WebRequest -Uri $DownloadUrl -OutFile $ArchivePath -UseBasicParsing

  $Actual = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($Actual -ne $Sha256) {
    throw "SHA-256 mismatch for ${ArchiveName}: expected $Sha256, got $Actual"
  }

  Write-Host "Extracting ffmpeg.exe and ffprobe.exe..."
  Expand-Archive -Path $ArchivePath -DestinationPath $TmpDir -Force

  $FfmpegExe = Get-ChildItem -Path $TmpDir -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
  $FfprobeExe = Get-ChildItem -Path $TmpDir -Recurse -Filter "ffprobe.exe" | Select-Object -First 1

  if (-not $FfmpegExe -or -not $FfprobeExe) {
    throw "Failed to locate ffmpeg.exe or ffprobe.exe inside $ArchiveName"
  }

  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
  $FfmpegOut = Join-Path $BinDir "vidsize-ffmpeg-$Target.exe"
  $FfprobeOut = Join-Path $BinDir "vidsize-ffprobe-$Target.exe"

  Copy-Item -Path $FfmpegExe.FullName -Destination $FfmpegOut -Force
  Copy-Item -Path $FfprobeExe.FullName -Destination $FfprobeOut -Force

  $License = Join-Path $FfmpegExe.Directory.Parent.FullName "LICENSE.txt"
  Copy-Item -Path $License -Destination (Join-Path $BinDir "FFmpeg-LICENSE.txt") -Force
  $Commit = ($FfmpegVersion -split "-g")[-1]
  @"
VidSize ships FFmpeg and FFprobe (as vidsize-ffmpeg and vidsize-ffprobe),
unmodified static GPL builds of FFmpeg $FfmpegVersion. See FFmpeg-LICENSE.txt.

Build: $DownloadUrl
Build scripts: https://github.com/BtbN/FFmpeg-Builds
FFmpeg source: https://github.com/FFmpeg/FFmpeg (commit $Commit)
"@ | Set-Content -Path (Join-Path $BinDir "FFmpeg-NOTICE.txt") -Encoding utf8

  Write-Host "Installed sidecars:"
  Get-Item $FfmpegOut, $FfprobeOut | Format-Table Name, Length
}
finally {
  if (Test-Path $TmpDir) {
    Remove-Item -Path $TmpDir -Recurse -Force
  }
}
