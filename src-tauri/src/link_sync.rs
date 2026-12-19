// Wi-Fi sync with paired bootleg-pod devices (link protocol §6a; SAFE-BOOTLEG-015, bootleg-pod SAFE-POD-013). A
// device's storage appears on the Devices page like a card, as volume `link:<device id>|<path on the device>`; the
// device_* commands in devices.rs hand those here. The device plans and applies the sync itself with bootleg-sync;
// this side sends the page's selection, then the files the device's plan asks for (checked by SHA-256 there), and
// relays progress. Everything goes over the device's open link session (the one remote control uses).
use crate::devices::{fill_config, patch_config, ApplyOut, ItemIn, Medium, OutboxOut, PlanOut, PlaylistIn, Prog, Skipped};
use crate::link::Links;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const PREFIX: &str = "link:";
/// a reply that takes longer than this means the device is gone (apply can take long: its progress keeps it alive)
const REPLY_WAIT: Duration = Duration::from_secs(30);
/// the longer wait for replies the device works for: planning a large selection, checking a received file, and applying
/// (it reports every five files, each written and read back on its own storage). A closed session ends any wait at once.
const WORK_WAIT: Duration = Duration::from_secs(180);
/// how long an exchange waits for another one on the same session before giving up
const TURN_WAIT: Duration = Duration::from_secs(10);
/// the link protocol's largest message (bootleg-link MAX_MESSAGE); a larger one makes the device drop the session
const MAX_MESSAGE: usize = 4 << 20;
/// Tracks one Wi-Fi sync plan may hold: the plan is one message (about 250 bytes a track), and the link's limit is 4 MiB,
/// so about 13,000 fit; 10,000 keeps clear of it until the plan is sent in pieces. A card or cable sync has no such limit.
const MAX_PLAN_TRACKS: usize = 10_000;
const FILE_PIECE: usize = 512 * 1024;
/// Wi-Fi plan ids are kept apart from card plan ids (devices.rs counts from 1)
const PLAN_BASE: u64 = 1 << 40;

/// `link:<id>|<path>` → (id, path)
pub fn split(volume: &str) -> Option<(String, String)> { volume.strip_prefix(PREFIX)?.split_once('|').map(|(a, b)| (a.to_string(), b.to_string())) }
fn join(id: &str, path: &str) -> String { format!("{PREFIX}{id}|{path}") }

/// `copy`: (track, size, conversion target): a track with a target is converted here and sent converted (link 1.1)
struct LinkPlan { id: String, path: String, copy: Vec<(String, u64, Option<String>)>, srcs: HashMap<String, PathBuf> }
fn plans() -> &'static Mutex<HashMap<u64, LinkPlan>> { static P: OnceLock<Mutex<HashMap<u64, LinkPlan>>> = OnceLock::new(); P.get_or_init(Default::default) }
static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(PLAN_BASE);
pub fn has_plan(id: u64) -> bool { plans().lock().unwrap().contains_key(&id) }

type Inbox = Mutex<HashMap<u64, mpsc::Sender<Value>>>;
/// Takes the session's replies for one exchange; false while another exchange has them (taking them over would end it).
fn claim(inbox: &Inbox, handle: u64, tx: mpsc::Sender<Value>) -> bool {
    match inbox.lock().unwrap().entry(handle) { std::collections::hash_map::Entry::Vacant(v) => { v.insert(tx); true } _ => false }
}

