// Casting to a bootleg-pod player (link protocol §6b; bootleg-pod SAFE-POD-017, here SAFE-BOOTLEG-019): the "pod" output
// plugin (src/lib/outputs/pod.js) hands a file on this computer to a paired player over the encrypted link and controls it.
// The player never fetches an address from here: the bytes go through the link, checked there by SHA-256.
// Uses the player's open session if the remote page has one, else opens one of its own (link.rs `open_session`).
use crate::link::{open_session, Links};
use crate::link_sync::Session;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

const CHUNK: usize = 512 * 1024;
const MAX_TRACK: u64 = 1 << 30;
const AUDIO: [&str; 7] = ["flac", "mp3", "ogg", "oga", "m4a", "aac", "wav"];
const ANSWER: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
pub struct Meta { title: Option<String>, artist: Option<String>, album: Option<String>, secs: Option<f64> }

/// Makes sure a session with the player exists (opening one if not) and says whether it has Cast target on.
fn ensure(app: &AppHandle, id: &str) -> Result<(), String> {
    let have = app.state::<Links>().ids.lock().unwrap().contains_key(id);
    if !have { open_session(app, id, |_| true)?; }
    // the player's description arrives right after the session opens
    let start = Instant::now();
    loop {
        let on = app.state::<Links>().info.lock().unwrap().get(id).map(|i| i["caps"].as_array().is_some_and(|c| c.iter().any(|x| x == "cast")));
        match on { Some(true) => return Ok(()), Some(false) => return Err("that player has Cast target switched off (Settings → Cast target on it)".into()), None => {} }
        if start.elapsed() > Duration::from_secs(5) { return Err("the player didn't describe itself".into()) }
        std::thread::sleep(Duration::from_millis(50));
    }
}
fn next(s: &Session, ty: &str) -> Result<Value, String> {
    let t = Instant::now();
    loop {
        let v = s.recv(ANSWER.checked_sub(t.elapsed()).ok_or("no answer from the player")?)?;
        let got = v["type"].as_str().unwrap_or("");
        if got == ty || got == "cast.error" { return Ok(v) }
    }
}

/// Send a file and start (or queue) it. Returns when the player has it whole and checked. `mode`: play | next | add.
#[tauri::command]
pub async fn cast_send(app: AppHandle, id: String, path: String, meta: Meta, mode: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext = std::path::Path::new(&path).extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()).unwrap_or_default();
        if !AUDIO.contains(&ext.as_str()) { return Err(format!("a player plays {} files; this one is .{ext}", AUDIO.join(", "))) }
        if !["play", "next", "add"].contains(&mode.as_str()) { return Err("unknown mode".into()) }
        let size = std::fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?.len();
        if size == 0 || size > MAX_TRACK { return Err("a track must be between 1 byte and 1 GB".into()) }
        ensure(&app, &id)?;
        let mut buf = vec![0u8; CHUNK];
        let mut sha = Sha256::new(); let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
        loop { let n = f.read(&mut buf).map_err(|e| e.to_string())?; if n == 0 { break } sha.update(&buf[..n]) }
        let sha: String = sha.finalize().iter().map(|b| format!("{b:02x}")).collect();
        // the hash and size name the track: the same file sent twice is sent once
        let tid = format!("{}-{}", &sha[..16], size);
        let s = Session::open(&app, &id)?;
        s.send(&json!({ "type": "cast.offer", "id": tid, "title": meta.title, "artist": meta.artist, "album": meta.album, "ext": ext, "size": size, "secs": meta.secs.unwrap_or(0.0), "mode": mode, "stream": true }))?;
        let a = next(&s, "cast.offer")?;
        if a["ok"] != true { return Err(match a["error"].as_str() { Some("off") => "that player has Cast target switched off".into(), Some(e) => format!("the player said: {e}"), None => "the player refused".into() }) }
        if a["have"] == true { return Ok(()) }
        let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
        // a guest's track goes only as fast as the player reads it (it says how much it allows: `cast.credit`, spec rev 1.5)
        let mut credit = if a["stream"] == true { a["credit"].as_u64().unwrap_or(0) } else { u64::MAX };
        let mut sent = 0u64;
        loop {
            while sent >= credit && sent < size {
                match s.recv(Duration::from_secs(1)) {
                    Ok(v) => if v["type"] == "cast.credit" { credit = credit.max(v["upto"].as_u64().unwrap_or(0)) },
                    Err(_) => { if !app.state::<Links>().ids.lock().unwrap().contains_key(&id) { return Err("lost the connection".into()) } }
                }
            }
            let want = (credit - sent).min(buf.len() as u64) as usize;
            let n = f.read(&mut buf[..want]).map_err(|e| e.to_string())?; if n == 0 { break }
            s.send_bin(&buf[..n]).map_err(|e| format!("lost the connection: {e}"))?;
            sent += n as u64;
        }
        s.send(&json!({ "type": "cast.end", "id": tid, "sha256": sha }))?;
        let a = next(&s, "cast.end")?;
        if a["ok"] == true { Ok(()) } else { Err(format!("the player didn't keep it: {}", a["error"].as_str().unwrap_or("unknown"))) }
    }).await.map_err(|e| e.to_string())?
}

/// play pause toggle next prev stop clear · seek (seconds) · volume (0 to 100)
#[tauri::command]
pub async fn cast_cmd(app: AppHandle, id: String, cmd: String, value: Option<f64>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        ensure(&app, &id)?;
        let mut v = json!({ "type": "cast.cmd", "cmd": cmd });
        if let Some(x) = value { v["value"] = json!(x) }
        // straight to the connection: a guest's track in flight holds the session's replies, and the controls must still work
        let l = app.state::<Links>();
        let handle = *l.ids.lock().unwrap().get(&id).ok_or("the player isn't connected")?;
        let w = l.writer(handle).ok_or("the player disconnected")?;
        let r = w.lock().unwrap().send(&v.to_string()).map_err(|e| e.to_string()); r
    }).await.map_err(|e| e.to_string())?
}

/// What the player last reported: `{ state: {playing, pos, dur, volume, ended, queue}, done, n }` or null
#[tauri::command]
pub fn cast_state(links: State<Links>, id: String) -> Value { links.casts.lock().unwrap().get(&id).cloned().unwrap_or(Value::Null) }
