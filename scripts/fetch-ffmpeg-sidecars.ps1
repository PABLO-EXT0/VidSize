<#
.SYNOPSIS
  Fetches static GPL FFmpeg and FFprobe binaries (BtbN/FFmpeg-Builds) and places
  them into src-tauri/binaries/ with Tauri target-triple suffixes.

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

switch ($Target) {
  "x86_64-pc-windows-msvc" {
    $ArchiveName = "ffmpeg-master-latest-win64-gpl.zip"
  }
  "aarch64-pc-windows-msvc" {
    $ArchiveName = "ffmpeg-master-latest-winarm64-gpl.zip"
  }
  default {
    throw "Unsupported Windows target triple: $Target"
  }
}

$DownloadUrl = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/$ArchiveName"
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("vidsize-ffmpeg-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
  $ArchivePath = Join-Path $TmpDir $ArchiveName
  Write-Host "Downloading FFmpeg GPL static build for $Target..."
  Invoke-WebRequest -Uri $DownloadUrl -OutFile $ArchivePath -UseBasicParsing

  Write-Host "Extracting ffmpeg.exe and ffprobe.exe..."
  Expand-Archive -Path $ArchivePath -DestinationPath $TmpDir -Force

  $FfmpegExe = Get-ChildItem -Path $TmpDir -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
  $FfprobeExe = Get-ChildItem -Path $TmpDir -Recurse -Filter "ffprobe.exe" | Select-Object -First 1

  if (-not $FfmpegExe -or -not $FfprobeExe) {
    throw "Failed to locate ffmpeg.exe or ffprobe.exe inside $ArchiveName"
  }

  New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
  $FfmpegOut = Join-Path $BinDir "ffmpeg-$Target.exe"
  $FfprobeOut = Join-Path $BinDir "ffprobe-$Target.exe"

  Copy-Item -Path $FfmpegExe.FullName -Destination $FfmpegOut -Force
  Copy-Item -Path $FfprobeExe.FullName -Destination $FfprobeOut -Force

  Write-Host "Installed sidecars:"
  Get-Item $FfmpegOut, $FfprobeOut | Format-Table Name, Length
}
finally {
  if (Test-Path $TmpDir) {
    Remove-Item -Path $TmpDir -Recurse -Force
  }
}
