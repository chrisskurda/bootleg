// This computer as a cast target (link protocol §6b; SAFE-BOOTLEG-020): a paired bootleg-pod (or another computer) hands it
// tracks over the encrypted link and controls playback; the page plays them in the player. Off until the user turns it on
// (Settings → Features → Receive casts). Only local subnets are served; a sender is accepted only after its pairing code is
// confirmed in the window (one prompt at a time, 60 s); tracks are written whole into the app's cast folder, checked by
// SHA-256, never longer than 1 GB, only audio extensions; nothing is ever fetched from an address a sender names.
use crate::link::{dir, hello, identity};
use bootleg_link::{accept, discovery::Announce, local_peer, Gate, Msg, Peers, Verdict, Writer};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// A new player can pair only while the window is open, at most this long (bootleg-pod SAFE-POD-018)
const WINDOW: Duration = Duration::from_secs(15 * 60);

/// A limit that counts the running clock and the wall clock both (a sleeping computer's running clock may stand still),
/// over when either is. Only this computer's clocks; a sender's is never read.
#[derive(Clone, Copy, Debug)]
pub struct Deadline { mono: Instant, wall: std::time::SystemTime }
impl Deadline {
    pub fn after(d: Duration) -> Deadline { Deadline { mono: Instant::now() + d, wall: std::time::SystemTime::now() + d } }
    pub fn left(&self) -> Option<Duration> {
        let m = self.mono.checked_duration_since(Instant::now())?;
        let w = self.wall.duration_since(std::time::SystemTime::now()).ok()?;
        let d = m.min(w); if d.is_zero() { None } else { Some(d) }
    }
    pub fn passed(&self) -> bool { self.left().is_none() }
}

/// What the person grants a player that asks to pair
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Grant { No, /** hours, by this computer's own running clock; forgotten when bootleg closes */ Guest(u32), Permanent }
use tauri::{ipc::Channel, AppHandle, Manager, State};

const MAX_TRACK: u64 = 1 << 30;
const AUDIO: [&str; 7] = ["flac", "mp3", "ogg", "oga", "m4a", "aac", "wav"];

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TargetEvent {
    /// a sender asks to pair: confirm it if the code matches the one on its screen
    Pair { name: String, code: String },
    PairEnd,
    /// a whole, checked track is in `path`; `mode` is play, next or add
    Track { id: String, path: String, title: String, artist: String, album: String, secs: f64, mode: String },
    Cmd { cmd: String, value: Option<f64> },
    /// a guest left (or its time was up): these tracks' files are gone, take them out of the queue
    Gone { ids: Vec<String> },
    Sender { name: String, connected: bool },
}

#[derive(Default)]
pub struct Target {
    run: Mutex<Option<Running>>,
    answer: Mutex<Option<mpsc::Sender<Grant>>>,
    /// until when new players may pair (this computer's clock), and the guests (key, until)
    window: Mutex<Option<Deadline>>,
    guests: Mutex<Vec<(Vec<u8>, Deadline)>>,
    /// a guest's tracks (id → file): temporary, removed when over or when the guest leaves
    temps: Mutex<std::collections::HashMap<String, PathBuf>>,
    /// the connected sender's writer (state and done go to it), and the latest state the page reported
    writer: Mutex<Option<Arc<Mutex<Writer>>>>,
    state: Mutex<Value>,
}
impl Target {
    pub(crate) fn set_window(&self, open: bool) { *self.window.lock().unwrap() = if open { Some(Deadline::after(WINDOW)) } else { None } }
    pub(crate) fn window_left(&self) -> Option<u64> {
        let mut w = self.window.lock().unwrap();
        match *w { Some(d) => { let l = d.left().map(|d| d.as_secs().max(1)); if l.is_none() { *w = None } l } None => None }
    }
    fn guest_until(&self, key: &[u8]) -> Option<Deadline> {
        let mut g = self.guests.lock().unwrap(); g.retain(|(_, u)| !u.passed());
        g.iter().find(|(k, _)| k.as_slice() == key).map(|(_, u)| *u)
    }
}
struct Running { stop: Arc<AtomicBool>, _announce: Option<Announce>, port: u16 }

