// The link to bootleg-pod players (vendor/bootleg-link; spec: contracts/link_protocol.md in bootleg-pod): find players on
// the local network (mDNS), pair once (both screens show the same code; the user presses A on the player), then open
// encrypted, mutually authenticated sessions (Noise XX) that the page uses like a WebSocket (src/lib/link.js).
//   * this computer's key: the OS credential store, `link/identity` (docs/SECRETS.md)
//   * paired players: link-peers.json in the app-data folder (a throwaway folder under the self-test)
//   * a known player whose key changed is refused, never re-trusted silently (bootleg_link::check_player)
//   * a player on a USB cable (Android) has the address `usb:<serial>` (link_usb.rs, link protocol §3a); everything
//     above the cable is the same
use crate::link_usb;
use bootleg_link::{check_player, connect, connect_stream, discovery, Hello, Identity, Peer, Peers, Verdict, Writer};
use bootleg_plugin_api::secrets;
use serde::Serialize;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{atomic::{AtomicU64, Ordering}, mpsc::{sync_channel, SyncSender}, Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager, State};

const KEY_SECRET: &str = "link/identity";
const FIND_FOR: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Links {
    sessions: Mutex<HashMap<u64, Open>>, next: AtomicU64,
    /// player id → its open session; what each player said about itself (link protocol §6a); where a running Wi-Fi sync wants its replies
    pub(crate) ids: Mutex<HashMap<String, u64>>, pub(crate) info: Mutex<HashMap<String, serde_json::Value>>, pub(crate) inbox: Mutex<HashMap<u64, std::sync::mpsc::Sender<serde_json::Value>>>,
    /// what each player last said while casting (link_cast.rs): `state` (cast.state), `done` (cast.done) and how many `done`s came
    pub(crate) casts: Mutex<HashMap<String, serde_json::Value>>,
}

/// An open session's sending side. Each has its own lock, so a slow write to one device (a Wi-Fi sync) never holds up
/// another, and the page's messages wait in a queue of their own rather than on the main thread.
struct Open { writer: Arc<Mutex<Writer>>, queue: SyncSender<String> }
/// page messages that may wait behind a slow write before new ones are refused
const QUEUE: usize = 256;

impl Links {
    fn add(&self, writer: Writer) -> Result<u64, String> {
        let writer = Arc::new(Mutex::new(writer));
        let (queue, waiting) = sync_channel::<String>(QUEUE);
        let w = writer.clone();
        std::thread::Builder::new().name("link-send".into()).spawn(move || {
            // ends when the session is closed (after what is still queued) or a send fails; either way the stream is shut
            // down here, which the reader sees
            for msg in waiting { if w.lock().unwrap().send(&msg).is_err() { break } }
            w.lock().unwrap_or_else(|e| e.into_inner()).shutdown();
        }).map_err(|e| e.to_string())?;
        let handle = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.sessions.lock().unwrap().insert(handle, Open { writer, queue });
        Ok(handle)
    }
    /// The page's message: queued in order, never waiting for the network
    fn queue(&self, handle: u64, msg: String) -> Result<(), String> {
        let s = self.sessions.lock().unwrap();
        s.get(&handle).ok_or("not connected")?.queue.try_send(msg).map_err(|_| "the device isn't taking messages".to_string())
    }
    /// For a caller that may wait and needs to know the bytes went out (link_sync.rs)
    pub(crate) fn writer(&self, handle: u64) -> Option<Arc<Mutex<Writer>>> { self.sessions.lock().unwrap().get(&handle).map(|o| o.writer.clone()) }
    /// Returns at once (the caller may be the main thread): dropping the queue lets the sending thread finish and shut down
    fn close(&self, handle: u64) { self.sessions.lock().unwrap().remove(&handle); }
}

fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn unhex(s: &str) -> Option<Vec<u8>> { (0..s.len()).step_by(2).map(|i| s.get(i..i + 2).and_then(|x| u8::from_str_radix(x, 16).ok())).collect() }

