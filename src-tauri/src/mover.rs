//! Moves a video, as it is, into the folder shrunk videos go to. The rule all
//! through: the original is only let go once the file is safely in its new
//! place, and nothing already there is ever replaced.

use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::folder;

/// A file written more recently than this may still be arriving.
const SETTLE: Duration = Duration::from_secs(10);
/// How many numbered names are tried before giving up.
const NAMES: u32 = 1000;

const CHANGING: &str =
    "That video is still being written, so it was not moved. Try again when it is complete.";

/// Moves `from` into `folder` and returns where it ended up. `size` is what the
/// video weighed when it was added. `placing` hears each new path before the
/// video appears there.
pub fn move_into(
    from: &Path,
    folder: &Path,
    size: u64,
    placing: impl Fn(&Path),
) -> Result<PathBuf, String> {
    move_with(from, folder, size, placing, |a, b| std::fs::rename(a, b))
}

/// `rename` can be swapped out, so tests can stand in for a second drive.
fn move_with(
    from: &Path,
    folder: &Path,
    size: u64,
    placing: impl Fn(&Path),
    rename: impl Fn(&Path, &Path) -> io::Result<()>,
) -> Result<PathBuf, String> {
    let before = std::fs::metadata(from).map_err(|_| {
        "The video is no longer there. It may have been moved or renamed.".to_string()
    })?;
    if !folder.is_dir() {
        return Err(format!(
            "The folder {} is gone. Choose another one in Settings.",
            folder.display()
        ));
    }
    let here = from.parent().and_then(|p| p.canonicalize().ok());
    if here.is_some() && here == folder.canonicalize().ok() {
        return Err("That video is already in that folder.".into());
    }
    let fresh = before
        .modified()
        .ok()
        .and_then(|m| m.elapsed().ok())
        .is_some_and(|age| age < SETTLE);
    if before.len() != size || fresh || folder::is_unfinished(from) || open_for_writing(from) {
        return Err(CHANGING.into());
    }
    let name = from.file_name().ok_or("That video has no file name")?;

    // On the same drive this is instant and needs no room.
    let target = reserve(folder, Path::new(name))?;
    placing(&target);
    if rename(from, &target).is_ok() {
        return Ok(target);
    }
    // Only the empty file made a moment ago is removed here.
    let _ = std::fs::remove_file(&target);
    copy_across(from, folder, Path::new(name), &before, placing)
}

