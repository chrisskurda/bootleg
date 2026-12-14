// A media proxy on 127.0.0.1 for servers that don't allow other web origins (Plex only allows app.plex.tv). The player's
// <audio>/<video> elements must load media with CORS for their sound to reach the audio graph (visualizer, inserts,
// volume); without it they play silence, and the fallback — downloading the whole file first — is poor for video.
//   * listens on the loopback interface only (never the LAN), on a random port;
//   * forwards only URLs the app registered (media_proxy), each behind a random token: /p/<token>, with the request
//     headers registered beside it (an iTunes share wants its validation headers on every request, DAAP);
//   * serves native plugins' media streams (plugin spec §5.3 `Media`, bootleg_plugin_api::media) at /s/<id>;
//   * passes Range through (seeking), and answers with Access-Control-Allow-Origin: *.
use std::{
    collections::{hash_map::RandomState, HashMap, VecDeque},
    hash::{BuildHasher, Hasher},
    sync::{Arc, Mutex, OnceLock},
    thread,
    time::Duration,
};
use tiny_http::{Header, Method, Response, Server, StatusCode};

/// A registered URL and the extra request headers to send with it
#[derive(Clone, PartialEq, Default)]
struct Route { url: String, headers: Vec<(String, String)> }
/// token → route, and the tokens from the longest unused to the last registered
#[derive(Default)]
struct Table { urls: HashMap<String, Route>, order: VecDeque<String> }
impl Table {
    /// The token for `url` (with these headers): the one it has, else a new one, dropping the longest unused when the table is full
    #[cfg(test)]
    fn put(&mut self, url: &str) -> String { self.put_route(Route { url: url.into(), headers: vec![] }) }
    fn put_route(&mut self, route: Route) -> String {
        if let Some(k) = self.urls.iter().find(|(_, r)| **r == route).map(|(k, _)| k.clone()) {
            self.order.retain(|x| x != &k); self.order.push_back(k.clone()); return k;
        }
        while self.urls.len() >= KEEP { let Some(old) = self.order.pop_front() else { break }; self.urls.remove(&old); }
        let t = token(); self.urls.insert(t.clone(), route); self.order.push_back(t.clone()); t
    }
}
type Routes = Arc<Mutex<Table>>;
struct Proxy { routes: Routes, base: String }
static PROXY: OnceLock<Proxy> = OnceLock::new();
const KEEP: usize = 512;      // registered URLs kept (oldest dropped); a queue of streams never needs more

fn token() -> String { let mut o = String::new(); for _ in 0..2 { o += &format!("{:016x}", RandomState::new().build_hasher().finish()); } o }
fn hdr(k: &str, v: &str) -> Option<Header> { Header::from_bytes(k.as_bytes(), v.as_bytes()).ok() }

fn serve(req: tiny_http::Request, routes: Routes) {
    let cors = || ["Access-Control-Allow-Origin: *", "Access-Control-Allow-Headers: Range", "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges"].into_iter().filter_map(|h| h.split_once(": ").and_then(|(k, v)| hdr(k, v))).collect::<Vec<_>>();
    if *req.method() == Method::Options { let mut r = Response::empty(204); for h in cors() { r.add_header(h); } let _ = req.respond(r); return; }
    if req.url().starts_with("/s/") { return serve_stream(req, cors()); }
    let id = req.url().trim_start_matches("/p/").split(['?', '.', '/']).next().unwrap_or("").to_string();
    let Some(route) = req.url().starts_with("/p/").then(|| routes.lock().ok().and_then(|m| m.urls.get(&id).cloned())).flatten() else { let _ = req.respond(Response::empty(404)); return; };
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    let agent = AGENT.get_or_init(|| ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(60)).build());
    let mut out = agent.request(if *req.method() == Method::Head { "HEAD" } else { "GET" }, &route.url);
    for (k, v) in &route.headers { out = out.set(k, v); }
    if let Some(r) = req.headers().iter().find(|h| h.field.equiv("Range")) { out = out.set("Range", r.value.as_str()); }
    let resp = match out.call() { Ok(r) => r, Err(ureq::Error::Status(_, r)) => r, Err(e) => { let _ = req.respond(Response::from_string(e.to_string()).with_status_code(502)); return; } };
    let status = resp.status();
    let mut headers = cors();
    for k in ["Content-Type", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag", "Cache-Control"] { if let Some(v) = resp.header(k) { headers.extend(hdr(k, v)); } }
    let len = resp.header("Content-Length").and_then(|v| v.parse::<usize>().ok());
    let _ = req.respond(Response::new(StatusCode(status), headers, resp.into_reader(), len, None));
}