fn cast_dir(app: &AppHandle) -> PathBuf { dir(app).join("cast") }
fn senders(app: &AppHandle) -> Peers { Peers::load(Some(&dir(app).join("link-senders.json"))) }
fn safe_id(s: &str) -> bool { !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) }
fn clip(v: &Value, k: &str) -> String { v[k].as_str().unwrap_or_default().chars().filter(|c| !c.is_control()).take(256).collect() }

/// Start listening and announcing. Returns the port.
#[tauri::command]
pub fn cast_target_start(app: AppHandle, on_event: Channel<TargetEvent>) -> Result<u16, String> {
    let t = app.state::<Arc<Target>>().inner().clone();
    if let Some(r) = t.run.lock().unwrap().as_ref() { return Ok(r.port) }
    let me = identity()?; let hello = hello(&app);
    let listener = bootleg_link::listen().map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let _ = std::fs::remove_dir_all(cast_dir(&app)); std::fs::create_dir_all(cast_dir(&app)).map_err(|e| e.to_string())?;
    let announce = Announce::start(&hello.name, &hello.id, port, "cast").map_err(|e| eprintln!("cast target: not announced: {e}")).ok();
    let stop = Arc::new(AtomicBool::new(false));
    *t.run.lock().unwrap() = Some(Running { stop: stop.clone(), _announce: announce, port });
    let sink: Sink = Arc::new(move |e| { let _ = on_event.send(e); });
    let ctx = Arc::new(Ctx { dir: cast_dir(&app), senders: dir(&app).join("link-senders.json"), t: t.clone() });
    let stop2 = stop.clone();
    std::thread::Builder::new().name("cast-target".into()).spawn(move || {
        let gate = Arc::new(Mutex::new(Gate::default()));
        let _ = listener.set_nonblocking(true);
        while !stop2.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, addr)) => {
                    let _ = stream.set_nonblocking(false);
                    if !local_peer(addr.ip()) { continue }      // SAFE-BOOTLEG-020: this network only
                    let (ctx, me2, hello2, sink, gate, stop) = (ctx.clone(), me.clone(), hello.clone(), sink.clone(), gate.clone(), stop2.clone());
                    std::thread::spawn(move || { if let Err(e) = session(&ctx, stream, addr.ip(), &me2, &hello2, &sink, &gate, &stop) { eprintln!("cast target: {e}"); } });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => std::thread::sleep(Duration::from_millis(500)),
            }
        }
    }).map_err(|e| e.to_string())?;
    Ok(port)
}

#[tauri::command]
pub fn cast_target_stop(app: AppHandle) {
    let t = app.state::<Arc<Target>>();
    if let Some(r) = t.run.lock().unwrap().take() { r.stop.store(true, Ordering::Relaxed) }
    if let Some(a) = t.answer.lock().unwrap().take() { let _ = a.send(Grant::No); }
    t.set_window(false); t.guests.lock().unwrap().clear(); t.temps.lock().unwrap().clear();
    if let Some(w) = t.writer.lock().unwrap().take() { w.lock().unwrap().shutdown() }
    let _ = std::fs::remove_dir_all(cast_dir(&app));
}
/// The window's answer to a pairing question
#[tauri::command]
pub fn cast_target_answer(t: State<Arc<Target>>, grant: String, hours: Option<u32>) {
    let g = match grant.as_str() { "guest" => Grant::Guest(hours.unwrap_or(4).clamp(1, 24)), "permanent" => Grant::Permanent, _ => Grant::No };
    if let Some(a) = t.answer.lock().unwrap().take() { let _ = a.send(g); }
}
/// Open (or close) the window in which a new player may pair; returns the seconds left, if open
#[tauri::command]
pub fn cast_target_window(t: State<Arc<Target>>, open: bool) -> Option<u64> { t.set_window(open); t.window_left() }
#[tauri::command]
pub fn cast_target_window_left(t: State<Arc<Target>>) -> Option<u64> { t.window_left() }
/// What the player is doing now, as the page sees it: `{ id, playing, pos, dur, volume, ended, queue }`; sent on to the sender
#[tauri::command]
pub fn cast_target_state(t: State<Arc<Target>>, state: Value) {
    let mut v = state; v["type"] = json!("cast.state");
    let changed = { let mut g = t.state.lock().unwrap(); let c = *g != v; *g = v.clone(); c };
    if changed { if let Some(w) = t.writer.lock().unwrap().as_ref() { let _ = w.lock().unwrap().send(&v.to_string()); } }
}
/// A cast track is over
#[tauri::command]
pub fn cast_target_done(t: State<Arc<Target>>, id: String) { if let Some(p) = t.temps.lock().unwrap().remove(&id) { let _ = std::fs::remove_file(p); } if let Some(w) = t.writer.lock().unwrap().as_ref() { let _ = w.lock().unwrap().send(&json!({ "type": "cast.done", "id": id }).to_string()); } }
#[tauri::command]
pub fn cast_target_senders(app: AppHandle) -> Vec<bootleg_link::Peer> { senders(&app).list }
#[tauri::command]
pub fn cast_target_forget(app: AppHandle, id: String) -> Result<(), String> { senders(&app).forget(&id) }