/// One exchange on a device's session: send `msg` (and any binary pieces via `send_bin` before waiting), then wait for
/// a reply of type `want`; progress messages go to `on_other`. A `sync.error` is an error.
pub(crate) struct Session<'a> { app: &'a AppHandle, handle: u64, rx: mpsc::Receiver<Value> }
impl<'a> Session<'a> {
    pub(crate) fn open(app: &'a AppHandle, id: &str) -> Result<Session<'a>, String> {
        let links = app.state::<Links>();
        let handle = *links.ids.lock().unwrap().get(id).ok_or("the device isn't connected (is it on the network, with Pair with bootleg on?)")?;
        let (tx, rx) = mpsc::channel(); let start = std::time::Instant::now();
        while !claim(&links.inbox, handle, tx.clone()) {
            if start.elapsed() >= TURN_WAIT { return Err("the device is busy (a sync is running on it)".into()) }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(Session { app, handle, rx })
    }
    fn writer(&self) -> Result<std::sync::Arc<Mutex<bootleg_link::Writer>>, String> { self.app.state::<Links>().writer(self.handle).ok_or_else(|| "the device disconnected".into()) }
    pub(crate) fn send(&self, v: &Value) -> Result<(), String> {
        let text = v.to_string();
        if text.len() > MAX_MESSAGE { return Err(format!("too much to send in one message ({} MB; the link takes {} MB): choose fewer tracks for this device", text.len() >> 20, MAX_MESSAGE >> 20)) }
        self.writer()?.lock().unwrap().send(&text).map_err(|e| e.to_string())
    }
    pub(crate) fn send_bin(&self, b: &[u8]) -> Result<(), String> { self.writer()?.lock().unwrap().send_bytes(b).map_err(|e| e.to_string()) }
    pub(crate) fn recv(&self, limit: Duration) -> Result<Value, String> { self.rx.recv_timeout(limit).map_err(|_| "the device stopped answering".to_string()) }
    fn wait_for(&self, want: &str, limit: Duration, mut on_other: impl FnMut(&Value)) -> Result<Value, String> {
        loop {
            let v = self.rx.recv_timeout(limit).map_err(|_| "the device stopped answering".to_string())?;
            match v["type"].as_str().unwrap_or("") { t if t == want => return Ok(v), "sync.error" => return Err(v["error"].as_str().unwrap_or("error on the device").to_string()), _ => on_other(&v) }
        }
    }
    fn ask(&self, msg: Value, want: &str) -> Result<Value, String> { self.ask_for(msg, want, REPLY_WAIT) }
    fn ask_for(&self, msg: Value, want: &str, limit: Duration) -> Result<Value, String> { self.send(&msg)?; self.wait_for(want, limit, |_| {}) }
}
impl Drop for Session<'_> { fn drop(&mut self) { self.app.state::<Links>().inbox.lock().unwrap().remove(&self.handle); } }

/// Whether a connected device speaks link protocol revision 1.1 (its device message says `device_format` 1.1)
fn rev11(app: &AppHandle, id: &str) -> bool {
    app.state::<Links>().info.lock().unwrap().get(id).and_then(|i| i["device_format"].as_str()).map(|v| v != "1.0" && v != "1").unwrap_or(false)
}

fn medium_of(app: &AppHandle, id: &str, dev_name: &str, s: &Value) -> Medium {
    let path = s["volume"].as_str().unwrap_or_default();
    let mut m = Medium { volume: join(id, path), label: format!("{dev_name} · {}", s["label"].as_str().unwrap_or(path)), free: s["free"].as_u64(), total: s["total"].as_u64(), paired: s["paired"].as_bool().unwrap_or(false),
        rev11: rev11(app, id), carrier: Some(json!({ "id": id, "name": dev_name })), role: s["role"].as_str().map(String::from), ..Default::default() };
    if m.paired {
        match bootleg_sync::config::DeviceConfig::parse(s["config"].as_str().unwrap_or_default()) {
            Ok(c) => fill_config(&mut m, &c),
            Err(e) => m.error = Some(e),
        }
        m.files = s["files"].as_u64().unwrap_or(0) as usize; m.bytes = s["bytes"].as_u64().unwrap_or(0);
        m.players = serde_json::from_value(s["players"].clone()).unwrap_or_default(); m.outbox = s["outbox"].as_u64().unwrap_or(0) as usize;
    }
    // storage the device's system won't let bootleg-pod change (Android 10 and older, removable storage): play only
    if s["writable"] == false { m.error = Some("Play only: the device's system doesn't let apps change this storage (Android 10 and older allow that only in the app's own folder on it), so bootleg can't sync to it or set it up. The device still plays what is on it.".into()) }
    m
}
/// What each device last said about its storage: shown while its session is taken by a sync
fn last_state() -> &'static Mutex<HashMap<String, Vec<Value>>> { static S: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new(); S.get_or_init(Default::default) }
/// Whether an exchange (a sync, a question on the device) has the device's session now
fn busy(app: &AppHandle, id: &str) -> bool { let l = app.state::<Links>(); let h = l.ids.lock().unwrap().get(id).copied(); h.is_some_and(|h| l.inbox.lock().unwrap().contains_key(&h)) }
fn state(app: &AppHandle, id: &str) -> Result<Vec<Value>, String> {
    let s = Session::open(app, id)?.ask(json!({ "type": "sync.state" }), "sync.state")?["storage"].as_array().cloned().unwrap_or_default();
    last_state().lock().unwrap().insert(id.into(), s.clone());
    Ok(s)
}

/// Storage on every connected paired device, as Devices-page entries (unpaired storage included: it shows how to pair)
#[tauri::command]
pub async fn link_media(app: AppHandle) -> Vec<Medium> {
    tauri::async_runtime::spawn_blocking(move || {
        let ids: Vec<String> = app.state::<Links>().ids.lock().unwrap().keys().cloned().collect();
        let names: HashMap<String, String> = crate::link::link_devices(app.clone()).into_iter().map(|d| (d.id().to_string(), d.name().to_string())).collect();
        // a device in the middle of a sync isn't asked (the page shouldn't wait for it): it is shown as it last was
        let storage = |id: &str| { let last = if busy(&app, id) { last_state().lock().unwrap().get(id).cloned() } else { None }; last.map(Ok).unwrap_or_else(|| state(&app, id)) };
        ids.iter().filter_map(|id| { let n = names.get(id).cloned().unwrap_or_default(); storage(id).ok().map(|v| v.iter().map(|s| medium_of(&app, id, &n, s)).collect::<Vec<_>>()) }).flatten().collect()
    }).await.unwrap_or_default()
}

pub fn settings(app: &AppHandle, id: &str, path: &str, patch: serde_json::Map<String, Value>) -> Result<Medium, String> {
    static CHANGES: Mutex<()> = Mutex::new(());
    let _one = CHANGES.lock().unwrap_or_else(|e| e.into_inner());      // two changes at once would each start from the same config
    let s = state(app, id)?.into_iter().find(|s| s["volume"] == path).ok_or("that storage is gone from the device")?;
    let mut c = bootleg_sync::config::DeviceConfig::parse(s["config"].as_str().unwrap_or_default())?;
    patch_config(&mut c, patch)?;
    Session::open(app, id)?.ask(json!({ "type": "sync.config", "volume": path, "text": c.to_toml()? }), "sync.config")?;
    let name = crate::link::link_devices(app.clone()).into_iter().find(|d| d.id() == id).map(|d| d.name().to_string()).unwrap_or_default();
    state(app, id)?.iter().find(|s| s["volume"] == path).map(|s| medium_of(app, id, &name, s)).ok_or("that storage is gone from the device".into())
}

/// Set up storage on a paired device for sync (link protocol §6a, 6). The device asks the person holding it first and
/// writes nothing without a yes (bootleg-pod SAFE-POD-013); this waits for that answer.
pub async fn pair(app: AppHandle, id: String, path: String, name: String, mode: String, root: String) -> Result<Medium, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let s = Session::open(&app, &id)?;
        s.send(&json!({ "type": "sync.pair", "volume": path, "name": name, "mode": mode, "root": root }))?;
        // the device's question stays up for a minute (bootleg_link::PAIR_WAIT); allow for that and the setup itself
        let r = s.wait_for("sync.pair", bootleg_link::PAIR_WAIT + Duration::from_secs(20), |_| {})?;
        if r["ok"] != true { return Err(r["error"].as_str().unwrap_or("not set up").to_string()) }
        drop(s);
        let dev_name = crate::link::link_devices(app.clone()).into_iter().find(|d| d.id() == id).map(|d| d.name().to_string()).unwrap_or_default();
        state(&app, &id)?.iter().find(|x| x["volume"] == path).map(|x| medium_of(&app, &id, &dev_name, x)).ok_or("that storage is gone from the device".into())
    }).await.map_err(|e| e.to_string())?
}

