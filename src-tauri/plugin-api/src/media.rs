// Media streams (docs/PLUGIN-SPEC.md §5.3): a native plugin registers something that can be read at any offset (a file
// on a player that only speaks its own protocol, for example), and the core serves it to <audio> with Range support on
// its loopback media proxy (src-tauri/src/proxy.rs, `/s/<id>`). JS gets the address with `api.media.url(id)`.
//   * ids are random and unguessable, so one page cannot read a stream it was not given;
//   * the newest KEEP streams are kept, the longest unused goes first: a queue never needs more.
use std::{
    collections::{hash_map::RandomState, HashMap, VecDeque},
    hash::{BuildHasher, Hasher},
    io,
    sync::{Arc, Mutex, OnceLock},
};

/// Something the core can serve as a media stream. `read_at` may block (a device read); it runs on the proxy's own
/// thread for that request, never on the UI.
pub trait MediaSource: Send + Sync {
    /// The stream's length in bytes.
    fn len(&self) -> u64;
    /// Its MIME type, e.g. `audio/flac`.
    fn mime(&self) -> String;
    /// Reads up to `buf.len()` bytes at `offset`; returns how many were read (0 only at the end).
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize>;
}

pub const KEEP: usize = 256;

#[derive(Default)]
pub struct Media { inner: Mutex<(HashMap<String, Arc<dyn MediaSource>>, VecDeque<String>)> }

fn token() -> String { let mut o = String::new(); for _ in 0..2 { o += &format!("{:016x}", RandomState::new().build_hasher().finish()); } o }

impl Media {
    /// Registers a stream and returns its id.
    pub fn register(&self, source: Box<dyn MediaSource>) -> String {
        let id = token(); let mut g = self.inner.lock().unwrap();
        while g.0.len() >= KEEP { let Some(old) = g.1.pop_front() else { break }; g.0.remove(&old); }
        g.0.insert(id.clone(), Arc::from(source)); g.1.push_back(id.clone()); id
    }
    /// The stream with this id, which becomes the most recently used.
    pub fn get(&self, id: &str) -> Option<Arc<dyn MediaSource>> {
        let mut g = self.inner.lock().unwrap(); let s = g.0.get(id).cloned()?;
        g.1.retain(|x| x != id); g.1.push_back(id.to_string()); Some(s)
    }
    /// Forgets a stream (its reader is dropped once the last request using it ends).
    pub fn remove(&self, id: &str) -> bool { let mut g = self.inner.lock().unwrap(); g.1.retain(|x| x != id); g.0.remove(id).is_some() }
    pub fn count(&self) -> usize { self.inner.lock().unwrap().0.len() }
}

/// The app's one stream table, shared by the core and every native plugin.
pub fn media() -> &'static Media { static M: OnceLock<Media> = OnceLock::new(); M.get_or_init(Media::default) }

/// A byte range a request asked for, resolved against the stream's length: `bytes=a-b`, `bytes=a-`, `bytes=-n`.
/// None: no Range header, or one that can't be served (the whole stream is sent instead, as servers usually do).
pub fn parse_range(header: Option<&str>, len: u64) -> Option<(u64, u64)> {
    let spec = header?.trim().strip_prefix("bytes=")?; if spec.contains(',') || len == 0 { return None; }
    let (a, b) = spec.split_once('-')?; let (a, b) = (a.trim(), b.trim());
    let (start, end) = if a.is_empty() { let n: u64 = b.parse().ok()?; if n == 0 { return None; } (len.saturating_sub(n), len - 1) }
        else { let s: u64 = a.parse().ok()?; let e = if b.is_empty() { len - 1 } else { b.parse::<u64>().ok()?.min(len - 1) }; (s, e) };
    (start <= end && start < len).then_some((start, end))
}

/// Reads `[start, end]` of a stream in pieces, as an `io::Read` for the HTTP response.
pub struct RangeReader { src: Arc<dyn MediaSource>, pos: u64, end: u64 }
impl RangeReader { pub fn new(src: Arc<dyn MediaSource>, start: u64, end: u64) -> Self { RangeReader { src, pos: start, end: end + 1 } } }
impl io::Read for RangeReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.end || buf.is_empty() { return Ok(0); }
        let n = ((self.end - self.pos) as usize).min(buf.len()); let got = self.src.read_at(self.pos, &mut buf[..n])?;
        self.pos += got as u64; Ok(got)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    struct Bytes(Vec<u8>);
    impl MediaSource for Bytes {
        fn len(&self) -> u64 { self.0.len() as u64 }
        fn mime(&self) -> String { "audio/flac".into() }
        fn read_at(&self, o: u64, b: &mut [u8]) -> io::Result<usize> { let o = (o as usize).min(self.0.len()); let n = b.len().min(self.0.len() - o).min(7); b[..n].copy_from_slice(&self.0[o..o + n]); Ok(n) }
    }
    #[test]
    fn ranges_are_resolved_like_http_servers_do() {
        assert_eq!(parse_range(Some("bytes=0-1"), 100), Some((0, 1)));
        assert_eq!(parse_range(Some("bytes=10-"), 100), Some((10, 99)));
        assert_eq!(parse_range(Some("bytes=-10"), 100), Some((90, 99)));
        assert_eq!(parse_range(Some("bytes=90-500"), 100), Some((90, 99)), "an end past the stream is cut to it");
        assert_eq!(parse_range(Some("bytes=100-"), 100), None, "starts past the end");
        assert_eq!(parse_range(Some("bytes=5-2"), 100), None);
        assert_eq!(parse_range(Some("bytes=0-1,5-6"), 100), None, "several ranges: send it whole");
        assert_eq!(parse_range(None, 100), None);
    }
    #[test]
    fn a_range_reads_across_short_reads() {
        let src: Arc<dyn MediaSource> = Arc::new(Bytes((0..=255u8).collect()));
        let mut out = vec![]; RangeReader::new(src.clone(), 10, 39).read_to_end(&mut out).unwrap();
        assert_eq!(out, (10..40u8).collect::<Vec<_>>());
        let mut out = vec![]; RangeReader::new(src, 250, 255).read_to_end(&mut out).unwrap(); assert_eq!(out.len(), 6);
    }
    #[test]
    fn the_table_keeps_the_newest_and_whatever_was_just_used() {
        let m = Media::default();
        let ids: Vec<String> = (0..KEEP).map(|_| m.register(Box::new(Bytes(vec![1, 2, 3])))).collect();
        assert!(ids[0].len() == 32 && ids[0] != ids[1]);
        assert!(m.get(&ids[0]).is_some(), "used: now the newest");
        m.register(Box::new(Bytes(vec![])));
        assert!(m.get(&ids[0]).is_some() && m.get(&ids[1]).is_none(), "the longest unused went");
        assert_eq!(m.count(), KEEP);
        assert!(m.remove(&ids[0]) && m.get(&ids[0]).is_none());
    }
}
