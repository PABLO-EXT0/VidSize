//! Update checker with Ed25519 minisign verification and SHA-256 helper.

use std::collections::HashMap;

use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::models::UpdateInfo;

pub const UPDATE_CHANNEL_URL: &str =
    "https://github.com/PABLO-EXT0/VidSize/releases/download/vidsize-channel/latest.json";

/// Placeholder public key; replace with the real Tauri/minisign Ed25519 public key at release time.
pub const DEFAULT_MINISIGN_PUBKEY: &str = "REPLACE_WITH_ED25519_PUBLIC_KEY_FROM_TAURI_SIGNER";

#[derive(Debug, Deserialize)]
struct LatestManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    platforms: HashMap<String, PlatformAsset>,
}

#[derive(Debug, Deserialize)]
struct PlatformAsset {
    url: String,
    #[serde(default)]
    signature: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
}

/// Returns the platform key used in `latest.json`.
pub fn current_platform_key() -> &'static str {
    if cfg!(target_os = "android") {
        "android-aarch64"
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "windows-x86_64"
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        "linux-x86_64"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "darwin-aarch64"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "darwin-x86_64"
    } else {
        "unknown"
    }
}

/// Verifies a minisign Ed25519 signature over `payload` using a base64 public key string.
pub fn verify_minisign_signature(
    pubkey_b64: &str,
    signature_text: &str,
    payload: &[u8],
) -> Result<(), String> {
    let pk = PublicKey::from_base64(pubkey_b64.trim())
        .map_err(|e| format!("Invalid minisign public key: {e}"))?;
    let sig = Signature::decode(signature_text.trim())
        .map_err(|e| format!("Invalid minisign signature: {e}"))?;
    pk.verify(payload, &sig, false)
        .map_err(|e| format!("Ed25519 signature verification failed: {e}"))
}

/// Computes lowercase hex SHA-256 digest and compares it against `expected_hex`.
pub fn verify_sha256_hex(bytes: &[u8], expected_hex: &str) -> bool {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut actual = String::with_capacity(digest.len() * 2);
    for byte in digest {
        actual.push_str(&format!("{byte:02x}"));
    }
    actual.eq_ignore_ascii_case(expected_hex.trim())
}

/// Fetches the VidSize release manifest and checks whether a newer version is available.
pub async fn check_for_updates(configured_pubkey: Option<&str>) -> Result<UpdateInfo, String> {
    let current_str = env!("CARGO_PKG_VERSION").to_string();
    let platform_key = current_platform_key().to_string();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent(format!("VidSize/{current_str}"))
        .build()
        .map_err(|e| format!("Failed to construct HTTP client: {e}"))?;

    let resp = client
        .get(UPDATE_CHANNEL_URL)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch update manifest: {e}"))?;

    if !resp.status().is_success() {
        return Ok(UpdateInfo {
            available: false,
            current_version: current_str,
            latest_version: None,
            release_notes: None,
            pub_date: None,
            download_url: None,
            signature_verified: false,
            sha256: None,
            platform_key,
            message: format!("Update channel returned HTTP {}", resp.status()),
        });
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read update manifest body: {e}"))?;

    let manifest: LatestManifest = serde_json::from_slice(&raw_bytes)
        .map_err(|e| format!("Failed to parse latest.json: {e}"))?;

    let latest_clean = manifest.version.trim_start_matches('v');
    let current_ver = Version::parse(&current_str)
        .map_err(|e| format!("Invalid current semver '{current_str}': {e}"))?;
    let latest_ver = Version::parse(latest_clean)
        .map_err(|e| format!("Invalid remote semver '{latest_clean}': {e}"))?;

    let available = latest_ver > current_ver;
    let asset = manifest
        .platforms
        .get(&platform_key)
        .or_else(|| manifest.platforms.get("android-aarch64"));

    let mut signature_verified = false;
    let pubkey = configured_pubkey.unwrap_or(DEFAULT_MINISIGN_PUBKEY);
    let pubkey_configured = !pubkey.trim().is_empty() && !pubkey.starts_with("REPLACE_WITH_");

    let mut notes = manifest.notes.clone();
    if let Some(a) = asset {
        if pubkey_configured {
            if let Some(sig) = a.signature.as_deref() {
                if verify_minisign_signature(pubkey, sig, &raw_bytes).is_ok() {
                    signature_verified = true;
                } else if verify_minisign_signature(pubkey, sig, a.url.as_bytes()).is_ok() {
                    signature_verified = true;
                }
            }
        } else if notes.is_none() {
            notes = Some("Release signature key not yet configured in this build.".to_string());
        }
    }

    let message = if available {
        format!("Update {} is available (current {}).", manifest.version, current_str)
    } else {
        format!("You are on the latest version ({current_str}).")
    };

    Ok(UpdateInfo {
        available,
        current_version: current_str,
        latest_version: Some(manifest.version),
        release_notes: notes,
        pub_date: manifest.pub_date,
        download_url: asset.map(|a| a.url.clone()),
        signature_verified,
        sha256: asset.and_then(|a| a.sha256.clone()),
        platform_key,
        message,
    })
}