/// This computer's long-term key, made once and kept in the OS credential store.
pub(crate) fn identity() -> Result<Identity, String> {
    if let Some(b) = secrets::get(KEY_SECRET)?.and_then(|s| unhex(&s)).filter(|b| b.len() == 64) { return Ok(Identity { private: b[..32].to_vec(), public: b[32..].to_vec() }) }
    let id = Identity::generate()?;
    secrets::set(KEY_SECRET, &hex(&[id.private.as_slice(), id.public.as_slice()].concat()))?;
    Ok(id)
}
pub(crate) fn dir(app: &AppHandle) -> PathBuf {
    if std::env::var("BOOTLEG_SELFTEST").is_ok() { return std::env::temp_dir().join(format!("bootleg-selftest-link-{}", std::process::id())) }
    app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("bootleg-link"))
}
pub(crate) fn peers(app: &AppHandle) -> Peers { Peers::load(Some(&dir(app).join("link-peers.json"))) }
/// Last address each paired player was reached at (tried before looking on the network again).
fn addrs_file(app: &AppHandle) -> PathBuf { dir(app).join("link-addrs.json") }
fn remember_addr(app: &AppHandle, id: &str, a: &str) {
    let f = addrs_file(app); let mut m: HashMap<String, String> = std::fs::read(&f).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    m.insert(id.into(), a.into()); let _ = std::fs::create_dir_all(dir(app)); let _ = std::fs::write(&f, serde_json::to_vec(&m).unwrap_or_default());
}
fn addrs(app: &AppHandle) -> HashMap<String, String> { std::fs::read(addrs_file(app)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default() }
fn last_addr(app: &AppHandle, id: &str) -> Option<String> { addrs(app).remove(id) }
/// Connect to `ip:port` on the network, or `usb:<serial>` over a cable
fn connect_to(addr: &str, me: &Identity, hello: &Hello) -> Result<bootleg_link::Handshaken, String> {
    if let Some(serial) = addr.strip_prefix(link_usb::PREFIX) { return connect_stream(link_usb::session(serial)?, me, hello) }
    let a: SocketAddr = addr.parse().map_err(|_| format!("not an address: {addr}"))?;
    connect(a, me, hello)
}
/// How this computer introduces itself: a random id kept in the app-data folder, and the computer's name.
pub(crate) fn hello(app: &AppHandle) -> Hello {
    let f = dir(app).join("link-id.txt");
    let id = std::fs::read_to_string(&f).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(1) ^ ((std::process::id() as u128) << 40);
        let id = format!("bootleg-{:012x}", n & 0xffff_ffff_ffff); let _ = std::fs::create_dir_all(dir(app)); let _ = std::fs::write(&f, &id); id
    });
    Hello::new(&id, &computer_name(), "bootleg")
}
fn computer_name() -> String {
    let out = |cmd: &str, args: &[&str]| std::process::Command::new(cmd).args(args).output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|s| !s.is_empty());
    #[cfg(target_os = "macos")] if let Some(n) = out("scutil", &["--get", "ComputerName"]) { return n }
    out("hostname", &[]).or_else(|| std::env::var("COMPUTERNAME").ok()).unwrap_or_else(|| "bootleg".into())
}
fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())? }
}

#[derive(Serialize)]
pub struct Player { name: String, id: String, addrs: Vec<String>, port: u16, caps: String, paired: bool }

/// Players announcing themselves on the local network now.
#[tauri::command]
pub async fn link_browse(app: AppHandle, secs: Option<u64>) -> Result<Vec<Player>, String> {
    blocking(move || {
        let found = discovery::browse(Duration::from_secs(secs.unwrap_or(4).clamp(1, 15)))?;
        let ps = peers(&app);
        let mut out: Vec<Player> = found.into_iter().map(|f| Player { paired: ps.by_id(&f.id).is_some(), addrs: f.addrs.iter().map(|a| a.to_string()).collect(), name: f.name, id: f.id, port: f.port, caps: f.caps }).collect();
        // Android devices on a USB cable: a player paired over one before shows as itself (its last address), else as the device
        let last = addrs(&app);
        for u in link_usb::find() {
            let addr = format!("{}{}", link_usb::PREFIX, u.serial);
            let known = last.iter().find(|(_, a)| **a == addr).map(|(id, _)| id.clone()).and_then(|id| ps.by_id(&id).map(|p| (id, p.name.clone())));
            if let Some((id, _)) = &known { if let Some(p) = out.iter_mut().find(|p| p.id == *id) { p.addrs.insert(0, addr); continue } }
            let (id, name, paired) = match known { Some((id, n)) => (id, n, true), None => (addr.clone(), format!("{} (USB cable)", u.name), false) };
            out.push(Player { name, id, addrs: vec![addr], port: 0, caps: "remote,sync".into(), paired });
        }
        Ok(out)
    }).await
}

#[derive(Serialize, Clone)]
pub struct PairCode { code: String, name: String }

