//! The folder VidSize keeps an eye on: which videos in it are complete and may
//! be offered. The interface asks again every few seconds, which also covers
//! network drives and folders added later, where change notices are unreliable.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use crate::models::{FolderFile, FolderScan};

/// How long a file that was just written has to stay as it is.
const SETTLE: Duration = Duration::from_secs(10);
/// A file untouched for this long is complete when first seen.
const OLD: Duration = Duration::from_secs(60);
/// Downloaders keep one of these beside a file they have not finished.
const UNFINISHED: &[&str] = &[
    ".part",
    ".parts",
    ".crdownload",
    ".aria2",
    ".ytdl",
    ".download",
];

struct Sighting {
    size: u64,
    modified: SystemTime,
    since: Instant,
    changed: bool,
}

#[derive(Default)]
pub struct Watch(Mutex<HashMap<PathBuf, Sighting>>);

impl Watch {
    /// Sorts the videos found into those ready to add and those still arriving.
    /// `done` says which ones VidSize has already finished with.
    pub fn scan(
        &self,
        found: Vec<PathBuf>,
        done: impl Fn(&str, u64) -> bool,
        now: Instant,
    ) -> FolderScan {
        let mut seen = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut scan = FolderScan::default();
        for path in found {
            let Ok(meta) = std::fs::metadata(&path) else {
                continue;
            };
            let (size, modified) = (
                meta.len(),
                meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            );
            let text = path.to_string_lossy().into_owned();
            if is_ours(&path) || is_working_file(&path) || done(&text, size) {
                continue;
            }
            let sighting = seen.entry(path.clone()).or_insert(Sighting {
                size,
                modified,
                since: now,
                changed: false,
            });
            if sighting.size != size || sighting.modified != modified {
                *sighting = Sighting {
                    size,
                    modified,
                    since: now,
                    changed: true,
                };
            }
            let old = !sighting.changed && modified.elapsed().is_ok_and(|age| age >= OLD);
            let settled = old || now.duration_since(sighting.since) >= SETTLE;
            if size > 0 && settled && !is_unfinished(&path) && !being_written(&path) {
                let stamp = modified
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .map_or(0, |d| d.as_millis() as u64);
                scan.ready.push(FolderFile {
                    path: text,
                    size,
                    modified: stamp,
                });
            } else {
                scan.waiting += 1;
            }
        }
        scan
    }
}

/// A copy VidSize made itself, or one it is still making.
fn is_ours(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    [
        "_vidsize_large",
        "_vidsize_medium",
        "_vidsize_small",
        "_vidsize_custom",
    ]
    .iter()
    .any(|mark| name.contains(mark))
}

/// The pieces yt-dlp and the like leave around until they join them: `name.f137.mp4`, `name.temp.mp4`.
fn is_working_file(path: &Path) -> bool {
    let stem = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let Some((_, last)) = stem.rsplit_once('.') else {
        return false;
    };
    last == "temp"
        || last
            .strip_prefix('f')
            .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
}

pub(crate) fn is_unfinished(path: &Path) -> bool {
    UNFINISHED.iter().any(|end| {
        let mut name = path.as_os_str().to_owned();
        name.push(end);
        Path::new(&name).exists()
    })
}

/// Windows can say whether another program still has the file open for writing.
#[cfg(windows)]
pub(crate) fn being_written(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ: u32 = 1;
    std::fs::OpenOptions::new()
        .read(true)
        .share_mode(SHARE_READ)
        .open(path)
        .is_err()
}

#[cfg(not(windows))]
pub(crate) fn being_written(_path: &Path) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(path: &Path, bytes: usize, age: Duration) {
        std::fs::write(path, vec![0; bytes]).unwrap();
        let handle = std::fs::File::options().write(true).open(path).unwrap();
        handle.set_modified(SystemTime::now() - age).unwrap();
    }

    fn names(scan: &FolderScan) -> Vec<&str> {
        scan.ready
            .iter()
            .map(|f| Path::new(&f.path).file_name().unwrap().to_str().unwrap())
            .collect()
    }

    #[test]
    fn a_new_file_waits_until_it_stops_changing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        file(&path, 10, Duration::ZERO);
        let (watch, start) = (Watch::default(), Instant::now());
        let scan = |at| {
            watch.scan(
                vec![path.clone()],
                |_, _| false,
                start + Duration::from_secs(at),
            )
        };
        assert_eq!(scan(0).waiting, 1);
        file(&path, 20, Duration::ZERO);
        assert_eq!(scan(8).waiting, 1);
        assert_eq!(scan(17).waiting, 1);
        assert_eq!(names(&scan(18)), ["clip.mp4"]);
    }

    #[test]
    fn leaves_out_what_is_unfinished_or_finished_with() {
        let dir = tempfile::tempdir().unwrap();
        let all = [
            "old.mp4",
            "removed.mp4",
            "half.mp4",
            "old_vidsize_small.mp4",
            "video.f137.mp4",
            "video.temp.mp4",
            "empty.mp4",
        ];
        for name in all {
            file(
                &dir.path().join(name),
                if name == "empty.mp4" { 0 } else { 10 },
                OLD * 2,
            );
        }
        std::fs::write(dir.path().join("half.mp4.part"), b"x").unwrap();
        let found = all.iter().map(|n| dir.path().join(n)).collect();
        let scan = Watch::default().scan(
            found,
            |p, size| p.ends_with("removed.mp4") && size == 10,
            Instant::now(),
        );
        assert_eq!(names(&scan), ["old.mp4"]);
        assert_eq!(scan.waiting, 2);
    }
}