/// A native plugin's stream (/s/<id>): the whole of it, or the asked-for range (206), read on this request's thread.
fn serve_stream(req: tiny_http::Request, mut headers: Vec<Header>) {
    use bootleg_plugin_api::media::{media, parse_range, RangeReader};
    let id = req.url().trim_start_matches("/s/").split(['?', '.', '/']).next().unwrap_or("").to_string();
    let Some(src) = media().get(&id) else { let _ = req.respond(Response::empty(404)); return; };
    let len = src.len(); let range = parse_range(req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str()), len);
    headers.extend(hdr("Content-Type", &src.mime())); headers.extend(hdr("Accept-Ranges", "bytes"));
    let (status, start, end) = match range { Some((a, b)) => { headers.extend(hdr("Content-Range", &format!("bytes {a}-{b}/{len}"))); (206, a, b) } None => (200, 0, len.saturating_sub(1)) };
    let n = if len == 0 { 0 } else { end - start + 1 };
    if *req.method() == Method::Head { let _ = req.respond(Response::new(StatusCode(status), headers, std::io::empty(), Some(n as usize), None)); return; }
    let _ = req.respond(Response::new(StatusCode(status), headers, RangeReader::new(src, start, end.max(start)), Some(n as usize), None));
}
fn proxy() -> Result<&'static Proxy, String> {
    if let Some(p) = PROXY.get() { return Ok(p); }
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("no port")?;
    let routes = Routes::default(); let r = routes.clone();
    thread::spawn(move || { for req in server.incoming_requests() { let r = r.clone(); thread::spawn(move || serve(req, r)); } });
    let _ = PROXY.set(Proxy { routes, base: format!("http://127.0.0.1:{port}") });
    PROXY.get().ok_or_else(|| "media proxy".into())
}

/// Registers a remote media URL (http or https) and returns a loopback URL that streams it with CORS.
#[cfg(test)]
pub fn register(url: &str) -> Result<String, String> { register_with(url, vec![]) }
/// The same, sending these request headers with it (never Host, Range or anything hop-by-hop).
pub fn register_with(url: &str, headers: Vec<(String, String)>) -> Result<String, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) { return Err("only http(s) URLs can be proxied".into()); }
    const NOT: [&str; 6] = ["host", "range", "connection", "content-length", "transfer-encoding", "upgrade"];
    if let Some((k, _)) = headers.iter().find(|(k, v)| NOT.contains(&k.to_ascii_lowercase().as_str()) || k.contains([':', '\r', '\n']) || v.contains(['\r', '\n'])) { return Err(format!("the proxy can't send the header {k:?}")); }
    let p = proxy()?; let t = p.routes.lock().map_err(|e| e.to_string())?.put_route(Route { url: url.into(), headers });
    Ok(format!("{}/p/{}", p.base, t))
}
/// The loopback URL of a native plugin's media stream (plugin spec §5.3, `api.media.url`).
pub fn stream_url(id: &str) -> Result<String, String> {
    if bootleg_plugin_api::media().get(id).is_none() { return Err("no such media stream".into()); }
    Ok(format!("{}/s/{}", proxy()?.base, id))
}

