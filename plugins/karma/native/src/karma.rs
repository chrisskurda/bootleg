// One docked Karma: a connection opened when needed (sign in, then the read lock), shared by the scan and every stream,
// one request at a time, and closed again (lock released, hung up) once it has been idle for a while, so the Karma is
// free for Rio Music Manager and its own screen. A broken connection is opened again once.
use crate::pearl::{Device, Pearl, Storage, PORT};
use std::{
    io,
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    sync::Mutex,
    time::{Duration, Instant},
};

struct Live { p: Pearl<TcpStream>, last: Instant }
pub struct Karma { pub addr: String, password: String, live: Mutex<Option<Live>>, pub timeout: Duration }

/// `host` or `host:port` → a socket address (port 8302 unless given).
pub fn resolve(addr: &str) -> io::Result<SocketAddr> {
    let a = addr.trim(); let with_port = if a.rsplit_once(':').map_or(false, |(_, p)| p.parse::<u16>().is_ok()) { a.to_string() } else { format!("{a}:{PORT}") };
    with_port.to_socket_addrs()?.find(|s| s.is_ipv4()).or_else(|| with_port.to_socket_addrs().ok()?.next()).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("no address for {a}")))
}

impl Karma {
    pub fn new(addr: &str, password: &str) -> Self { Karma { addr: addr.trim().to_string(), password: password.to_string(), live: Mutex::new(None), timeout: Duration::from_secs(30) } }

    fn open(&self) -> io::Result<Live> {
        let sa = resolve(&self.addr)?;
        let s = TcpStream::connect_timeout(&sa, Duration::from_secs(5)).map_err(|e| io::Error::new(e.kind(), format!("could not reach the Karma at {sa} ({e}); is it docked, on, and on this network?")))?;
        s.set_read_timeout(Some(self.timeout))?; s.set_write_timeout(Some(self.timeout))?; let _ = s.set_nodelay(true);
        let mut p = Pearl::new(s);
        p.authenticate(&self.password)?;
        p.lock_for_reading().map_err(|_| io::Error::new(io::ErrorKind::PermissionDenied, "the Karma did not let bootleg read it: check the password (set in Rio Music Manager)"))?;
        Ok(Live { p, last: Instant::now() })
    }
    /// Runs `f` on the connection (opening it first if needed). An I/O failure drops the connection and tries once more;
    /// a refused password does not.
    pub fn with<T>(&self, mut f: impl FnMut(&mut Pearl<TcpStream>) -> io::Result<T>) -> io::Result<T> {
        let mut g = self.live.lock().unwrap_or_else(|e| e.into_inner());
        for attempt in 0..2 {
            if g.is_none() { *g = Some(self.open()?); }
            let live = g.as_mut().unwrap();
            match f(&mut live.p) {
                Ok(v) => { live.last = Instant::now(); return Ok(v); }
                Err(e) => { *g = None; if attempt == 1 || e.kind() == io::ErrorKind::PermissionDenied { return Err(e); } }
            }
        }
        unreachable!()
    }
    pub fn device(&self) -> io::Result<(Device, Option<Storage>)> { self.with(|p| { let d = p.device()?; let s = if d.storages > 0 { p.storage(0).ok() } else { None }; Ok((d, s)) }) }
    /// The settings and every file's details, raw (the plugin's JS reads them).
    pub fn details(&self) -> io::Result<(Vec<u8>, Vec<u8>)> { self.with(|p| Ok((p.settings()?, p.all_details()?))) }
    pub fn read(&self, fid: u32, offset: u64, size: u64) -> io::Result<Vec<u8>> { self.with(|p| p.read(fid, offset, size)) }
    pub fn is_open(&self) -> bool { self.live.lock().map(|g| g.is_some()).unwrap_or(false) }
    /// Releases the lock and hangs up if the connection has been idle for `after` (and nobody is using it right now).
    pub fn close_if_idle(&self, after: Duration) -> bool {
        let Ok(mut g) = self.live.try_lock() else { return false };
        if !g.as_ref().map_or(false, |l| l.last.elapsed() >= after) { return false; }
        if let Some(mut l) = g.take() { let _ = l.p.unlock(); let _ = l.p.hangup(); } true
    }
    pub fn close(&self) { if let Some(mut l) = self.live.lock().unwrap_or_else(|e| e.into_inner()).take() { let _ = l.p.unlock(); let _ = l.p.hangup(); } }
}

/// A file on the Karma as something to read at any offset, a chunk at a time, keeping the last chunk (a player reads a
/// file in small sequential pieces; each Karma request costs a round trip).
pub const CHUNK: u64 = 128 * 1024;
pub struct KarmaFile { pub karma: std::sync::Arc<Karma>, pub fid: u32, pub len: u64, pub mime: String, cache: Mutex<(u64, Vec<u8>)> }
impl KarmaFile {
    pub fn new(karma: std::sync::Arc<Karma>, fid: u32, len: u64, mime: &str) -> Self { KarmaFile { karma, fid, len, mime: mime.into(), cache: Mutex::new((0, vec![])) } }
    pub fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
        if offset >= self.len || buf.is_empty() { return Ok(0); }
        let mut c = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if !(offset >= c.0 && offset < c.0 + c.1.len() as u64) {
            let mut want = CHUNK.min(self.len - offset);
            if offset + want < self.len { want -= want % 4; }      // whole words, except the file's last piece
            let data = self.karma.read(self.fid, offset, want)?;
            if data.is_empty() { return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the Karma sent nothing")); }
            *c = (offset, data);
        }
        let at = (offset - c.0) as usize; let n = buf.len().min(c.1.len() - at); buf[..n].copy_from_slice(&c.1[at..at + n]); Ok(n)
    }
}
/// The MIME type for a Karma `codec` property.
pub fn mime(codec: &str) -> &'static str { match codec { "mp3" => "audio/mpeg", "vorbis" => "audio/ogg", "flac" => "audio/flac", "wave" => "audio/wav", "wma" => "audio/x-ms-wma", _ => "application/octet-stream" } }
