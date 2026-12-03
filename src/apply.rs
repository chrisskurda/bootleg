//! Carry out a plan (device format §4): journal first, copies to `.bootleg-tmp` then renamed, manifest
//! updated after each file, compacted at the end. Safe to interrupt at any point.
use crate::config::{Mode, FORMAT};
use crate::journal::{self, tmp_of, Intent};
use crate::manifest::{Entry, Kind};
use crate::plan::{Op, Plan};
use crate::{hash_file, hex, io_err, now, Device, Error, Result};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

/// Progress and cancellation. `()` is a silent, never-cancelled progress.
pub trait Progress {
    fn step(&mut self, _done: usize, _total: usize, _what: &str) {}
    fn cancelled(&self) -> bool {
        false
    }
}
impl Progress for () {}

/// Converts audio for players that can't play the source (the desktop passes its transcoder).
pub trait Transcoder {
    /// Write `src` converted to `target` (e.g. `mp3-v0`, `aac-256`, `alac`) at `dest`, tags and cover kept.
    fn transcode(&self, src: &Path, dest: &Path, target: &str) -> std::result::Result<(), String>;
}

#[derive(Debug, Default)]
pub struct Report {
    pub copied: usize,
    pub transcoded: usize,
    pub deleted: usize,
    pub playlists: usize,
    pub bytes: u64,
    /// (path, error); the sync carries on past single-file failures
    pub failed: Vec<(String, String)>,
    /// files that read back wrong once and were written again (a medium that does this is worth testing)
    pub rewritten: usize,
    pub cancelled: bool,
    /// macOS `._` companions of bootleg's own files removed (appledouble.rs)
    pub companions_removed: usize,
}

/// Copy `src` (or just `range` = (offset, length) of it) to `dest`, hashing what was written.
fn copy_hashing(src: &Path, range: Option<(u64, u64)>, dest: &Path) -> Result<(u64, String)> {
    let mut i = std::fs::File::open(src).map_err(|e| io_err(src, e))?;
    let mut left = u64::MAX;
    if let Some((off, len)) = range {
        i.seek(SeekFrom::Start(off)).map_err(|e| io_err(src, e))?;
        left = len;
    }
    let mut o = std::fs::File::create(dest).map_err(|e| io_err(dest, e))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut n = 0u64;
    while left > 0 {
        let want = buf.len().min(left.min(usize::MAX as u64) as usize);
        let k = i.read(&mut buf[..want]).map_err(|e| io_err(src, e))?;
        if k == 0 {
            if range.is_some() {
                return Err(Error::Refused(format!("{}: ends {left} bytes before the packaged file does", src.display())));
            }
            break;
        }
        left -= k as u64;
        o.write_all(&buf[..k]).map_err(|e| io_err(dest, e))?;
        h.update(&buf[..k]);
        n += k as u64;
    }
    o.sync_all().map_err(|e| io_err(dest, e))?;
    Ok((n, hex(&h.finalize())))
}

/// A zeroed heap buffer whose start is aligned to `align` bytes.
struct AlignedBuf {
    ptr: std::ptr::NonNull<u8>,
    layout: std::alloc::Layout,
}

impl AlignedBuf {
    fn new(len: usize, align: usize) -> Self {
        let layout = std::alloc::Layout::from_size_align(len, align).expect("buffer size and alignment");
        // SAFETY: the layout has a non-zero size
        let ptr = std::ptr::NonNull::new(unsafe { std::alloc::alloc_zeroed(layout) }).unwrap_or_else(|| std::alloc::handle_alloc_error(layout));
        AlignedBuf { ptr, layout }
    }

    fn as_mut_slice(&mut self) -> &mut [u8] {
        // SAFETY: `ptr` points to `layout.size()` initialized (zeroed) bytes owned by self
        unsafe { std::slice::from_raw_parts_mut(self.ptr.as_ptr(), self.layout.size()) }
    }
}

impl Drop for AlignedBuf {
    fn drop(&mut self) {
        // SAFETY: allocated in `new` with this same layout
        unsafe { std::alloc::dealloc(self.ptr.as_ptr(), self.layout) }
    }
}

