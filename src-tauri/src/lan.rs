// A tiny LAN media server: lets other devices (DLNA renderers, Chromecast) fetch a file the user is playing.
//   * only files that are already allowed in the app (the user picked them) can be shared;
//   * each share gets a random token URL (/m/<token>.<ext>), nothing else is served;
//   * HTTP Range is supported (renderers seek and probe with it).
use std::{
    collections::{hash_map::RandomState, HashMap},
    fs::File,
    hash::{BuildHasher, Hasher},
    io::{Read, Seek, SeekFrom},
    net::UdpSocket,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex, OnceLock},
    thread,
};
use tiny_http::{Header, Response, Server, StatusCode};

trait ReadSeek: Read + Seek + Send {}
impl<T: Read + Seek + Send> ReadSeek for T {}
/// Bytes: data, type, and when it was last shared (a counter)
enum Share { File(PathBuf), Bytes(Arc<Vec<u8>>, String, u64) }
type Shares = Arc<Mutex<HashMap<String, Share>>>;
struct Shared(Arc<Vec<u8>>);
impl AsRef<[u8]> for Shared { fn as_ref(&self) -> &[u8] { &self.0 } }
struct Lan { shares: Shares, base: String }
static LAN: OnceLock<Lan> = OnceLock::new();

pub fn lan_ip() -> String {
    // "connect" a UDP socket to a public address (nothing is sent) to learn which local address the OS would use
    UdpSocket::bind("0.0.0.0:0").and_then(|s| { s.connect("8.8.8.8:80")?; s.local_addr() }).map(|a| a.ip().to_string()).unwrap_or_else(|_| "127.0.0.1".into())
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("flac") => "audio/flac", Some("mp3") => "audio/mpeg", Some("m4a") | Some("aac") => "audio/mp4", Some("ogg") | Some("opus") => "audio/ogg",
        Some("wav") => "audio/wav", Some("aif") | Some("aiff") => "audio/aiff", _ => "application/octet-stream",
    }
}
pub fn mime_of(path: &str) -> &'static str { mime(Path::new(path)) }

fn token() -> String { let mut o = String::new(); for _ in 0..2 { o += &format!("{:016x}", RandomState::new().build_hasher().finish()); } o }

/// In-memory shares kept (cover art, up to 9 MB each): the same picture keeps its address, the longest unused goes first.
const KEEP_BYTES: usize = 32;
fn put_bytes(m: &mut HashMap<String, Share>, data: Vec<u8>, mime: &str) -> String {
    static USE: AtomicU64 = AtomicU64::new(0);
    let now = USE.fetch_add(1, Ordering::Relaxed);
    for (k, s) in m.iter_mut() { if let Share::Bytes(d, t, used) = s { if t.as_str() == mime && **d == data { *used = now; return k.clone(); } } }
    let kept = || m.iter().filter_map(|(k, s)| match s { Share::Bytes(_, _, used) => Some((*used, k)), _ => None });
    if kept().count() >= KEEP_BYTES { if let Some(old) = kept().min_by_key(|x| x.0).map(|x| x.1.clone()) { m.remove(&old); } }
    let t = token(); m.insert(t.clone(), Share::Bytes(Arc::new(data), mime.to_string(), now)); t
}

fn serve(req: tiny_http::Request, shares: Shares) {
    let url = req.url().to_string();
    if let Ok(f) = std::env::var("BOOTLEG_LAN_LOG") {      // debugging aid: log what devices ask for
        let hs: Vec<String> = req.headers().iter().map(|h| format!("{}: {}", h.field, h.value)).collect(); let line = format!("{:?} {} | {}\n", req.method(), url, hs.join(" | "));
        use std::io::Write; if let Ok(mut fh) = std::fs::OpenOptions::new().create(true).append(true).open(f) { let _ = fh.write_all(line.as_bytes()); }
    }
    let id = url.trim_start_matches("/m/").split(['.', '?']).next().unwrap_or("").to_string();
    let found = shares.lock().ok().and_then(|m| match m.get(&id) { Some(Share::File(p)) => Some(Share::File(p.clone())), Some(Share::Bytes(b, t, u)) => Some(Share::Bytes(b.clone(), t.clone(), *u)), None => None });
    let Some(share) = found.filter(|_| url.starts_with("/m/")) else { let _ = req.respond(Response::empty(404)); return; };
    let (mut f, ctype, len): (Box<dyn ReadSeek>, String, u64) = match share {
        Share::File(p) => match File::open(&p) { Ok(f) => { let l = f.metadata().map(|m| m.len()).unwrap_or(0); (Box::new(f), mime(&p).to_string(), l) } Err(_) => { let _ = req.respond(Response::empty(404)); return; } },
        Share::Bytes(b, t, _) => { let l = b.len() as u64; (Box::new(std::io::Cursor::new(Shared(b))), t, l) }
    };
    // a type that isn't header text (it comes from the page, and before that from a file's tags) is left out
    let hdr = |k: &str, v: &str| Header::from_bytes(k.as_bytes(), v.as_bytes()).ok();
    let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str().to_string());
    let (start, end, partial) = match range.as_deref().and_then(|r| r.strip_prefix("bytes=")) {
        Some(r) => { let mut it = r.splitn(2, '-'); let a = it.next().unwrap_or(""); let b = it.next().unwrap_or(""); let (s, e) = if a.is_empty() { let n: u64 = b.parse().unwrap_or(0); (len.saturating_sub(n), len.saturating_sub(1)) } else { (a.parse().unwrap_or(0), b.parse().unwrap_or(len.saturating_sub(1)).min(len.saturating_sub(1))) }; (s, e, true) }
        None => (0, len.saturating_sub(1), false),
    };
    if len == 0 || start > end { let _ = req.respond(Response::empty(416)); return; }
    let n = end - start + 1; let _ = f.seek(SeekFrom::Start(start));
    let mut headers = vec![hdr("Content-Type", &ctype), hdr("Accept-Ranges", "bytes"), hdr("transferMode.dlna.org", "Streaming"), hdr("contentFeatures.dlna.org", "DLNA.ORG_OP=01;DLNA.ORG_CI=0"), hdr("Access-Control-Allow-Origin", "*")];
    if partial { headers.push(hdr("Content-Range", &format!("bytes {start}-{end}/{len}"))); }
    // tiny_http would send anything over 32 KB chunked, without Content-Length; renderers need the length
    let _ = req.respond(Response::new(StatusCode(if partial { 206 } else { 200 }), headers.into_iter().flatten().collect(), f.take(n), Some(n as usize), None).with_chunked_threshold(usize::MAX));
}