/// What a session needs from the app, so it can be tested without one
pub(crate) struct Ctx { pub dir: PathBuf, pub senders: PathBuf, pub t: Arc<Target> }

pub(crate) type Sink = Arc<dyn Fn(TargetEvent) + Send + Sync>;

struct Incoming { id: String, part: PathBuf, whole: PathBuf, file: std::fs::File, size: u64, got: u64, sha: Sha256, meta: (String, String, String, f64, String) }

#[allow(clippy::too_many_arguments)]
fn session(ctx: &Ctx, stream: std::net::TcpStream, ip: IpAddr, me: &bootleg_link::Identity, hello: &bootleg_link::Hello, sink: &Sink, gate: &Arc<Mutex<Gate>>, stop: &Arc<AtomicBool>) -> Result<(), String> {
    let t = &ctx.t;
    let mut h = accept(stream, me, hello)?;
    h.peer.name = h.peer.name.chars().filter(|c| !c.is_control()).take(64).collect();
    let emit = |e: TargetEvent| sink(e);
    let send = |h: &mut bootleg_link::Handshaken, v: &Verdict| h.conn.send(&serde_json::to_string(v).unwrap_or_default()).map_err(|e| e.to_string());
    let mut peers = Peers::load(Some(&ctx.senders));
    // a permanent pairing, a guest whose time is not up, or (window open) a new player the person confirms
    let mut until: Option<Deadline> = t.guest_until(&h.peer_key);
    let verdict = if peers.known(&h.peer_key).is_some() || until.is_some() { Verdict::ok() } else {
        if t.window_left().is_none() { return send(&mut h, &Verdict::no("closed")) }
        if !gate.lock().unwrap().allows(ip) { return Err("too many refused pairings; ignored for now".into()) }
        if !h.committed { return send(&mut h, &Verdict::no("update")) }
        let (tx, rx) = mpsc::channel();
        { let mut a = t.answer.lock().unwrap(); if a.is_some() { drop(a); return send(&mut h, &Verdict::no("busy")) } *a = Some(tx); }
        emit(TargetEvent::Pair { name: h.peer.name.clone(), code: h.code.clone() });
        let grant = rx.recv_timeout(bootleg_link::PAIR_WAIT).unwrap_or(Grant::No);
        t.answer.lock().unwrap().take(); emit(TargetEvent::PairEnd);
        match grant {
            Grant::No => { gate.lock().unwrap().refused(ip); return send(&mut h, &Verdict::no("refused")) }
            Grant::Guest(hours) => { let u = Deadline::after(Duration::from_secs(hours as u64 * 3600)); t.guests.lock().unwrap().push((h.peer_key.clone(), u)); until = Some(u); }
            Grant::Permanent => peers.add(&h.peer_key, &h.peer)?,
        }
        // one pairing per opening
        t.set_window(false);
        Verdict::paired()
    };
    send(&mut h, &verdict)?;
    let name = h.peer.name.clone();
    let (mut reader, writer) = h.conn.split();
    let writer = Arc::new(Mutex::new(writer));
    writer.lock().unwrap().send(&json!({ "type": "device", "name": hello.name, "kind": "computer", "caps": ["cast"] }).to_string()).map_err(|e| e.to_string())?;
    // one sender at a time: a new one takes over the reports
    *t.writer.lock().unwrap() = Some(writer.clone());
    emit(TargetEvent::Sender { name: name.clone(), connected: true });
    // its state, about every second
    let alive = Arc::new(AtomicBool::new(true));
    { let (w, a, t2, stop) = (writer.clone(), alive.clone(), ctx.t.clone(), stop.clone()); std::thread::spawn(move || {
        while a.load(Ordering::Relaxed) && !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_secs(1));
            let v = t2.state.lock().unwrap().clone();
            if !v.is_null() && w.lock().unwrap().send(&v.to_string()).is_err() { break }
        }
    }); }
    // a guest ends by this computer's own clock
    let guest = until.is_some();
    if let Some(u) = until { let (w, a, stop) = (writer.clone(), alive.clone(), stop.clone()); std::thread::spawn(move || {
        while a.load(Ordering::Relaxed) && !stop.load(Ordering::Relaxed) && !u.passed() { std::thread::sleep(Duration::from_millis(250)); }
        if a.load(Ordering::Relaxed) { w.lock().unwrap().shutdown() }
    }); }
    let mut mine: Vec<String> = vec![];
    let reply = |v: Value| { let _ = writer.lock().unwrap().send(&v.to_string()); };
    let mut cur: Option<Incoming> = None;
    let res = (|| -> Result<(), String> { loop {
        match reader.recv_msg().map_err(|e| e.to_string())? {
            Msg::Bin(b) => { let Some(i) = &mut cur else { continue };
                i.got += b.len() as u64;
                if i.got > i.size { let _ = std::fs::remove_file(&i.part); cur = None; reply(json!({ "type": "cast.error", "error": "more than the offered size" })); continue }
                let i = cur.as_mut().unwrap(); i.sha.update(&b); i.file.write_all(&b).map_err(|e| e.to_string())?; }
            Msg::Text(text) => {
                let Ok(v) = serde_json::from_str::<Value>(&text) else { continue };
                match v["type"].as_str().unwrap_or("") {
                    "cast.offer" => {
                        let id = v["id"].as_str().unwrap_or_default().to_string();
                        let (ext, size, mode) = (v["ext"].as_str().unwrap_or_default().to_lowercase(), v["size"].as_u64().unwrap_or(0), v["mode"].as_str().unwrap_or("play").to_string());
                        let bad = |e: &str| reply(json!({ "type": "cast.offer", "id": id, "ok": false, "error": e }));
                        if !safe_id(&id) { bad("bad id"); continue }
                        if !AUDIO.contains(&ext.as_str()) { bad("bad type"); continue }
                        if size == 0 || size > MAX_TRACK { bad("bad size"); continue }
                        if !["play", "next", "add"].contains(&mode.as_str()) { bad("bad mode"); continue }
                        if cur.is_some() { bad("busy"); continue }
                        // a guest's files are named apart: they are temporary
                        let whole = ctx.dir.join(format!("{}{id}.{ext}", if guest { "guest-" } else { "" }));
                        let meta = (clip(&v, "title"), clip(&v, "artist"), clip(&v, "album"), v["secs"].as_f64().unwrap_or(0.0), mode.clone());
                        if std::fs::metadata(&whole).map(|m| m.len() == size).unwrap_or(false) {
                            reply(json!({ "type": "cast.offer", "id": id, "ok": true, "have": true }));
                            if guest { t.temps.lock().unwrap().insert(id.clone(), whole.clone()); mine.push(id.clone()); }
                            emit(TargetEvent::Track { id, path: whole.to_string_lossy().into(), title: meta.0, artist: meta.1, album: meta.2, secs: meta.3, mode });
                            continue
                        }
                        let part = ctx.dir.join(format!("{}{id}.{ext}.part", if guest { "guest-" } else { "" }));
                        let file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
                        cur = Some(Incoming { id: id.clone(), part, whole, file, size, got: 0, sha: Sha256::new(), meta });
                        reply(json!({ "type": "cast.offer", "id": id, "ok": true }));
                    }
                    "cast.end" => {
                        let Some(i) = cur.take() else { continue };
                        let want = v["sha256"].as_str().unwrap_or_default().to_lowercase();
                        let got: String = i.sha.clone().finalize().iter().map(|b| format!("{b:02x}")).collect();
                        let ok = i.got == i.size && got == want;
                        drop(i.file);
                        if ok && std::fs::rename(&i.part, &i.whole).is_ok() {
                            reply(json!({ "type": "cast.end", "id": i.id, "ok": true }));
                            if guest { t.temps.lock().unwrap().insert(i.id.clone(), i.whole.clone()); mine.push(i.id.clone()); }
                            emit(TargetEvent::Track { id: i.id, path: i.whole.to_string_lossy().into(), title: i.meta.0, artist: i.meta.1, album: i.meta.2, secs: i.meta.3, mode: i.meta.4 });
                        } else { let _ = std::fs::remove_file(&i.part); reply(json!({ "type": "cast.end", "id": i.id, "ok": false, "error": "damaged" })); }
                    }
                    "cast.cmd" => {
                        let cmd = v["cmd"].as_str().unwrap_or_default().to_string(); let value = v["value"].as_f64();
                        let needs = matches!(cmd.as_str(), "seek" | "volume");
                        if !["play", "pause", "toggle", "next", "prev", "stop", "clear", "seek", "volume"].contains(&cmd.as_str()) || (needs && value.is_none()) { reply(json!({ "type": "cast.error", "error": "unknown command" })); continue }
                        emit(TargetEvent::Cmd { cmd, value });
                    }
                    _ => {}
                }
            }
        }
    } })();
    if let Some(i) = cur.take() { drop(i.file); let _ = std::fs::remove_file(&i.part); }
    alive.store(false, Ordering::Relaxed);
    // what a guest cast does not outlast the guest
    if guest { let mut gone = vec![]; for id in mine { if let Some(p) = t.temps.lock().unwrap().remove(&id) { let _ = std::fs::remove_file(p); gone.push(id) } } if !gone.is_empty() { emit(TargetEvent::Gone { ids: gone }) } }
    { let mut w = t.writer.lock().unwrap(); if w.as_ref().is_some_and(|x| Arc::ptr_eq(x, &writer)) { *w = None } }
    emit(TargetEvent::Sender { name, connected: false });
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use bootleg_link::{connect, Hello, Identity};
    use std::time::Instant;

    /// A player pairs (the window confirms the code), casts a track over the link, controls playback, and the track is kept
    /// only whole and checked; a damaged one is thrown away.
    #[test]
    fn a_sender_pairs_casts_a_checked_track_and_controls_playback() {
        let base = std::env::temp_dir().join(format!("bootleg-cast-target-{}", std::process::id())); let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("cast")).unwrap();
        let t = Arc::new(Target::default());
        t.set_window(true);
        let ctx = Arc::new(Ctx { dir: base.join("cast"), senders: base.join("senders.json"), t: t.clone() });
        let (ev_tx, ev_rx) = mpsc::channel::<TargetEvent>();
        let ev_tx = Mutex::new(ev_tx);
        let sink: Sink = Arc::new(move |e| { let _ = ev_tx.lock().unwrap().send(e); });
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let addr = l.local_addr().unwrap();
        let (me, hello, gate, stop) = (Identity::generate().unwrap(), Hello::new("desk", "Desk", "bootleg"), Arc::new(Mutex::new(Gate::default())), Arc::new(AtomicBool::new(false)));
        { let (ctx, sink, gate, stop) = (ctx.clone(), sink.clone(), gate.clone(), stop.clone()); std::thread::spawn(move || { let (s, a) = l.accept().unwrap(); let _ = session(&ctx, s, a.ip(), &me, &hello, &sink, &gate, &stop); }); }
        let mut h = connect(addr, &Identity::generate().unwrap(), &Hello::new("pod", "Handheld", "bootleg-pod")).unwrap();
        // the window is asked, and says yes
        let ask = ev_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let TargetEvent::Pair { name, code } = ask else { panic!("expected a pairing question") };
        assert_eq!((name.as_str(), code.as_str()), ("Handheld", h.code.as_str()));
        let t0 = Instant::now(); while t.answer.lock().unwrap().is_none() { assert!(t0.elapsed() < Duration::from_secs(5)); std::thread::sleep(Duration::from_millis(10)) }
        if let Some(a) = t.answer.lock().unwrap().take() { a.send(Grant::Permanent).unwrap(); }
        h.conn.set_read_timeout(Some(Duration::from_secs(5)));
        let v: Verdict = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); assert!(v.ok && v.paired);
        let dev: Value = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); assert_eq!(dev["caps"][0], "cast");
        let rt = |h: &mut bootleg_link::Handshaken, ty: &str| -> Value { loop { let v: Value = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); if v["type"] == ty { return v } } };
        let cast = |h: &mut bootleg_link::Handshaken, id: &str, bytes: &[u8], claim: &str| -> Value {
            h.conn.send(&json!({ "type": "cast.offer", "id": id, "title": "Song", "artist": "Band", "ext": "flac", "size": bytes.len(), "secs": 3.0, "mode": "play" }).to_string()).unwrap();
            assert_eq!(rt(h, "cast.offer")["ok"], true);
            h.conn.send_bytes(bytes).unwrap();
            h.conn.send(&json!({ "type": "cast.end", "id": id, "sha256": claim }).to_string()).unwrap();
            rt(h, "cast.end")
        };
        let data = vec![7u8; 3000];
        let sha: String = Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect();
        // a damaged track (wrong checksum) is refused and kept nowhere
        assert_eq!(cast(&mut h, "bad", &data, &"0".repeat(64))["ok"], false);
        assert!(!base.join("cast/bad.flac").exists() && !base.join("cast/bad.flac.part").exists());
        // a whole one is kept and handed to the page
        assert_eq!(cast(&mut h, "good", &data, &sha)["ok"], true);
        let mut got = None; while let Ok(e) = ev_rx.recv_timeout(Duration::from_secs(2)) { if let TargetEvent::Track { id, path, title, mode, .. } = e { got = Some((id, path, title, mode)); break } }
        let (id, path, title, mode) = got.expect("a track event");
        assert_eq!((id.as_str(), title.as_str(), mode.as_str()), ("good", "Song", "play"));
        assert_eq!(std::fs::read(path).unwrap(), data);
        // an oversize, unknown-type or badly named offer is refused
        for bad in [json!({ "id": "x", "ext": "exe", "size": 5 }), json!({ "id": "../x", "ext": "flac", "size": 5 }), json!({ "id": "y", "ext": "flac", "size": 0 })] {
            let mut o = bad; o["type"] = json!("cast.offer"); o["mode"] = json!("play"); h.conn.send(&o.to_string()).unwrap();
            assert_eq!(rt(&mut h, "cast.offer")["ok"], false);
        }
        // commands reach the page; an unknown one is an error
        h.conn.send(r#"{"type":"cast.cmd","cmd":"seek","value":42}"#).unwrap();
        let mut cmd = None; while let Ok(e) = ev_rx.recv_timeout(Duration::from_secs(2)) { if let TargetEvent::Cmd { cmd: c, value } = e { cmd = Some((c, value)); break } }
        assert_eq!(cmd, Some(("seek".to_string(), Some(42.0))));
        h.conn.send(r#"{"type":"cast.cmd","cmd":"explode"}"#).unwrap();
        assert_eq!(rt(&mut h, "cast.error")["error"], "unknown command");
        // the page's state goes to the sender
        let st = json!({ "id": "good", "playing": true, "pos": 1.5, "dur": 3.0, "volume": 80, "ended": false, "queue": ["good"] });
        { let mut v = st.clone(); v["type"] = json!("cast.state"); *t.state.lock().unwrap() = v.clone(); if let Some(w) = t.writer.lock().unwrap().as_ref() { w.lock().unwrap().send(&v.to_string()).unwrap(); } }
        assert_eq!(rt(&mut h, "cast.state")["pos"], 1.5);
        stop.store(true, Ordering::Relaxed); drop(h); let _ = std::fs::remove_dir_all(&base);
    }

    fn rig(tag: &str, window: bool) -> (std::path::PathBuf, Arc<Target>, mpsc::Receiver<TargetEvent>, std::net::SocketAddr, Arc<AtomicBool>) {
        let base = std::env::temp_dir().join(format!("bootleg-cast-{tag}-{}", std::process::id())); let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("cast")).unwrap();
        let t = Arc::new(Target::default()); if window { t.set_window(true) }
        let ctx = Arc::new(Ctx { dir: base.join("cast"), senders: base.join("senders.json"), t: t.clone() });
        let (ev_tx, ev_rx) = mpsc::channel::<TargetEvent>(); let ev_tx = Mutex::new(ev_tx);
        let sink: Sink = Arc::new(move |e| { let _ = ev_tx.lock().unwrap().send(e); });
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let addr = l.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        { let (stop, gate) = (stop.clone(), Arc::new(Mutex::new(Gate::default()))); std::thread::spawn(move || { let me = Identity::generate().unwrap(); let hello = Hello::new("desk", "Desk", "bootleg");
            while let Ok((s, a)) = l.accept() { let (ctx, sink, gate, stop, me, hello) = (ctx.clone(), sink.clone(), gate.clone(), stop.clone(), me.clone(), hello.clone()); std::thread::spawn(move || { let _ = session(&ctx, s, a.ip(), &me, &hello, &sink, &gate, &stop); }); } }); }
        (base, t, ev_rx, addr, stop)
    }

    /// New players are turned away unless the window is open; a guest's tracks do not outlast the guest
    #[test]
    fn pairing_needs_the_window_and_a_guests_files_go_with_the_guest() {
        let (base, t, ev, addr, _stop) = rig("window", false);
        let id = Identity::generate().unwrap();
        let mut h = connect(addr, &id, &Hello::new("pod", "Handheld", "bootleg-pod")).unwrap();
        h.conn.set_read_timeout(Some(Duration::from_secs(5)));
        let v: Verdict = serde_json::from_str(&h.conn.recv().unwrap()).unwrap();
        assert!(!v.ok && v.reason.as_deref() == Some("closed"), "{v:?}");
        // opened: a guest is granted, casts a track, and leaves
        t.set_window(true); assert!(t.window_left().is_some());
        let mut h = connect(addr, &id, &Hello::new("pod", "Handheld", "bootleg-pod")).unwrap();
        h.conn.set_read_timeout(Some(Duration::from_secs(5)));
        let t0 = Instant::now(); while t.answer.lock().unwrap().is_none() { assert!(t0.elapsed() < Duration::from_secs(5)); std::thread::sleep(Duration::from_millis(10)) }
        t.answer.lock().unwrap().take().unwrap().send(Grant::Guest(1)).unwrap();
        let v: Verdict = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); assert!(v.ok && v.paired);
        assert!(t.window_left().is_none(), "one pairing per opening");
        assert!(Peers::load(Some(&base.join("senders.json"))).list.is_empty(), "a guest is not remembered on disk");
        let data = vec![5u8; 2000]; let sha: String = Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect();
        loop { let v: Value = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); if v["type"] == "device" { break } }
        h.conn.send(&json!({ "type": "cast.offer", "id": "g", "ext": "mp3", "size": data.len(), "mode": "play" }).to_string()).unwrap();
        loop { let v: Value = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); if v["type"] == "cast.offer" { break } }
        h.conn.send_bytes(&data).unwrap();
        h.conn.send(&json!({ "type": "cast.end", "id": "g", "sha256": sha }).to_string()).unwrap();
        loop { let v: Value = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); if v["type"] == "cast.end" { assert_eq!(v["ok"], true); break } }
        let file = base.join("cast/guest-g.mp3"); assert!(file.exists());
        // while its time is not up the same guest comes back without a window or a question
        drop(h);
        let t0 = Instant::now(); while file.exists() { assert!(t0.elapsed() < Duration::from_secs(5), "the guest's file stayed"); std::thread::sleep(Duration::from_millis(20)) }
        let gone = std::iter::from_fn(|| ev.try_recv().ok()).any(|e| matches!(e, TargetEvent::Gone { ids } if ids == vec!["g".to_string()]));
        assert!(gone);
        let mut h = connect(addr, &id, &Hello::new("pod", "Handheld", "bootleg-pod")).unwrap();
        h.conn.set_read_timeout(Some(Duration::from_secs(5)));
        let v: Verdict = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); assert!(v.ok && !v.paired, "{v:?}");
        // time up (the receiver's clock): turned away
        t.guests.lock().unwrap().iter_mut().for_each(|g| g.1 = Deadline { mono: Instant::now(), wall: std::time::SystemTime::now() });
        drop(h);
        let mut h = connect(addr, &id, &Hello::new("pod", "Handheld", "bootleg-pod")).unwrap();
        h.conn.set_read_timeout(Some(Duration::from_secs(5)));
        let v: Verdict = serde_json::from_str(&h.conn.recv().unwrap()).unwrap(); assert_eq!(v.reason.as_deref(), Some("closed"));
        let _ = std::fs::remove_dir_all(&base);
    }
}