/// Pair with the player at `addr` ("ip:port"): sends the code to `on_code` for the page to show, then waits for the
/// player's answer (the user presses A or B there). Returns the player's name.
#[tauri::command]
pub async fn link_pair(app: AppHandle, addr: String, on_code: Channel<PairCode>) -> Result<String, String> {
    blocking(move || {
        let mut h = connect_to(&addr, &identity()?, &hello(&app))?;
        let mut ps = peers(&app);
        let known = check_player(&ps, &h)?;
        // a player from before the code's commitment: its pairing code could be made to match by someone in the middle
        if !known && !h.committed { return Err(format!("{} is running an older bootleg-pod whose pairing code can't be checked against someone in the middle. Update bootleg-pod on it, then pair again.", h.peer.name)); }
        if !known { let _ = on_code.send(PairCode { code: h.code.clone(), name: h.peer.name.clone() }); }
        h.conn.set_read_timeout(Some(bootleg_link::PAIR_WAIT + Duration::from_secs(5)));
        let v: Verdict = serde_json::from_str(&h.conn.recv().map_err(|e| format!("no answer from the player: {e}"))?).map_err(|e| e.to_string())?;
        if !v.ok { return Err(match v.reason.as_deref() { Some("refused") => "The player said no (or nobody pressed A in time).".into(), Some("update") => "This bootleg is older than the player needs: update bootleg, then pair again (the pairing code could not be checked against someone in the middle).".into(), Some("busy") => "The player is busy (another computer is connected or pairing).".into(), Some("closed") => "That player isn't accepting new pairings: open Allow pairing on it (Settings), then try again.".into(), r => format!("The player refused: {}", r.unwrap_or("?")) }) }
        if v.paired { ps.add(&h.peer_key, &h.peer)?; }
        remember_addr(&app, &h.peer.id, &addr);
        Ok(h.peer.name)
    }).await
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum LinkEvent { Open { name: String }, Message { data: String }, Close { reason: String } }

/// Open a session with a paired player (by id): its last address first, else wherever it is announced now.
#[tauri::command]
pub async fn link_open(app: AppHandle, id: String, on_event: Channel<LinkEvent>) -> Result<u64, String> {
    blocking(move || open_session(&app, &id, move |e| on_event.send(e).is_ok())).await
}

/// The session itself; `sink` takes what the page would see and says whether to go on (the cast commands have no page).
pub(crate) fn open_session(app: &AppHandle, id: &str, sink: impl Fn(LinkEvent) -> bool + Send + 'static) -> Result<u64, String> {
    let (app, id) = (app.clone(), id.to_string());
    let ps = peers(&app);
    if ps.by_id(&id).is_none() { return Err("not paired with this player".into()) }
    let last = last_addr(&app, &id);
    let try_all = |tries: &[String]| -> Option<bootleg_link::Handshaken> { tries.iter().find_map(|a| connect_to(a, &identity().ok()?, &hello(&app)).ok().filter(|h| h.peer.id == id).map(|h| { remember_addr(&app, &id, a); h })) };
    let mut h = try_all(&last.iter().cloned().collect::<Vec<_>>());
    if h.is_none() {
        let tries: Vec<String> = discovery::browse(FIND_FOR)?.into_iter().filter(|f| f.id == id).flat_map(|f| f.addrs.into_iter().map(move |ip| SocketAddr::new(ip, f.port).to_string())).collect();
        h = try_all(&tries);
    }
    // a player last reached by cable: any Android device on USB that is in accessory mode already may be it
    if h.is_none() && last.as_deref().is_some_and(|a| a.starts_with(link_usb::PREFIX)) {
        let tries: Vec<String> = link_usb::find().into_iter().filter(|u| u.accessory).map(|u| format!("{}{}", link_usb::PREFIX, u.serial)).collect();
        h = try_all(&tries);
    }
    let mut h = h.ok_or("the player isn't on the network or a USB cable (is its Remote on?)")?;
    // a player id we paired must show the key we stored; anything else is refused (SAFE-POD-011)
    if !check_player(&ps, &h)? { return Err("this player isn't paired with this computer any more; pair it again".into()) }
    h.conn.set_read_timeout(Some(Duration::from_secs(10)));
    let v: Verdict = serde_json::from_str(&h.conn.recv().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if !v.ok { return Err(format!("the player refused: {}", v.reason.unwrap_or_default())) }
    h.conn.set_read_timeout(None);
    let name = h.peer.name.clone();
    let (mut reader, writer) = h.conn.split();
    let links = app.state::<Links>();
    let handle = links.add(writer)?;
    links.ids.lock().unwrap().insert(id.clone(), handle);
    let _ = sink(LinkEvent::Open { name });
    let (app2, id2) = (app.clone(), id.clone());
    std::thread::Builder::new().name("link-session".into()).spawn(move || {
        let links = app2.state::<Links>();
        let reason = loop {
            let data = match reader.recv() { Ok(d) => d, Err(e) => break e.to_string() };
            // the player's description, Wi-Fi sync and casting replies stay here (link_sync.rs, link_cast.rs); the rest is the remote, for the page
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&data) {
                let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
                if ty == "device" { links.info.lock().unwrap().insert(id2.clone(), v); continue }
                if ty == "cast.state" || ty == "cast.done" {
                    let mut c = links.casts.lock().unwrap(); let e = c.entry(id2.clone()).or_insert_with(|| serde_json::json!({}));
                    if ty == "cast.state" { e["state"] = v } else { let n = e["n"].as_u64().unwrap_or(0) + 1; e["done"] = v; e["n"] = n.into() }
                    continue
                }
                if ty.starts_with("sync.") || ty.starts_with("cast.") { if let Some(tx) = links.inbox.lock().unwrap().get(&handle) { let _ = tx.send(v); } continue }
            }
            if !sink(LinkEvent::Message { data }) { break "page gone".to_string() }
        };
        links.close(handle);
        links.ids.lock().unwrap().retain(|_, h| *h != handle); links.inbox.lock().unwrap().remove(&handle);
        let _ = sink(LinkEvent::Close { reason });
    }).map_err(|e| e.to_string())?;
    Ok(handle)
}

#[tauri::command]
pub fn link_send(links: State<Links>, handle: u64, msg: String) -> Result<(), String> { links.queue(handle, msg) }
#[tauri::command]
pub fn link_close(links: State<Links>, handle: u64) { links.close(handle) }

#[tauri::command]
pub fn link_peers(app: AppHandle) -> Vec<Peer> { peers(&app).list }
#[tauri::command]
pub fn link_forget(app: AppHandle, id: String) -> Result<(), String> { peers(&app).forget(&id) }

#[derive(Serialize)]
pub struct DeviceRow { id: String, name: String, online: bool, info: serde_json::Value }
impl DeviceRow { pub fn id(&self) -> &str { &self.id } pub fn name(&self) -> &str { &self.name } }
/// Paired devices with whether each has a session now and what it last said about itself (the Devices page)
#[tauri::command]
pub fn link_devices(app: AppHandle) -> Vec<DeviceRow> {
    let links = app.state::<Links>(); let (ids, info) = (links.ids.lock().unwrap(), links.info.lock().unwrap());
    peers(&app).list.into_iter().map(|p| DeviceRow { online: ids.contains_key(&p.id), info: info.get(&p.id).cloned().unwrap_or(serde_json::Value::Null), id: p.id, name: p.name }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_page_message_never_waits_for_a_write_under_way() {
        // both ends of the link on loopback
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let addr = l.local_addr().unwrap();
        let player = std::thread::spawn(move || bootleg_link::accept(l.accept().unwrap().0, &Identity::generate().unwrap(), &Hello::new("p", "Player", "pod")).unwrap());
        let me = connect(addr, &Identity::generate().unwrap(), &Hello::new("c", "Computer", "bootleg")).unwrap();
        let mut player = player.join().unwrap();
        let links = std::sync::Arc::new(Links::default());
        let handle = links.add(me.conn.split().1).unwrap();
        let writer = links.writer(handle).unwrap();
        let busy = writer.lock().unwrap();      // a Wi-Fi sync in the middle of a write
        let (done, sent) = std::sync::mpsc::channel();
        let page = links.clone();
        std::thread::spawn(move || done.send((page.queue(handle, "one".into()), page.queue(handle, "two".into()))).unwrap());
        assert_eq!(sent.recv_timeout(Duration::from_secs(5)).expect("queued without waiting"), (Ok(()), Ok(())));
        drop(busy);
        player.conn.set_read_timeout(Some(Duration::from_secs(5)));
        assert_eq!((player.conn.recv().unwrap(), player.conn.recv().unwrap()), ("one".to_string(), "two".to_string()), "in order");
        links.close(handle);
        assert!(player.conn.recv().is_err(), "closing ends the connection");
        assert_eq!(links.queue(handle, "three".into()), Err("not connected".into()));
    }
}
