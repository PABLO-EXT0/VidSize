# VidSize Updater & Release Signing Setup

This guide walks `PABLO-EXT0` through configuring the Ed25519 signing keypair, Android release keystore, GitHub `release` approval environment, and repository secrets so that **only human-approved CI builds** can sign artifacts and publish to `vidsize-channel/latest.json`.

---

## 1. Generate the Tauri Ed25519 Signing Keypair

From the repository root, run:

```bash
npx tauri signer generate -w ~/.tauri/vidsize.key
```

You will be prompted for an optional password:
- Store `~/.tauri/vidsize.key` (private key) securely and **never commit it**.
- Save the generated public key (`~/.tauri/vidsize.key.pub`).
- If you set a password, keep it for the `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secret below. If you left it blank, leave that secret empty or omit it.

---

## 2. Update `src-tauri/tauri.conf.json`

Copy the entire contents of `~/.tauri/vidsize.key.pub` (single-line base64 string) into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`:

```json
{
  "plugins": {
    "updater": {
      "pubkey": "<PASTE_CONTENTS_OF_vidsize.key.pub_HERE>",
      "endpoints": [
        "https://github.com/PABLO-EXT0/VidSize/releases/download/vidsize-channel/latest.json"
      ]
    }
  }
}
```

Commit and push this public-key update to `main`.

---

## 3. Generate (or Reuse) an Android Release Keystore

If you do not already have a release keystore for `com.vidsize.app`:

```bash
keytool -genkey -v \
  -keystore ~/.tauri/vidsize-release.jks \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -alias vidsize
```

Base64-encode the keystore without line wraps for GitHub Secrets:

```bash
base64 -w 0 ~/.tauri/vidsize-release.jks
```

*(On macOS use `base64 -i ~/.tauri/vidsize-release.jks | tr -d '\n'`.)*

---

## 4. Configure the `release` GitHub Environment (Approval Gate)

The `publish` job in `.github/workflows/release.yml` declares `environment: release`. Build jobs (`build-linux`, `build-windows`, `build-android`) produce **unsigned** artifacts with zero access to signing keys.

1. Open **GitHub → `PABLO-EXT0/VidSize` → Settings → Environments**.
2. Click **New environment** and name it exactly `release`.
3. Under **Deployment protection rules**:
   - Enable **Required reviewers**.
   - Add **`PABLO-EXT0`**.
4. Under **Deployment branches and tags**:
   - Select **Selected branches and tags** → add rule `main`.
5. Click **Save protection rules**.

From this point on, every release run pauses before `publish` until `PABLO-EXT0` explicitly clicks **Review deployments → Approve and deploy**.

---

## 5. Add Required Environment Secrets

Inside the **`release`** environment (**Settings → Environments → release → Environment secrets**), add:

| Secret Name | Value |
| :--- | :--- |
| `TAURI_SIGNING_PRIVATE_KEY` | Full contents of `~/.tauri/vidsize.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for `~/.tauri/vidsize.key` (leave empty if unencrypted) |
| `ANDROID_KEYSTORE_BASE64` | Single-line base64 string of `vidsize-release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password (`-storepass`) |
| `ANDROID_KEY_ALIAS` | Key alias (e.g. `vidsize`) |
| `ANDROID_KEY_PASSWORD` | Key password (`-keypass`) |

> Putting these secrets on the `release` environment (rather than repo-wide secrets) ensures that neither pull requests nor unapproved build jobs can ever read them.

---

## 6. How Publishing & Verification Works

1. Pushing to `main` (or running **Actions → VidSize Build & Release → Run workflow** with `publish: true`) runs:
   - `prepare`: computes `0.1.${GITHUB_RUN_NUMBER}`, tag `vidsize-v${VERSION}`, and release notes.
   - `build-linux`: fetches the pinned FFmpeg (checked by SHA-256), stamps version, runs tests, builds unsigned `AppImage` (repacked with native-lib `AppRun`) and `.deb` with FFmpeg inside, and checks that both programs are there and run.
   - `build-windows`: fetches the pinned FFmpeg, stamps version, builds unsigned NSIS `setup.exe` with FFmpeg inside, installs it silently and runs both programs.
   - `build-android`: builds unsigned `aarch64` release APK.
2. GitHub pauses the `publish` job awaiting approval from `PABLO-EXT0`.
3. Once approved, `publish`:
   - Downloads all three platform artifacts.
   - Aligns and signs the APK with `apksigner`, verifies package `com.vidsize.app` and `versionName`, and writes `.sha256`.
   - Signs the Linux `AppImage`, Windows `setup.exe`, and Android `APK` with Ed25519 minisign (`npx @tauri-apps/cli@^2 signer sign`).
   - Generates unified `latest.json` containing `linux-x86_64`, `windows-x86_64`, and `android-aarch64` entries.
   - Creates the versioned GitHub Release `vidsize-v${VERSION}` and atomically updates the prerelease `vidsize-channel/latest.json`.
   - Verifies both `releases/latest/download/latest.json` and `releases/download/vidsize-channel/latest.json` serve the new version with valid URLs, signatures, and APK SHA-256.

---

## 7. Local Validation Commands

Verify workflow YAML and sidecar script syntax locally before pushing:

```bash
python3 -c "import yaml, glob; [yaml.safe_load(open(f)) for f in glob.glob('.github/workflows/*.yml')]"
bash -n scripts/fetch-ffmpeg-sidecars.sh
```

To move to a newer FFmpeg, change the release tag, version and SHA-256 values in both fetch scripts. Pick a month-end `autobuild-` tag from BtbN/FFmpeg-Builds, because daily tags are deleted much sooner. Its `checksums.sha256` file lists the values.