/// For a second drive, and anywhere else a rename is refused: copy, check, and
/// only then remove the original.
fn copy_across(
    from: &Path,
    folder: &Path,
    name: &Path,
    before: &Metadata,
    placing: impl Fn(&Path),
) -> Result<PathBuf, String> {
    let failed = |e: io::Error| match e.kind() {
        ErrorKind::StorageFull => {
            format!(
                "There is not enough room in {}. The video stays where it was.",
                folder.display()
            )
        }
        _ => format!("The video could not be moved, so it stays where it was: {e}"),
    };
    // Not a video's name, so the watched folder never picks up a half-made copy.
    let part = folder.join(format!(".vidsize-{}.part", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut source = File::open(from).map_err(failed)?;
        let mut copy = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)
            .map_err(failed)?;
        let copied = io::copy(&mut source, &mut copy).map_err(failed)?;
        // The date travels with the video. Not every drive can store it.
        if let Ok(modified) = before.modified() {
            let _ = copy.set_modified(modified);
        }
        copy.sync_all().map_err(failed)?;
        drop((source, copy));

        let after = std::fs::metadata(from).map_err(failed)?;
        if copied != before.len() || !unchanged(before, &after) || open_for_writing(from) {
            return Err(CHANGING.to_string());
        }
        let target = reserve(folder, name)?;
        placing(&target);
        if let Err(e) = std::fs::rename(&part, &target) {
            let _ = std::fs::remove_file(&target);
            return Err(failed(e));
        }
        if let Err(e) = sync_folder(folder).and_then(|()| std::fs::remove_file(from)) {
            // Both would be left. Keep the one that was there to begin with.
            let _ = std::fs::remove_file(&target);
            return Err(failed(e));
        }
        Ok(target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

fn unchanged(a: &Metadata, b: &Metadata) -> bool {
    let time = |m: &Metadata| m.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    a.len() == b.len() && time(a) == time(b)
}

/// Claims a name nothing else has by creating it empty: `clip.mp4`, then
/// `clip (2).mp4` and so on.
fn reserve(folder: &Path, name: &Path) -> Result<PathBuf, String> {
    let stem = name.file_stem().unwrap_or_default();
    for n in 1..=NAMES {
        let mut next = stem.to_owned();
        if n > 1 {
            next.push(format!(" ({n})"));
        }
        if let Some(ext) = name.extension() {
            next.push(".");
            next.push(ext);
        }
        let path = folder.join(next);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            // Windows says this, not "exists", when a folder has the name.
            Err(_) if path.is_dir() => {}
            Err(e) => return Err(format!("VidSize cannot save to {}: {e}", folder.display())),
        }
    }
    Err(format!(
        "{} already has too many videos with that name",
        folder.display()
    ))
}

/// Makes the new name survive a power cut before the old one is removed.
#[cfg(unix)]
fn sync_folder(folder: &Path) -> io::Result<()> {
    match File::open(folder)?.sync_all() {
        // Some network drives cannot do this for a folder.
        Err(e) if matches!(e.kind(), ErrorKind::InvalidInput | ErrorKind::Unsupported) => Ok(()),
        other => other,
    }
}

#[cfg(not(unix))]
fn sync_folder(_folder: &Path) -> io::Result<()> {
    Ok(())
}

/// Whether another program has the file open to write to it. Linux only says so
/// for the person's own programs, which is where downloads come from.
#[cfg(target_os = "linux")]
fn open_for_writing(path: &Path) -> bool {
    let Ok(path) = path.canonicalize() else {
        return false;
    };
    let Ok(processes) = std::fs::read_dir("/proc") else {
        return false;
    };
    processes.flatten().any(|process| {
        let Ok(open) = std::fs::read_dir(process.path().join("fd")) else {
            return false;
        };
        open.flatten().any(|fd| {
            std::fs::read_link(fd.path()).is_ok_and(|to| to == path)
                && std::fs::read_to_string(process.path().join("fdinfo").join(fd.file_name()))
                    .is_ok_and(|info| {
                        let flags = info.lines().find_map(|l| l.strip_prefix("flags:"));
                        // The last two bits: 0 reads, 1 writes, 2 does both.
                        flags
                            .and_then(|f| u32::from_str_radix(f.trim(), 8).ok())
                            .is_some_and(|f| f & 3 != 0)
                    })
        })
    })
}

#[cfg(not(target_os = "linux"))]
fn open_for_writing(path: &Path) -> bool {
    folder::being_written(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLD: Duration = Duration::from_secs(3600);

    fn file(path: &Path, content: &[u8]) {
        std::fs::write(path, content).unwrap();
        let handle = File::options().write(true).open(path).unwrap();
        handle.set_modified(SystemTime::now() - OLD).unwrap();
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut all: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        all.sort();
        all
    }

    fn other_drive(_: &Path, _: &Path) -> io::Result<()> {
        Err(ErrorKind::CrossesDevices.into())
    }

    fn dirs() -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
        let (from, to) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let clip = from.path().join("clip.mp4");
        file(&clip, b"the video");
        (from, to, clip)
    }

    #[test]
    fn moves_the_video_and_says_where_first() {
        let (from, to, clip) = dirs();
        let said = std::cell::RefCell::new(Vec::new());
        let at = move_into(&clip, to.path(), 9, |p| {
            said.borrow_mut().push(p.to_path_buf())
        })
        .unwrap();
        assert_eq!(at, to.path().join("clip.mp4"));
        assert_eq!(said.borrow().as_slice(), std::slice::from_ref(&at));
        assert_eq!(std::fs::read(at).unwrap(), b"the video");
        assert!(names(from.path()).is_empty());
    }

    #[test]
    fn never_replaces_what_is_there() {
        for across in [false, true] {
            let (_from, to, clip) = dirs();
            file(&to.path().join("clip.mp4"), b"someone else");
            std::fs::create_dir(to.path().join("clip (2).mp4")).unwrap();
            let at = if across {
                move_with(&clip, to.path(), 9, |_| {}, other_drive)
            } else {
                move_into(&clip, to.path(), 9, |_| {})
            };
            assert_eq!(at.unwrap(), to.path().join("clip (3).mp4"));
            assert_eq!(
                std::fs::read(to.path().join("clip.mp4")).unwrap(),
                b"someone else"
            );
            assert_eq!(
                std::fs::read(to.path().join("clip (3).mp4")).unwrap(),
                b"the video"
            );
        }
    }

    #[test]
    fn a_second_drive_gets_a_whole_copy_with_the_same_date() {
        let (from, to, clip) = dirs();
        let date = std::fs::metadata(&clip).unwrap().modified().unwrap();
        let at = move_with(&clip, to.path(), 9, |_| {}, other_drive).unwrap();
        assert_eq!(std::fs::read(&at).unwrap(), b"the video");
        assert_eq!(std::fs::metadata(&at).unwrap().modified().unwrap(), date);
        assert!(names(from.path()).is_empty());
        assert_eq!(names(to.path()), ["clip.mp4"]);
    }

    #[test]
    fn a_video_that_changes_during_the_copy_stays() {
        let (from, to, clip) = dirs();
        // The size and date were noted before more arrived.
        let before = std::fs::metadata(&clip).unwrap();
        file(&clip, b"the video, and more");
        let error =
            copy_across(&clip, to.path(), Path::new("clip.mp4"), &before, |_| {}).unwrap_err();
        assert_eq!(error, CHANGING);
        assert_eq!(names(from.path()), ["clip.mp4"]);
        assert!(names(to.path()).is_empty());
    }

    #[test]
    fn leaves_a_download_alone() {
        let (from, to, clip) = dirs();
        let refused = |size| move_into(&clip, to.path(), size, |_| {}).unwrap_err();
        // Another size than when it was added.
        assert_eq!(refused(4), CHANGING);
        // Its downloader's note beside it.
        let note = from.path().join("clip.mp4.part");
        std::fs::write(&note, b"x").unwrap();
        assert_eq!(refused(9), CHANGING);
        std::fs::remove_file(note).unwrap();
        // Written just now.
        std::fs::write(&clip, b"the video").unwrap();
        assert_eq!(refused(9), CHANGING);
        assert!(names(to.path()).is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn leaves_a_file_another_program_is_writing() {
        let (_from, to, clip) = dirs();
        let writer = File::options().append(true).open(&clip).unwrap();
        assert_eq!(
            move_into(&clip, to.path(), 9, |_| {}).unwrap_err(),
            CHANGING
        );
        drop(writer);
        let _reader = File::open(&clip).unwrap();
        move_into(&clip, to.path(), 9, |_| {}).unwrap();
    }

    #[test]
    fn says_why_when_there_is_nowhere_to_go() {
        let (from, to, clip) = dirs();
        let gone = to.path().join("unplugged");
        assert!(move_into(&clip, &gone, 9, |_| {})
            .unwrap_err()
            .contains("is gone"));
        assert!(!gone.exists());
        assert!(move_into(&clip, from.path(), 9, |_| {})
            .unwrap_err()
            .contains("already in"));
        assert_eq!(names(from.path()), ["clip.mp4"]);
    }

    /// Run by hand against a real second drive: `VIDSIZE_OTHER_DRIVE=/dev/shm cargo test real_second -- --ignored`
    #[test]
    #[ignore]
    fn real_second_drive_and_a_full_one() {
        let other = PathBuf::from(std::env::var("VIDSIZE_OTHER_DRIVE").unwrap());
        let (from, _to, clip) = dirs();
        let size: usize = std::env::var("VIDSIZE_BYTES").map_or(9, |v| v.parse().unwrap());
        file(&clip, &vec![7; size]);
        let result = move_into(&clip, &other, size as u64, |_| {});
        println!(
            "{result:?} left in source: {:?}, in other: {:?}",
            names(from.path()),
            names(&other)
        );
    }
}