/// Change who storage on a device belongs to (link protocol §6a, 7; device format §5c): the device asks the person
/// holding it first and changes nothing without a yes. Waits for that answer.
pub async fn owner(app: AppHandle, id: String, path: String, player: Option<String>, name: String, dropping: Vec<String>) -> Result<Medium, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !rev11(&app, &id) { return Err("this device's bootleg-pod is too old to change who storage belongs to; update it first".into()) }
        let s = Session::open(&app, &id)?;
        s.send(&json!({ "type": "sync.owner", "volume": path, "owner": { "player": player, "name": name }, "drop": dropping }))?;
        let r = s.wait_for("sync.owner", bootleg_link::PAIR_WAIT + Duration::from_secs(20), |_| {})?;
        if r["ok"] != true { return Err(r["error"].as_str().unwrap_or("not changed").to_string()) }
        drop(s);
        let dev_name = crate::link::link_devices(app.clone()).into_iter().find(|d| d.id() == id).map(|d| d.name().to_string()).unwrap_or_default();
        state(&app, &id)?.iter().find(|x| x["volume"] == path).map(|x| medium_of(&app, &id, &dev_name, x)).ok_or("that storage is gone from the device".into())
    }).await.map_err(|e| e.to_string())?
}

pub async fn plan(app: AppHandle, id: String, path: String, items: Vec<ItemIn>, playlists: Vec<PlaylistIn>) -> Result<PlanOut, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (items, mut skipped) = crate::devices::items_from(items);
        if items.len() > MAX_PLAN_TRACKS { return Err(format!("too many tracks for one Wi-Fi sync ({}; the most is {}): choose fewer tracks for this device, or sync with a card or cable", items.len(), MAX_PLAN_TRACKS)) }
        let srcs: HashMap<String, PathBuf> = items.iter().map(|i| (i.track.clone(), i.src.clone())).collect();
        // a 1.1 device plans tracks its storage can't play as converted; this computer converts them when sending
        let convert = rev11(&app, &id);
        let msg = json!({ "type": "sync.plan", "volume": path, "convert": convert,
            "items": items.iter().map(|i| json!({ "track": i.track, "rel": i.rel, "size": i.size, "src_fp": i.src_fp, "codec": i.codec })).collect::<Vec<_>>(),
            "playlists": playlists.iter().map(|p| json!({ "name": p.name, "tracks": p.tracks })).collect::<Vec<_>>() });
        let r = Session::open(&app, &id)?.ask_for(msg, "sync.plan", WORK_WAIT)?;
        let copy: Vec<(String, u64, Option<String>)> = r["copy"].as_array().cloned().unwrap_or_default().iter().map(|c| (c["track"].as_str().unwrap_or_default().to_string(), c["size"].as_u64().unwrap_or(0), c["convert"].as_str().map(String::from))).collect();
        skipped.extend(r["skipped"].as_array().cloned().unwrap_or_default().iter().map(|s| Skipped { track: s[0].as_str().unwrap_or_default().into(), why: s[1].as_str().unwrap_or_default().into() }));
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let out = PlanOut { id: n, copy: copy.len(), delete: r["delete"].as_u64().unwrap_or(0) as usize, playlists: r["playlists"].as_u64().unwrap_or(0) as usize, unchanged: r["unchanged"].as_u64().unwrap_or(0) as usize,
            bytes_in: r["bytes_in"].as_u64().unwrap_or(0), bytes_freed: r["bytes_freed"].as_u64().unwrap_or(0), short_by: r["short_by"].as_u64(), kept_unselected: r["kept_unselected"].as_u64().unwrap_or(0) as usize,
            free: r["free"].as_u64().unwrap_or(0), skipped, renamed: serde_json::from_value(r["renamed"].clone()).unwrap_or_default(), preview: serde_json::from_value(r["preview"].clone()).unwrap_or_default() };
        let mut all = plans().lock().unwrap(); all.retain(|_, p| !(p.id == id && p.path == path));
        all.insert(n, LinkPlan { id, path, copy, srcs });
        Ok(out)
    }).await.map_err(|e| e.to_string())?
}

