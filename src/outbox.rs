//! Player → desktop events (device format §6): plays, skips, ratings, notes, tags made on the player.
//! Each player session writes its own file, so writers never share one; the desktop deletes what it read.
use crate::{io_err, now_ms, Device, Result};
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    /// unix milliseconds
    pub ts: u64,
    /// desktop track key from the manifest, or `file:<path>` for a file bootleg did not write
    pub track: String,
    /// volume-relative path of the file played
    pub path: String,
    /// `play`, `skip`, `rating`, `note`, `tags` (others may be added; readers keep what they don't know)
    #[serde(rename = "type")]
    pub kind: String,
    /// the rest: `seconds`/`complete` (play), `stars` (rating), `text`/`at`/`to` (note), `tags` (tags)
    #[serde(flatten)]
    pub data: serde_json::Map<String, serde_json::Value>,
}

impl Event {
    /// An event for a volume-relative file, keyed the way the desktop knows it.
    pub fn for_file(dev: &Device, rel: &str, kind: &str, data: serde_json::Value) -> Event {
        let track = dev.track_for(rel).map(String::from).unwrap_or_else(|| format!("file:{rel}"));
        let data = match data {
            serde_json::Value::Object(m) => m,
            _ => serde_json::Map::new(),
        };
        Event { ts: now_ms(), track, path: rel.into(), kind: kind.into(), data }
    }
}

fn dir(volume: &Path) -> PathBuf {
    Device::meta_dir_of(volume).join("outbox")
}

/// Appends, reads and acks in this process take turns, so an ack never cuts a line being written and a read never
/// sees half of one. (Another process on the same medium, e.g. the desktop with the card in a reader, is not
/// covered by this; it relies on the player not running.)
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// Files a reader was handed while this process may still write them (`read_all_sealing`): the writer moves on
/// to a new file at its next event, so what was handed out stays exactly as read.
static SEALED: std::sync::Mutex<Vec<PathBuf>> = std::sync::Mutex::new(Vec::new());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// One player session's outbox (created on the first event). It writes one file until a reader seals it, then the
/// next, so a session can span several files.
pub struct Outbox {
    /// the folder its files go to: `.bootleg/outbox` on a medium, or a player's own (`in_dir`)
    dir: PathBuf,
    id: String,
    file: PathBuf,
    /// the latest time the medium proves (unix ms: its last sync, or when it was set up) and when this outbox opened
    base_ms: u64,
    opened: std::time::Instant,
}

impl Outbox {
    pub fn new(volume: &Path, player_id: &str) -> Outbox { Outbox::in_dir(&dir(volume), player_id) }
    /// An outbox in any folder: the **player outbox** in a player's data folder (device format §6, revision 1.1),
    /// for events made where it writes nothing (as a guest on someone else's medium, or on a plain folder).
    pub fn in_dir(dir: &Path, player_id: &str) -> Outbox {
        let id: String = player_id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
        let file = fresh(dir, &id);
        Outbox { dir: dir.into(), id, file, base_ms: 0, opened: std::time::Instant::now() }
    }
    /// The outbox of a paired medium: if this device's clock can't be trusted (`clock_trusted`), events are dated no
    /// earlier than the medium's last sync (or its setup) plus the time since this outbox opened, and marked
    /// `"clock":"estimated"` (device format §6).
    pub fn for_device(dev: &Device, player_id: &str) -> Outbox {
        let mut o = Outbox::new(&dev.volume, player_id);
        o.base_ms = dev.config.last_sync.unwrap_or(0).max(dev.config.created).saturating_mul(1000);
        o
    }
    /// The file the next event goes to.
    pub fn path(&self) -> &Path {
        &self.file
    }
    /// Append and flush one event (a crash loses at most the line being written). The file is opened for each
    /// event and closed after it, so an ack that removes or shortens it never leaves a handle on a deleted file.
    pub fn append(&mut self, e: &Event) -> Result<()> {
        let mut e = std::borrow::Cow::Borrowed(e);
        if !clock_trusted() { self.estimate(e.to_mut()) }
        let _g = lock();
        {
            let mut sealed = SEALED.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(i) = sealed.iter().position(|p| *p == self.file) {
                sealed.remove(i);
                self.file = fresh(&self.dir, &self.id);
            }
        }
        let d = self.file.parent().unwrap();
        std::fs::create_dir_all(d).map_err(|err| io_err(d, err))?;
        let mut f = OpenOptions::new().create(true).append(true).open(&self.file).map_err(|err| io_err(&self.file, err))?;
        writeln!(f, "{}", serde_json::to_string(&*e).unwrap()).map_err(|err| io_err(&self.file, err))?;
        f.sync_data().map_err(|err| io_err(&self.file, err))
    }
}

impl Outbox {
    /// An event from a device whose clock can't be trusted: no earlier than what the medium proves, and marked.
    fn estimate(&self, e: &mut Event) {
        e.ts = e.ts.max(self.base_ms + self.opened.elapsed().as_millis() as u64);
        e.data.insert("clock".into(), "estimated".into());
    }
}