/// Hash a file as the medium has it now: past this computer's cache (macOS F_NOCACHE; Linux drops the file's clean
/// cached pages first; Windows reads unbuffered, which first flushes anything still cached for the file), so a write
/// the card got wrong is seen, not the copy still in memory.
pub fn read_back_hash(p: &Path) -> Result<(u64, String)> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    use std::os::unix::io::AsRawFd;
    #[cfg(not(windows))]
    let mut f = std::fs::File::open(p).map_err(|e| io_err(p, e))?;
    #[cfg(target_os = "macos")]
    unsafe {
        libc::fcntl(f.as_raw_fd(), libc::F_NOCACHE, 1);
    }
    #[cfg(target_os = "linux")]
    unsafe {
        libc::posix_fadvise(f.as_raw_fd(), 0, 0, libc::POSIX_FADV_DONTNEED);
    }
    #[cfg(windows)]
    let mut f = {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_NO_BUFFERING: u32 = 0x2000_0000;
        std::fs::OpenOptions::new().read(true).custom_flags(FILE_FLAG_NO_BUFFERING).open(p).map_err(|e| io_err(p, e))?
    };
    let mut h = Sha256::new();
    // unbuffered reads on Windows need a sector-aligned buffer and lengths in whole sectors: 4 KiB covers both
    // 512-byte and 4K-native media, and 1 MiB is a whole number of either (the last read may come back short)
    let mut buf = AlignedBuf::new(1024 * 1024, 4096);
    let buf = buf.as_mut_slice();
    let mut n = 0u64;
    loop {
        let k = f.read(buf).map_err(|e| io_err(p, e))?;
        if k == 0 {
            break;
        }
        h.update(&buf[..k]);
        n += k as u64;
    }
    Ok((n, hex(&h.finalize())))
}

/// Remove folders a delete left empty, up to (not including) the managed root.
fn prune_empty(dev: &Device, rel: &str) {
    let root = dev.abs(&dev.config.root);
    let mut dir = dev.abs(rel);
    while dir.pop() && dir.starts_with(&root) && dir != root {
        if std::fs::remove_dir(&dir).is_err() {
            break; // not empty (or not ours to judge): stop
        }
    }
}

/// The volume must still hold the medium that was opened: a card swapped under the same mount point since then would
/// otherwise be written and deleted from by the old card's manifest.
fn same_medium(dev: &Device) -> Result<()> {
    let file = dev.meta_dir().join("device.toml");
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Error::NotPaired),
        Err(e) => return Err(io_err(&file, e)),
    };
    let table = text.parse::<toml::Table>().map_err(|e| Error::Parse(file.clone(), e.to_string()))?;
    if let Some(f) = table.get("format").and_then(|f| f.as_integer()).filter(|&f| f > FORMAT as i64) {
        return Err(Error::NewerFormat(f as u32));
    }
    if table.get("id").and_then(|i| i.as_str()) != Some(dev.config.id.as_str()) {
        return Err(Error::Refused("different storage is there now than the sync was planned for; check again".into()));
    }
    Ok(())
}