const CHANGED: &str = "the file changed on this computer since the check";
/// A converted copy waiting to be sent: removed however the sync ends
struct Temp(PathBuf);
impl Drop for Temp { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }

/// Send each file the plan copies (pieces, then its SHA-256), then have the device apply the plan.
pub async fn apply(app: AppHandle, plan_id: u64, on_progress: tauri::ipc::Channel<Prog>) -> Result<ApplyOut, String> {
    let p = plans().lock().unwrap().remove(&plan_id).ok_or("that sync plan is out of date; check again")?;
    crate::devices::CANCEL.store(false, std::sync::atomic::Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        let s = Session::open(&app, &p.id)?;
        let stopped = || crate::devices::CANCEL.load(std::sync::atomic::Ordering::Relaxed);
        let total = p.copy.len() + 1;
        let mut failed: Vec<(String, String)> = vec![];
        for (i, (track, size, convert)) in p.copy.iter().enumerate() {
            if stopped() { break }
            let src = p.srcs.get(track).ok_or_else(|| format!("{track}: no source file"))?;
            let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            // a track the storage can't play: converted here first (as for a card in this computer), then sent as it is
            let converted = match convert {
                None => None,
                Some(t) => {
                    let _ = on_progress.send(Prog { done: i, total, what: format!("convert {name}") });
                    // named by the plan too: syncs to two devices at once must not share a file
                    let tmp = Temp(std::env::temp_dir().join(format!("bootleg-link-{}-{plan_id}-{i}.part", std::process::id())));
                    match bootleg_sync::apply::Transcoder::transcode(&crate::transcode::Lame, src, &tmp.0, t) {
                        Ok(()) => Some(tmp),
                        Err(e) => { failed.push((track.clone(), format!("couldn't convert it: {e}"))); continue }
                    }
                }
            };
            let (from, size) = match &converted { Some(c) => (c.0.clone(), std::fs::metadata(&c.0).map(|m| m.len()).unwrap_or(0)), None => (src.clone(), *size) };
            // a file that changed since the check isn't sent: more bytes than announced would fail the whole sync
            if std::fs::metadata(&from).map(|m| m.len() != size).unwrap_or(false) { failed.push((track.clone(), CHANGED.into())); continue }
            let _ = on_progress.send(Prog { done: i, total, what: format!("send {name}") });
            let mut f = std::fs::File::open(&from).map_err(|e| format!("{}: {e}", from.display()))?;
            s.send(&json!({ "type": "sync.file", "track": track, "size": size }))?;
            let (mut h, mut buf, mut sent) = (Sha256::new(), vec![0u8; FILE_PIECE], 0u64);
            loop { let n = f.read(&mut buf).map_err(|e| e.to_string())?; if n == 0 { break } h.update(&buf[..n]); s.send_bin(&buf[..n])?; sent += n as u64; }
            drop(f); drop(converted);
            if sent != size { failed.push((track.clone(), CHANGED.into())); }
            s.send(&json!({ "type": "sync.file_end", "track": track, "sha256": h.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>() }))?;
            let r = s.wait_for("sync.file", WORK_WAIT, |_| {})?;
            if r["ok"] != true { failed.push((track.clone(), r["error"].as_str().unwrap_or("not accepted").into())); }
        }
        // stopped: the device isn't told to apply, so nothing on its storage changes; the next plan starts over
        if stopped() { return Ok(ApplyOut { copied: 0, deleted: 0, playlists: 0, bytes: 0, failed, cancelled: true, rewritten: 0 }) }
        s.send(&json!({ "type": "sync.apply" }))?;
        let done = s.wait_for("sync.done", WORK_WAIT, |v| { let _ = on_progress.send(Prog { done: p.copy.len(), total, what: format!("{} ({} of {})", v["file"].as_str().unwrap_or(""), v["done"], v["total"]) }); })?;
        let _ = on_progress.send(Prog { done: total, total, what: String::new() });
        failed.extend(serde_json::from_value::<Vec<(String, String)>>(done["failed"].clone()).unwrap_or_default());
        Ok(ApplyOut { copied: done["copied"].as_u64().unwrap_or(0) as usize, deleted: done["deleted"].as_u64().unwrap_or(0) as usize, playlists: done["playlists"].as_u64().unwrap_or(0) as usize,
            bytes: done["bytes"].as_u64().unwrap_or(0), failed, cancelled: false, rewritten: done["rewritten"].as_u64().unwrap_or(0) as usize })
    }).await.map_err(|e| e.to_string())?
}