#[tauri::command]
pub fn media_proxy(url: String, headers: Option<HashMap<String, String>>) -> Result<String, String> {
    let mut h: Vec<(String, String)> = headers.unwrap_or_default().into_iter().collect(); h.sort(); register_with(&url, h)
}
#[tauri::command]
pub fn media_url(id: String) -> Result<String, String> { stream_url(&id) }

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn a_full_table_drops_the_longest_unused_url() {
        let mut t = Table::default();
        let keys: Vec<String> = (0..KEEP).map(|i| t.put(&format!("http://x/{i}"))).collect();
        assert_eq!(t.put("http://x/0"), keys[0], "asked for again: same token, and now the newest");
        for i in 0..3 { t.put(&format!("http://x/new{i}")); }
        assert_eq!(t.urls.len(), KEEP);
        assert!(t.urls.contains_key(&keys[0]) && t.urls.contains_key(&keys[KEEP - 1]));
        assert!((1..4).all(|i| !t.urls.contains_key(&keys[i])), "the three oldest went");
    }
    #[test]
    fn streams_ranges_with_cors_and_only_registered_urls() {
        // a stand-in origin server without CORS
        let origin = Server::http("127.0.0.1:0").unwrap(); let port = origin.server_addr().to_ip().unwrap().port();
        thread::spawn(move || for req in origin.incoming_requests() {
            let body: Vec<u8> = (0..=255u8).collect(); let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.to_string());
            let r = match range { Some(_) => Response::from_data(body[10..20].to_vec()).with_status_code(206).with_header(hdr("Content-Range", "bytes 10-19/256").unwrap()), None => Response::from_data(body) };
            let _ = req.respond(r.with_header(hdr("Content-Type", "audio/flac").unwrap()));
        });
        let local = register(&format!("http://127.0.0.1:{port}/a.flac?X-Plex-Token=secret")).unwrap();
        assert!(local.starts_with("http://127.0.0.1:") && !local.contains("secret"), "{local}");
        assert_eq!(register(&format!("http://127.0.0.1:{port}/a.flac?X-Plex-Token=secret")).unwrap(), local, "the same URL keeps its token");
        let r = ureq::get(&local).call().unwrap(); assert_eq!(r.header("Access-Control-Allow-Origin"), Some("*")); assert_eq!(r.header("Content-Type"), Some("audio/flac"));
        let mut b = vec![]; r.into_reader().read_to_end(&mut b).unwrap(); assert_eq!(b.len(), 256);
        let r = ureq::get(&local).set("Range", "bytes=10-19").call().unwrap(); assert_eq!(r.status(), 206); assert_eq!(r.header("Content-Range"), Some("bytes 10-19/256"));
        let mut b = vec![]; r.into_reader().read_to_end(&mut b).unwrap(); assert_eq!(b, (10..20u8).collect::<Vec<_>>());
        let base = local.rsplit_once("/p/").unwrap().0;
        assert!(matches!(ureq::get(&format!("{base}/p/nope")).call(), Err(ureq::Error::Status(404, _))), "unknown tokens are refused");
        assert!(register("file:///etc/passwd").is_err());
    }
    #[test]
    fn sends_the_registered_headers_and_refuses_unsafe_ones() {
        let origin = Server::http("127.0.0.1:0").unwrap(); let port = origin.server_addr().to_ip().unwrap().port();
        thread::spawn(move || for req in origin.incoming_requests() {
            let v = req.headers().iter().find(|h| h.field.equiv("Client-DAAP-Validation")).map(|h| h.value.to_string()).unwrap_or_default();
            let _ = req.respond(Response::from_string(v));
        });
        let u = format!("http://127.0.0.1:{port}/databases/1/items/7.mp3?session-id=3");
        let a = register_with(&u, vec![("Client-DAAP-Validation".into(), "ABC".into())]).unwrap();
        let b = register_with(&u, vec![("Client-DAAP-Validation".into(), "DEF".into())]).unwrap();
        assert_ne!(a, b, "the same URL with other headers is another route");
        assert_eq!(ureq::get(&a).call().unwrap().into_string().unwrap(), "ABC");
        assert_eq!(ureq::get(&b).call().unwrap().into_string().unwrap(), "DEF");
        assert!(register_with(&u, vec![("Host".into(), "evil".into())]).is_err());
        assert!(register_with(&u, vec![("X-A".into(), "1\r\nX-B: 2".into())]).is_err());
    }
    #[test]
    fn serves_native_streams_with_ranges() {
        struct Bytes(Vec<u8>);
        impl bootleg_plugin_api::MediaSource for Bytes {
            fn len(&self) -> u64 { self.0.len() as u64 }
            fn mime(&self) -> String { "audio/ogg".into() }
            fn read_at(&self, o: u64, b: &mut [u8]) -> std::io::Result<usize> { let o = (o as usize).min(self.0.len()); let n = b.len().min(self.0.len() - o); b[..n].copy_from_slice(&self.0[o..o + n]); Ok(n) }
        }
        let id = bootleg_plugin_api::media().register(Box::new(Bytes((0..=255u8).collect())));
        let u = stream_url(&id).unwrap(); assert!(u.contains("/s/"), "{u}");
        let r = ureq::get(&u).call().unwrap(); assert_eq!(r.status(), 200); assert_eq!(r.header("Content-Type"), Some("audio/ogg")); assert_eq!(r.header("Access-Control-Allow-Origin"), Some("*"));
        let mut b = vec![]; r.into_reader().read_to_end(&mut b).unwrap(); assert_eq!(b.len(), 256);
        let r = ureq::get(&u).set("Range", "bytes=250-").call().unwrap(); assert_eq!(r.status(), 206); assert_eq!(r.header("Content-Range"), Some("bytes 250-255/256"));
        let mut b = vec![]; r.into_reader().read_to_end(&mut b).unwrap(); assert_eq!(b, (250..=255u8).collect::<Vec<_>>());
        assert!(stream_url("nope").is_err());
        let base = u.rsplit_once("/s/").unwrap().0; assert!(matches!(ureq::get(&format!("{base}/s/nope")).call(), Err(ureq::Error::Status(404, _))));
    }
}