/// Whether this device's clock is known to be right. Linux: the kernel says it is synchronized (NTP, or anything
/// else that sets it that way); a handheld without a network or a backed-up clock usually starts from a saved or
/// default time and never is. Android and other systems: assumed right (they set the clock themselves).
pub fn clock_trusted() -> bool {
    #[cfg(target_os = "linux")]
    {
        // modes 0: read only. TIME_ERROR or STA_UNSYNC: not synchronized
        let mut t: libc::timex = unsafe { std::mem::zeroed() };
        let state = unsafe { libc::adjtimex(&mut t) };
        if state < 0 { return true }
        state != libc::TIME_ERROR && t.status & libc::STA_UNSYNC == 0
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

/// A file name for a new outbox file that does not exist yet: `<player id>-<unix ms>.jsonl`.
fn fresh(d: &Path, id: &str) -> PathBuf {
    let mut ms = now_ms();
    loop {
        let p = d.join(format!("{id}-{ms}.jsonl"));
        if !p.exists() { return p }
        ms += 1;
    }
}

#[derive(Debug)]
pub struct OutboxFile {
    pub path: PathBuf,
    pub events: Vec<Event>,
    /// lines that did not parse (e.g. cut off by a power loss)
    pub bad_lines: usize,
    /// bytes read: `ack` removes exactly these, so anything written after the read stays for the next one
    pub size: u64,
}

/// Every outbox file on the volume, oldest first.
pub fn read_all(volume: &Path) -> Result<Vec<OutboxFile>> { read_all_in(&dir(volume)) }
/// `read_all` for an outbox folder of its own (a player outbox)
pub fn read_all_in(d: &Path) -> Result<Vec<OutboxFile>> {
    let _g = lock();
    read_unlocked(d)
}

/// `read_all` for a reader that will ack while this process keeps writing (the player answering a computer over
/// the link): every file returned is sealed, so this process's next event starts a new file and the files handed
/// out never change. An ack by name then removes exactly what was read.
pub fn read_all_sealing(volume: &Path) -> Result<Vec<OutboxFile>> { read_all_sealing_in(&dir(volume)) }
/// `read_all_sealing` for an outbox folder of its own (a player outbox)
pub fn read_all_sealing_in(d: &Path) -> Result<Vec<OutboxFile>> {
    let _g = lock();
    let files = read_unlocked(d)?;
    let mut sealed = SEALED.lock().unwrap_or_else(|e| e.into_inner());
    for f in &files { if !sealed.contains(&f.path) { sealed.push(f.path.clone()) } }
    Ok(files)
}

fn read_unlocked(d: &Path) -> Result<Vec<OutboxFile>> {
    let mut files: Vec<PathBuf> = match std::fs::read_dir(&d) {
        Ok(r) => r.flatten().map(|e| e.path()).filter(|p| p.extension().map(|x| x == "jsonl").unwrap_or(false)).collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(io_err(d, e)),
    };
    files.sort();
    let mut out = vec![];
    for path in files {
        let bytes = std::fs::read(&path).map_err(|e| io_err(&path, e))?;
        let text = String::from_utf8_lossy(&bytes);
        let (mut events, mut bad_lines) = (vec![], 0);
        for l in text.lines().filter(|l| !l.trim().is_empty()) {
            match serde_json::from_str(l) {
                Ok(e) => events.push(e),
                Err(_) => bad_lines += 1,
            }
        }
        out.push(OutboxFile { path, events, bad_lines, size: bytes.len() as u64 });
    }
    out.sort_by_key(|f| f.events.first().map(|e| e.ts).unwrap_or(0));
    Ok(out)
}

/// The desktop has merged this file: remove the bytes that were read. If the file grew since (an event written
/// after the read), the newer part is kept in its place and arrives with the next read; it is never sent twice
/// and never lost. A file that is gone already counts as acked; one that shrank is left alone (an error).
pub fn ack(file: &OutboxFile) -> Result<()> {
    let _g = lock();
    let p = &file.path;
    let bytes = match std::fs::read(p) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(io_err(p, e)),
    };
    let read = file.size as usize;
    // only appends happen, so the file still starts with what was read; a shorter one was changed by someone else
    if bytes.len() < read {
        return Err(io_err(p, std::io::Error::other("shorter than when it was read; left as it is")));
    }
    if bytes.len() == read { return std::fs::remove_file(p).map_err(|e| io_err(p, e)) }
    let tmp = p.with_extension("jsonl.tmp");
    // flushed first: these events exist nowhere else
    std::fs::File::create(&tmp).and_then(|mut f| f.write_all(&bytes[read..]).and_then(|_| f.sync_all())).map_err(|e| io_err(&tmp, e))?;
    std::fs::rename(&tmp, p).map_err(|e| io_err(p, e))
}


#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_untrusted_clock_is_dated_from_the_medium_and_marked() {
        let mut o = Outbox::new(Path::new("/nonexistent"), "p");
        o.base_ms = 1_795_003_600_000;
        // a clock that came up at 1970 (or a default date before the last sync): dated from the last sync
        let mut e = Event { ts: 5_000, track: "t".into(), path: "a".into(), kind: "play".into(), data: Default::default() };
        o.estimate(&mut e);
        assert!(e.ts >= o.base_ms && e.ts < o.base_ms + 60_000, "{}", e.ts);
        assert_eq!(e.data["clock"], "estimated");
        // a clock already past the last sync (a saved time, or an RTC without NTP): its own time kept, still marked
        let mut e = Event { ts: o.base_ms + 3_600_000, track: "t".into(), path: "a".into(), kind: "play".into(), data: Default::default() };
        o.estimate(&mut e);
        assert_eq!(e.ts, o.base_ms + 3_600_000);
        assert_eq!(e.data["clock"], "estimated");
        // the field round-trips through a reader that doesn't know it
        let line = serde_json::to_string(&e).unwrap();
        assert!(line.contains(r#""clock":"estimated""#));
        assert_eq!(serde_json::from_str::<Event>(&line).unwrap(), e);
    }
}