pub fn outbox(app: &AppHandle, id: &str, path: &str) -> Result<Vec<OutboxOut>, String> {
    let r = Session::open(app, id)?.ask(json!({ "type": "sync.outbox", "volume": path }), "sync.outbox")?;
    Ok(r["files"].as_array().cloned().unwrap_or_default().iter().map(|f| OutboxOut { file: f["name"].as_str().unwrap_or_default().into(), events: serde_json::from_value(f["events"].clone()).unwrap_or_default() }).collect())
}
pub fn outbox_ack(app: &AppHandle, id: &str, path: &str, files: Vec<String>) -> Result<(), String> {
    Session::open(app, id)?.ask(json!({ "type": "sync.outbox_ack", "volume": path, "names": files }), "sync.outbox_ack").map(|_| ())
}
/// The device's own outbox (no volume: link protocol revision 1.1), and removing what was merged
pub fn player_outbox(app: &AppHandle, id: &str) -> Result<Vec<OutboxOut>, String> {
    if !rev11(app, id) || busy(app, id) { return Ok(vec![]) }      // busy: brought back at the next look
    let r = Session::open(app, id)?.ask(json!({ "type": "sync.outbox" }), "sync.outbox")?;
    Ok(r["files"].as_array().cloned().unwrap_or_default().iter().map(|f| OutboxOut { file: f["name"].as_str().unwrap_or_default().into(), events: serde_json::from_value(f["events"].clone()).unwrap_or_default() }).collect())
}
pub fn player_outbox_ack(app: &AppHandle, id: &str, files: Vec<String>) -> Result<(), String> {
    Session::open(app, id)?.ask(json!({ "type": "sync.outbox_ack", "names": files }), "sync.outbox_ack").map(|_| ())
}
/// The chosen server connections, over the link (protocol §6a, 5b): the device writes and seals them as a card sync would
pub async fn sources(app: AppHandle, id: String, path: String, sources: Vec<crate::devices::SourceIn>, secrets: serde_json::Map<String, Value>) -> Result<crate::devices::SourcesOut, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // the same filtering as on a card: no secret field in the list itself
        let list = sources.iter().map(crate::devices::to_source).collect::<Result<Vec<_>, _>>()?;
        let r = Session::open(&app, &id)?.ask(json!({ "type": "sync.sources", "volume": path, "sources": list, "secrets": secrets }), "sync.sources")?;
        Ok(crate::devices::SourcesOut { sources: r["sources"].as_u64().unwrap_or(0) as usize, sealed: r["sealed"].as_u64().unwrap_or(0) as usize, players: serde_json::from_value(r["players"].clone()).unwrap_or_default() })
    }).await.map_err(|e| e.to_string())?
}
/// The headphone profiles chosen for this player (link protocol 1.2): they belong to the player, not to one storage. A player
/// from before that answers with an unknown-message error, which says so.
pub fn eq(app: &AppHandle, id: &str, doc: Value) -> Result<usize, String> {
    let r = Session::open(app, id)?.ask(json!({ "type": "sync.eq", "doc": doc }), "sync.eq").map_err(|e| if e.contains("unknown message") { "this player is too old for headphone profiles: update bootleg-pod on it".to_string() } else { e })?;
    Ok(r["models"].as_u64().unwrap_or(0) as usize)
}
pub fn notes(app: &AppHandle, id: &str, path: &str, doc: Value) -> Result<(), String> {
    Session::open(app, id)?.ask(json!({ "type": "sync.notes", "volume": path, "doc": doc }), "sync.notes").map(|_| ())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_second_exchange_does_not_take_over_a_running_one() {
        let inbox = super::Inbox::default();
        let (a, a_rx) = std::sync::mpsc::channel(); let (b, _b_rx) = std::sync::mpsc::channel();
        assert!(super::claim(&inbox, 1, a));
        assert!(!super::claim(&inbox, 1, b.clone()), "a sync is running on this session");
        inbox.lock().unwrap().get(&1).unwrap().send(serde_json::json!({ "type": "sync.file" })).unwrap();
        assert_eq!(a_rx.try_recv().unwrap()["type"], "sync.file", "its replies still arrive");
        inbox.lock().unwrap().remove(&1);
        assert!(super::claim(&inbox, 1, b));
    }
    #[test]
    fn link_volumes() {
        assert_eq!(super::split("link:pod-1|/storage/emulated/0"), Some(("pod-1".into(), "/storage/emulated/0".into())));
        assert_eq!(super::split("/Volumes/CARD"), None);
        assert_eq!(super::join("pod-1", "/x"), "link:pod-1|/x");
    }
}