fn lan() -> Result<&'static Lan, String> {
    if let Some(l) = LAN.get() { return Ok(l); }
    let server = Server::http("0.0.0.0:0").map_err(|e| e.to_string())?;
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("no port")?;
    let shares: Shares = Arc::new(Mutex::new(HashMap::new())); let sh = shares.clone();
    thread::spawn(move || { for req in server.incoming_requests() { let s = sh.clone(); thread::spawn(move || serve(req, s)); } });
    let _ = LAN.set(Lan { shares, base: format!("http://{}:{}", lan_ip(), port) });
    LAN.get().ok_or_else(|| "lan server".to_string())
}

/// Registers a file and returns the URL other devices on the network can fetch it from.
pub fn share(path: &Path) -> Result<String, String> {
    let l = lan()?; let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("bin").to_ascii_lowercase();
    let mut m = l.shares.lock().map_err(|e| e.to_string())?;
    if let Some((k, _)) = m.iter().find(|(_, p)| matches!(p, Share::File(q) if q.as_path() == path)) { return Ok(format!("{}/m/{}.{}", l.base, k, ext)); }
    let t = token(); m.insert(t.clone(), Share::File(path.to_path_buf())); Ok(format!("{}/m/{}.{}", l.base, t, ext))
}

/// Shares in-memory bytes (e.g. cover art) and returns the LAN URL.
pub fn share_bytes(data: Vec<u8>, mime: &str) -> Result<String, String> {
    let l = lan()?; let ext = match mime { "image/png" => "png", "image/jpeg" => "jpg", "image/webp" => "webp", _ => "bin" };
    let t = put_bytes(&mut *l.shares.lock().map_err(|e| e.to_string())?, data, mime); Ok(format!("{}/m/{}.{}", l.base, t, ext))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_large_file_is_served_with_its_length() {
        let f = std::env::temp_dir().join(format!("bootleg-lan-{}.flac", std::process::id())); std::fs::write(&f, vec![7u8; 100_000]).unwrap();
        // the same handler as the LAN server, on a loopback socket
        let server = Server::http("127.0.0.1:0").unwrap(); let port = server.server_addr().to_ip().unwrap().port();
        let shares: Shares = Shares::default(); shares.lock().unwrap().insert("tok".into(), Share::File(f.clone()));
        let sh = shares.clone(); thread::spawn(move || for r in server.incoming_requests() { serve(r, sh.clone()) });
        let url = format!("http://127.0.0.1:{port}/m/tok.flac");
        let r = ureq::get(&url).call().unwrap(); assert_eq!(r.header("Content-Length"), Some("100000")); assert_eq!(r.header("Transfer-Encoding"), None);
        let r = ureq::get(&url).set("Range", "bytes=10-60009").call().unwrap(); assert_eq!((r.status(), r.header("Content-Length")), (206, Some("60000")));
        let mut b = vec![]; r.into_reader().read_to_end(&mut b).unwrap(); assert_eq!(b.len(), 60000);
        let t = put_bytes(&mut shares.lock().unwrap(), b"art".to_vec(), "image/png");
        let r = ureq::get(&format!("http://127.0.0.1:{port}/m/{t}.png")).call().unwrap(); assert_eq!(r.into_string().unwrap(), "art");
        let _ = std::fs::remove_file(f);
    }
    #[test]
    fn shared_pictures_are_not_piled_up() {
        let mut m = HashMap::new(); m.insert("file".to_string(), Share::File(PathBuf::from("/x")));
        let first = put_bytes(&mut m, vec![0], "image/png");
        assert_eq!(put_bytes(&mut m, vec![0], "image/png"), first, "the same picture keeps its address");
        let second = put_bytes(&mut m, vec![1], "image/png");
        for i in 2..KEEP_BYTES as u8 { put_bytes(&mut m, vec![i], "image/png"); }
        put_bytes(&mut m, vec![0], "image/png");      // used again
        put_bytes(&mut m, vec![200], "image/png");
        assert_eq!(m.len(), KEEP_BYTES + 1, "shared files don't count");
        assert!(m.contains_key(&first) && !m.contains_key(&second) && m.contains_key("file"));
    }
}