pub fn apply(dev: &mut Device, plan: &Plan, progress: &mut dyn Progress, transcoder: Option<&dyn Transcoder>) -> Result<Report> {
    let _running = crate::applying::begin(&dev.volume).ok_or_else(|| Error::Refused("a sync is already running on this device".into()))?;
    same_medium(dev)?;
    if let Some(n) = plan.short_by {
        if dev.config.mode == Mode::Mirror {
            return Err(Error::Refused(format!("the selection does not fit: {n} bytes short. Choose less, free space, or use fill mode")));
        }
    }
    // the rule, checked again here so a hand-built plan can't break it
    for op in &plan.ops {
        let (path, mine_required) = match op {
            Op::Delete { path, .. } => (path, true),
            Op::Copy { dest, replaces: true, .. } | Op::Playlist { dest, replaces: true, .. } => (dest, true),
            Op::Copy { dest, .. } | Op::Playlist { dest, .. } => (dest, false),
        };
        if !crate::names::stays_inside(path) {
            return Err(Error::Refused(format!("{path} is not a path on this device")));
        }
        let mine = dev.manifest.contains(path);
        if mine_required && !mine {
            return Err(Error::Refused(format!("{path} is not bootleg's file; not replacing or deleting it")));
        }
        if !mine && !matches!(op, Op::Delete { .. }) && dev.abs(path).exists() {
            let freed_first = plan.ops.iter().any(|o| matches!(o, Op::Delete { path: p, .. } if crate::names::key(p) == crate::names::key(path)));
            if !freed_first {
                return Err(Error::Refused(format!("{path} exists and is not bootleg's file; not overwriting it")));
            }
        }
    }
    let intents: Vec<Intent> = plan
        .ops
        .iter()
        .map(|op| match op {
            Op::Delete { path, .. } => Intent { op: "delete".into(), path: path.clone(), track: None, src: None, kind: None },
            Op::Copy { dest, track, src_fp, .. } => Intent { op: "copy".into(), path: dest.clone(), track: Some(track.clone()), src: Some(src_fp.clone()), kind: Some(Kind::Track) },
            Op::Playlist { dest, .. } => Intent { op: "copy".into(), path: dest.clone(), track: None, src: None, kind: Some(Kind::Playlist) },
        })
        .collect();
    journal::begin(dev, &intents)?;

    let mut r = Report::default();
    // tracks whose copy failed: their older copy in another format must stay
    let mut not_written: HashSet<&str> = HashSet::new();
    let total = plan.ops.len();
    for (i, op) in plan.ops.iter().enumerate() {
        if progress.cancelled() {
            r.cancelled = true;
            break;
        }
        match op {
            Op::Delete { path, .. } => {
                // the old copy goes only once its replacement is written (it would otherwise be the only one)
                if dev.manifest.get(path).and_then(|e| e.track.as_deref()).is_some_and(|t| not_written.contains(t)) {
                    continue;
                }
                progress.step(i, total, &format!("delete {path}"));
                let abs = dev.abs(path);
                // its macOS companion goes with it (a Mac removes it itself; another computer would leave it behind)
                crate::appledouble::remove_companion(&abs);
                match std::fs::remove_file(&abs) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => {
                        r.failed.push((path.clone(), e.to_string()));
                        continue;
                    }
                }
                dev.manifest.del(path)?;
                prune_empty(dev, path);
                r.deleted += 1;
            }
            Op::Copy { track, src, range, dest, src_fp, transcode, .. } => {
                progress.step(i, total, &format!("copy {dest}"));
                let abs = dev.abs(dest);
                let tmp = tmp_of(&abs);
                let res = (|| -> Result<(u64, String)> {
                    if let Some(parent) = abs.parent() {
                        std::fs::create_dir_all(parent).map_err(|e| io_err(parent, e))?;
                    }
                    // write, then read it back from the medium; a medium that stores it wrongly gets two more tries
                    let mut tries = 0;
                    let out = loop {
                        tries += 1;
                        let out = match transcode {
                            None => copy_hashing(src, *range, &tmp)?,
                            Some(target) => {
                                let t = transcoder.ok_or_else(|| Error::Refused("no transcoder available".into()))?;
                                t.transcode(src, &tmp, target).map_err(Error::Refused)?;
                                hash_file(&tmp)?
                            }
                        };
                        if read_back_hash(&tmp)? == out {
                            if tries > 1 {
                                r.rewritten += 1;
                            }
                            break out;
                        }
                        if tries == 3 {
                            return Err(Error::Refused("the medium keeps storing this file wrongly (it reads back different from what was written): the card or drive may be failing".into()));
                        }
                    };
                    std::fs::rename(&tmp, &abs).map_err(|e| io_err(&abs, e))?;
                    Ok(out)
                })();
                match res {
                    Ok((size, sha256)) => {
                        dev.manifest.put(Entry { path: dest.clone(), size, sha256, kind: Kind::Track, track: Some(track.clone()), src: Some(src_fp.clone()), synced: now() })?;
                        r.bytes += size;
                        if transcode.is_some() { r.transcoded += 1 } else { r.copied += 1 }
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&tmp);
                        r.failed.push((dest.clone(), e.to_string()));
                        not_written.insert(track);
                    }
                }
            }
            Op::Playlist { dest, content, name, .. } => {
                progress.step(i, total, &format!("playlist {name}"));
                let abs = dev.abs(dest);
                let res = (|| -> Result<()> {
                    if let Some(parent) = abs.parent() {
                        std::fs::create_dir_all(parent).map_err(|e| io_err(parent, e))?;
                    }
                    let tmp = tmp_of(&abs);
                    // flushed before the rename (§4), or a pulled card can keep the new name with nothing in it
                    std::fs::File::create(&tmp).and_then(|mut f| f.write_all(content).and_then(|_| f.sync_all()))
                        .and_then(|_| std::fs::rename(&tmp, &abs))
                        .map_err(|e| { let _ = std::fs::remove_file(&tmp); io_err(&abs, e) })
                })();
                match res {
                    Ok(()) => {
                        let sha = hex(&Sha256::digest(content));
                        dev.manifest.put(Entry { path: dest.clone(), size: content.len() as u64, sha256: sha, kind: Kind::Playlist, track: None, src: None, synced: now() })?;
                        r.playlists += 1;
                    }
                    Err(e) => r.failed.push((dest.clone(), e.to_string())),
                }
            }
        }
    }
    progress.step(total, total, "done");
    dev.manifest.compact()?;
    if !r.cancelled {
        dev.config.last_sync = Some(now());
        dev.save_config()?;
    }
    journal::end(dev)?;
    // last, after every write: the macOS companions of bootleg's own files and folders (owner amendment, 2026-11-28)
    r.companions_removed = crate::appledouble::clean(dev);
    Ok(r)
}
