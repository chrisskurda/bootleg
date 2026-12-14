// The Tauri plugin `bootleg-karma`. Each Karma (by address) has one connection, shared by the scan and its streams and
// closed after IDLE without use. Commands run on worker threads: the Karma is slow (100 Mbit, half duplex) and a read
// must never hold up the window.
use crate::{karma::{mime, Karma, KarmaFile}, ssdp};
use base64::Engine;
use bootleg_plugin_api::{media, MediaSource};
use std::{collections::HashMap, sync::{Arc, Mutex, OnceLock}, thread, time::Duration};
use tauri::{plugin::{Builder, TauriPlugin}, Runtime};

const IDLE: Duration = Duration::from_secs(15);

fn karmas() -> &'static Mutex<HashMap<String, Arc<Karma>>> { static K: OnceLock<Mutex<HashMap<String, Arc<Karma>>>> = OnceLock::new(); K.get_or_init(Default::default) }
/// The Karma at `host` (a new connection object when the password changed).
fn karma(host: &str, password: &str) -> Arc<Karma> {
    let key = format!("{}\u{0}{}", host.trim(), password);
    karmas().lock().unwrap().entry(key).or_insert_with(|| Arc::new(Karma::new(host, password))).clone()
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> std::io::Result<T> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

struct Stream(KarmaFile);
impl MediaSource for Stream {
    fn len(&self) -> u64 { self.0.len }
    fn mime(&self) -> String { self.0.mime.clone() }
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> std::io::Result<usize> { self.0.read_at(offset, buf) }
}

#[tauri::command]
async fn discover(secs: Option<u64>) -> Result<Vec<ssdp::Found>, String> { blocking(move || ssdp::discover(Duration::from_secs(secs.unwrap_or(3).clamp(1, 10)))).await }

#[tauri::command]
async fn device(host: String, password: Option<String>) -> Result<serde_json::Value, String> {
    let k = karma(&host, &password.unwrap_or_default());
    let (d, s) = blocking(move || k.device()).await?;
    Ok(serde_json::json!({ "name": d.name, "version": d.version, "storages": d.storages, "files": s.as_ref().map(|s| s.files), "size": s.as_ref().map(|s| s.size), "free": s.as_ref().map(|s| s.free) }))
}

/// The settings and every file's details, as base64 (playlists are binary, so the text isn't always UTF-8).
#[tauri::command]
async fn details(host: String, password: Option<String>) -> Result<serde_json::Value, String> {
    let k = karma(&host, &password.unwrap_or_default());
    let (settings, all) = blocking(move || k.details()).await?;
    let b = base64::engine::general_purpose::STANDARD;
    Ok(serde_json::json!({ "settings": b.encode(settings), "details": b.encode(all) }))
}

/// Registers file `fid` (`size` bytes, `codec` as the Karma names it) as a media stream; `api.media.url(id)` plays it.
#[tauri::command]
fn open_stream(host: String, password: Option<String>, fid: u32, size: u64, codec: String) -> Result<String, String> {
    if size == 0 { return Err("the Karma gives no length for this file".into()); }
    let k = karma(&host, &password.unwrap_or_default());
    Ok(media().register(Box::new(Stream(KarmaFile::new(k, fid, size, mime(&codec))))))
}

/// Lets go of the Karma now (lock released, hung up), e.g. when the plugin is turned off.
#[tauri::command]
async fn close(host: Option<String>) -> Result<(), String> {
    let all: Vec<Arc<Karma>> = karmas().lock().unwrap().values().filter(|k| host.as_deref().map_or(true, |h| k.addr == h.trim())).cloned().collect();
    blocking(move || { for k in all { k.close(); } Ok(()) }).await
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    // closes idle connections, so the Karma is free again for its own screen and Rio Music Manager
    thread::spawn(|| loop { thread::sleep(Duration::from_secs(3)); let all: Vec<Arc<Karma>> = karmas().lock().unwrap().values().cloned().collect(); for k in all { k.close_if_idle(IDLE); } });
    Builder::new("bootleg-karma").invoke_handler(tauri::generate_handler![discover, device, details, open_stream, close]).build()
}
