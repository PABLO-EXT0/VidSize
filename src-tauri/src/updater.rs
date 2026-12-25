//! Looking for a newer version. Computers install through Tauri's updater,
//! which checks the signature itself. Android downloads the APK, and this
//! module checks it against the same key before Android is asked to install it.

use std::collections::HashMap;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::models::UpdateInfo;

pub const FEED: &str =
    "https://github.com/PABLO-EXT0/VidSize/releases/download/vidsize-channel/latest.json";
pub const DOWNLOAD_PAGE: &str = "https://github.com/PABLO-EXT0/VidSize/releases/latest";

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    pub version: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub pub_date: Option<String>,
    #[serde(default)]
    pub platforms: HashMap<String, Asset>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub url: String,
    #[serde(default)]
    pub signature: String,
    #[serde(default)]
    pub sha256: Option<String>,
}

pub fn platform_key() -> String {
    // Tauri's feed calls these `darwin` and `armv7`.
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        os => os,
    };
    let arch = match std::env::consts::ARCH {
        "arm" => "armv7",
        arch => arch,
    };
    format!("{os}-{arch}")
}

fn client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(timeout)
        .user_agent("VidSize")
        .build()
        .map_err(|e| format!("The update check could not start: {e}"))
}

pub async fn fetch_manifest() -> Result<Manifest, String> {
    let offline = |_| "VidSize could not reach the update page. Check your connection.".to_string();
    let response = client(Duration::from_secs(12))?
        .get(FEED)
        .send()
        .await
        .map_err(offline)?;
    if !response.status().is_success() {
        return Err(format!(
            "The update page answered with an error ({})",
            response.status().as_u16()
        ));
    }
    serde_json::from_slice(&response.bytes().await.map_err(offline)?)
        .map_err(|_| "The update page sent something VidSize does not understand".to_string())
}

pub fn compare(
    manifest: &Manifest,
    current: &str,
    platform: &str,
    can_install: bool,
) -> Result<UpdateInfo, String> {
    let parse = |v: &str| {
        Version::parse(v.trim_start_matches('v'))
            .map_err(|e| format!("Bad version number {v}: {e}"))
    };
    let newer = parse(&manifest.version)? > parse(current)?;
    Ok(UpdateInfo {
        current_version: current.to_string(),
        latest_version: manifest.version.clone(),
        update_available: newer && manifest.platforms.contains_key(platform),
        release_notes: manifest.notes.clone().unwrap_or_default(),
        published_at: manifest.pub_date.clone(),
        can_install,
        download_page: DOWNLOAD_PAGE.to_string(),
    })
}

/// Checks a download against the release key. `key` and `signature` are in the
/// form Tauri writes them: base64 around a minisign text file.
pub fn verify(bytes: &[u8], asset: &Asset, key: &str) -> Result<(), String> {
    let unwrap = |s: &str| {
        STANDARD
            .decode(s.trim())
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .ok_or("The update's signature is unreadable")
    };
    let key = PublicKey::decode(&unwrap(key)?).map_err(|e| format!("Bad release key: {e}"))?;
    let signature =
        Signature::decode(&unwrap(&asset.signature)?).map_err(|e| format!("Bad signature: {e}"))?;
    key.verify(bytes, &signature, true)
        .map_err(|_| "This update was not signed by VidSize, so it was not installed")?;
    if let Some(expected) = &asset.sha256 {
        let actual: String = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if !actual.eq_ignore_ascii_case(expected.trim()) {
            return Err("The update did not download correctly. Try again.".into());
        }
    }
    Ok(())
}

/// Downloads the file for `platform` and returns it only if it is genuine.
pub async fn download_verified(
    manifest: &Manifest,
    platform: &str,
    key: &str,
) -> Result<Vec<u8>, String> {
    let asset = manifest
        .platforms
        .get(platform)
        .ok_or("There is no update for this device yet")?;
    let failed = |_| "The update did not finish downloading. Try again.".to_string();
    let response = client(Duration::from_secs(900))?
        .get(&asset.url)
        .send()
        .await
        .map_err(failed)?;
    if !response.status().is_success() {
        return Err(format!(
            "The update could not be downloaded ({})",
            response.status().as_u16()
        ));
    }
    let bytes = response.bytes().await.map_err(failed)?.to_vec();
    verify(&bytes, asset, key)?;
    Ok(bytes)
}
