//! Passing videos between PABLO's apps on a computer.
//!
//! Each app writes where it was started from to `<data>/vortexmc-apps/<name>`.
//! Another app reads that line and runs it with the files as plain arguments.

use std::path::{Path, PathBuf};
#[cfg(not(target_os = "android"))]
use std::process::{Command, Stdio};

const FOLDER: &str = "vortexmc-apps";

/// Notes where VidSize is. An AppImage runs from a passing mount, so it is the image itself that counts.
pub fn announce(data: &Path) -> std::io::Result<()> {
    let here = match std::env::var_os("APPIMAGE") {
        Some(image) => PathBuf::from(image),
        None => std::env::current_exe()?,
    };
    let folder = data.join(FOLDER);
    std::fs::create_dir_all(&folder)?;
    std::fs::write(folder.join("vidsize"), format!("{}\n", here.display()))
}

/// Where another app was last started from, if it is still there.
pub fn find(data: &Path, app: &str) -> Option<PathBuf> {
    let line = std::fs::read_to_string(data.join(FOLDER).join(app)).ok()?;
    let path = PathBuf::from(line.trim());
    (path.is_absolute() && path.is_file()).then_some(path)
}

/// The videos among the arguments another app, or a file manager, started VidSize with.
pub fn files(args: impl IntoIterator<Item = String>, from: &Path) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| from.join(arg))
        .filter(|path| path.is_dir() || (path.is_file() && crate::commands::is_video(path)))
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

/// Starts another app with these files. One that is already open takes them over itself.
#[cfg(not(target_os = "android"))]
pub fn start(program: &Path, files: &[String]) -> std::io::Result<()> {
    let mut command = Command::new(program);
    command.args(files).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // What an AppImage sets up for itself would send the other app looking inside VidSize.
    if let Some(mount) = std::env::var("APPDIR").ok().filter(|dir| !dir.is_empty()) {
        for (name, value) in std::env::vars() {
            if ["APPDIR", "APPIMAGE", "ARGV0", "OWD"].contains(&name.as_str()) {
                command.env_remove(&name);
            } else if value.contains(&mount) {
                let kept: Vec<_> = value.split(':').filter(|part| !part.is_empty() && !part.starts_with(&mount)).collect();
                if kept.is_empty() {
                    command.env_remove(&name);
                } else {
                    command.env(&name, kept.join(":"));
                }
            }
        }
    }
    let mut child = command.spawn()?;
    // Collected when it closes, so none is left behind as a zombie.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_only_an_app_that_is_still_there() {
        let data = tempfile::tempdir().unwrap();
        announce(data.path()).unwrap();
        assert_eq!(find(data.path(), "vidsize"), Some(std::env::current_exe().unwrap()));
        assert_eq!(find(data.path(), "boxcar"), None);
        std::fs::write(data.path().join(FOLDER).join("boxcar"), "/nowhere/boxcar\n").unwrap();
        assert_eq!(find(data.path(), "boxcar"), None);
    }

    #[test]
    fn takes_the_videos_out_of_the_arguments() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("a b.MP4"), "x").unwrap();
        std::fs::write(folder.path().join("notes.txt"), "x").unwrap();
        let args = ["vidsize", "a b.MP4", "notes.txt", "gone.mp4", "--flag"].map(String::from);
        let found = files(args, folder.path());
        assert_eq!(found, [folder.path().join("a b.MP4").to_string_lossy().into_owned()]);
    }
}
