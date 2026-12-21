// bootleg — desktop shell. The app is the static frontend in ../dist; this shell adds:
//   * dialogs + fs (plugins) to pick and scan folders,
//   * `allow_path`: nothing is readable until the user picks it — the picked folder/file is added to the
//     asset-protocol scope (audio streaming, range reads for tags) and the fs scope at runtime,
//   * files opened from the OS (Finder "Open With", double-click when bootleg is the default player, `bootleg song.flac`):
//     collected in an inbox the page drains (`take_opened`) whenever it is told something arrived (event `bootleg://opened`),
//   * a headless self-test hook (BOOTLEG_SELFTEST=<music dir>, BOOTLEG_SELFTEST_OUT=<result json>).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{env, fs, path::{Path, PathBuf}, sync::Mutex};
mod devices;
mod transcode;
mod offline;
mod secrets;
mod dlna;
mod scan;
mod tags;
mod lan;
mod proxy;
mod mdns;
mod link;
mod link_usb;
mod link_sync;
mod link_cast;
mod link_target;
mod audio_out;
mod perf;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_fs::FsExt;

/// This computer's IPv4 networks now, as address and prefix length: which server connections can be reached here
/// (src/lib/reach.js decides; a connection that only works at home is not checked away from it).
#[tauri::command]
fn net_here() -> Vec<serde_json::Value> {
    if_addrs::get_if_addrs().unwrap_or_default().into_iter().filter_map(|i| match i.addr {
        if_addrs::IfAddr::V4(a) => Some(serde_json::json!({ "addr": a.ip.to_string(), "prefix": u32::from(a.netmask).count_ones() })),
        _ => None,
    }).collect()
}

#[tauri::command]
fn allow_path(app: AppHandle, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() { return Err(format!("no such path: {path}")); }
    let (asset, files) = (app.asset_protocol_scope(), app.fs_scope());
    if p.is_dir() {
        asset.allow_directory(&p, true).map_err(|e| e.to_string())?;
        files.allow_directory(&p, true).map_err(|e| e.to_string())?;
    } else {
        asset.allow_file(&p).map_err(|e| e.to_string())?;
        files.allow_file(&p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Walks an allowed folder in Rust and returns its audio/.nfo/manifest files with size + mtime (ms). Progress goes to `on_progress`.
#[tauri::command]
async fn scan_dir(app: AppHandle, path: String, on_progress: tauri::ipc::Channel<scan::Progress>) -> Result<Vec<scan::Entry>, String> {
    let root = PathBuf::from(&path);
    if !app.asset_protocol_scope().is_allowed(&root) { return Err("that folder has not been opened in bootleg".into()); }
    tauri::async_runtime::spawn_blocking(move || scan::scan(&root, |p| { let _ = on_progress.send(p); })).await.map_err(|e| e.to_string())
}

/// Flushes a finished temporary file to disk before it is renamed into place, so a crash, a power cut or a pulled card
/// leaves the old file or the whole new one, not an empty one under the real name. Some network file systems can't
/// flush at all; that is not a failed write.
pub(crate) fn flush_to_disk(p: &Path) -> std::io::Result<()> {
    use std::io::ErrorKind::{PermissionDenied, Unsupported};
    // a copy keeps a read-only source's permissions (a locked card): Unix flushes through a read handle, Windows needs a
    // writable one and has to let such a file be
    let f = match fs::OpenOptions::new().read(cfg!(unix)).write(!cfg!(unix)).open(p) {
        Err(e) if cfg!(windows) && e.kind() == PermissionDenied => return Ok(()),
        f => f?,
    };
    match f.sync_all() {
        // EINVAL, ENOTTY and ENOTSUP: what macOS answers on shares without F_FULLFSYNC
        Err(e) if e.kind() == Unsupported || (cfg!(unix) && matches!(e.raw_os_error(), Some(22 | 25 | 45))) => Ok(()),
        r => r,
    }
}

/// Reads tags for many files at once (native, threaded). Only files inside the allowed library folders are read.
#[tauri::command]
async fn read_tags_batch(app: AppHandle, paths: Vec<String>, known_covers: Vec<String>) -> Result<tags::Batch, String> {
    let scope = app.asset_protocol_scope();
    // a file outside the opened folders (a link in the library that points elsewhere) is never read, and costs only its
    // own entry: the rest of the batch is still read here. The check resolves each path, so it runs off the runtime too.
    tauri::async_runtime::spawn_blocking(move || tags::read_batch_if(paths, known_covers, &|p| scope.is_allowed(p))).await.map_err(|e| e.to_string())
}

/// Writes tag edits into an opened file (a library folder, or the folder a server's music is shared from).
#[tauri::command]
async fn write_tags(app: AppHandle, path: String, fields: serde_json::Map<String, serde_json::Value>) -> Result<tags::Written, String> {
    let p = PathBuf::from(&path);
    if !app.asset_protocol_scope().is_allowed(&p) || !p.is_file() { return Err(format!("not an opened file: {path}")); }
    tauri::async_runtime::spawn_blocking(move || tags::write(&p, &fields)).await.map_err(|e| e.to_string())?
}

// ---- cast / network outputs ----------------------------------------------------------------------------------------
/// Makes an already-allowed local file fetchable from other devices on the network; returns its LAN URL.
#[tauri::command]
fn lan_share(app: AppHandle, path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !app.asset_protocol_scope().is_allowed(&p) { return Err("that file has not been opened in bootleg".into()); }
    lan::share(&p)
}
/// Shares small in-memory data (cover art) — base64 from the page — and returns its LAN URL.
#[tauri::command]
fn lan_share_bytes(data_b64: String, mime: String) -> Result<String, String> {
    use base64::Engine;
    if data_b64.len() > 12_000_000 { return Err("too large".into()); }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64).map_err(|e| e.to_string())?;
    lan::share_bytes(bytes, &mime)
}
#[tauri::command]
fn lan_mime(path: String) -> String { lan::mime_of(&path).to_string() }
#[tauri::command]
async fn dlna_discover(timeout_ms: u64) -> Result<Vec<dlna::Device>, String> {
    tauri::async_runtime::spawn_blocking(move || dlna::ssdp(std::time::Duration::from_millis(timeout_ms.clamp(500, 8000))).into_iter().filter_map(|l| dlna::describe(&l).ok()).collect()).await.map_err(|e| e.to_string())
}
#[tauri::command]
async fn dlna_add(location: String) -> Result<dlna::Device, String> { tauri::async_runtime::spawn_blocking(move || dlna::describe(&location)).await.map_err(|e| e.to_string())? }
#[tauri::command]
async fn dlna_play(av: String, url: String, title: String, artist: String, album: String, mime: String, art: Option<String>) -> Result<(), String> { tauri::async_runtime::spawn_blocking(move || dlna::play(&av, &url, &title, &artist, &album, &mime, art.as_deref().unwrap_or(""))).await.map_err(|e| e.to_string())? }
#[tauri::command]
async fn dlna_transport(av: String, action: String) -> Result<(), String> { tauri::async_runtime::spawn_blocking(move || dlna::transport(&av, &action)).await.map_err(|e| e.to_string())? }
#[tauri::command]
async fn dlna_seek(av: String, secs: f64) -> Result<(), String> { tauri::async_runtime::spawn_blocking(move || dlna::seek(&av, secs)).await.map_err(|e| e.to_string())? }
#[tauri::command]
async fn dlna_volume(rc: String, volume: u8) -> Result<(), String> { tauri::async_runtime::spawn_blocking(move || dlna::volume(&rc, volume)).await.map_err(|e| e.to_string())? }
#[tauri::command]
async fn dlna_status(av: String) -> Result<dlna::Status, String> { tauri::async_runtime::spawn_blocking(move || dlna::status(&av)).await.map_err(|e| e.to_string())? }

// ---- visualizer screens: a borderless fullscreen window on a chosen display (an HDMI/AirPlay-mirrored screen, a projector…)
#[derive(serde::Serialize)]
struct Mon { index: usize, name: String, w: u32, h: u32, primary: bool }
#[tauri::command]
fn screens_list(app: AppHandle) -> Result<Vec<Mon>, String> {
    let prim = app.primary_monitor().map_err(|e| e.to_string())?.map(|m| (m.position().x, m.position().y));
    Ok(app.available_monitors().map_err(|e| e.to_string())?.iter().enumerate().map(|(i, m)| Mon { index: i, name: m.name().cloned().unwrap_or_else(|| format!("Display {}", i + 1)), w: m.size().width, h: m.size().height, primary: prim == Some((m.position().x, m.position().y)) }).collect())
}
#[tauri::command]
async fn screen_open(app: AppHandle, index: usize) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("screen") { let _ = w.close(); }
    let mons = app.available_monitors().map_err(|e| e.to_string())?;
    let mut b = WebviewWindowBuilder::new(&app, "screen", WebviewUrl::App("screen.html".into())).title("bootleg visualizer").inner_size(960.0, 540.0);
    if let Some(m) = mons.get(index) { let f = m.scale_factor(); b = b.position(m.position().x as f64 / f + 40.0, m.position().y as f64 / f + 40.0); }      // no display list (headless/odd session): open where the OS puts it
    let w = b.build().map_err(|e| e.to_string())?;
    w.set_fullscreen(true).map_err(|e| e.to_string())
}
#[tauri::command]
fn screen_close(app: AppHandle) { if let Some(w) = app.get_webview_window("screen") { let _ = w.close(); } }

// ---- the mini player window (mini.html) ------------------------------------------------------------------------------
// A small remote for the player: opened on demand, or when the main window is minimized (the page decides, from the
// "bootleg://minimized" event, so it follows the user's setting).
#[tauri::command]
async fn mini_open(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("mini") { let _ = w.unminimize(); let _ = w.show(); return Ok(()); }
    WebviewWindowBuilder::new(&app, "mini", WebviewUrl::App("mini.html".into())).title("bootleg mini").inner_size(480.0, 288.0).min_inner_size(300.0, 180.0).build().map(|_| ()).map_err(|e| e.to_string())
}
#[tauri::command]
fn mini_close(app: AppHandle) { if let Some(w) = app.get_webview_window("mini") { let _ = w.close(); } }
#[tauri::command]
fn mini_on_top(app: AppHandle, on: bool) { if let Some(w) = app.get_webview_window("mini") { let _ = w.set_always_on_top(on); } }
#[tauri::command]
fn main_show(app: AppHandle) { if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); } }
static MAIN_MIN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
fn main_window_event(w: &tauri::Window, e: &tauri::WindowEvent) {
    if w.label() != "main" || !matches!(e, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) | tauri::WindowEvent::Moved(_)) { return; }
    let min = w.is_minimized().unwrap_or(false);
    if MAIN_MIN.swap(min, std::sync::atomic::Ordering::SeqCst) != min { let _ = w.emit("bootleg://minimized", min); }
}
#[tauri::command]
fn selftest_minimize(app: AppHandle, on: bool) { if let Some(w) = app.get_webview_window("main") { if on { let _ = w.minimize(); } else { let _ = w.unminimize(); let _ = w.set_focus(); } } }

// ---- links out (posting a note opens the network's compose page in the user's browser) -------------------------------
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.contains(char::is_whitespace) { return Err("only https links can be opened".into()); }
    #[cfg(target_os = "macos")] let r = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(target_os = "windows")] let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(all(unix, not(target_os = "macos")))] let r = std::process::Command::new("xdg-open").arg(&url).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

// ---- files opened from the OS ----------------------------------------------------------------------------------------
// They can arrive before the page has loaded (a cold start from Finder), so they wait here until the page takes them.
#[derive(Default)]
struct Opened(Mutex<Vec<String>>);
const AUDIO_EXT: [&str; 13] = ["mp3", "flac", "m4a", "aac", "ogg", "opus", "wav", "aif", "aiff", "caf", "bstem", "bsong", "dawproject"];      // and songs in one file (bootleg stem format)
fn audio_files<I: IntoIterator<Item = PathBuf>>(paths: I) -> Vec<String> {
    paths.into_iter().filter(|p| p.is_file() && p.extension().and_then(|e| e.to_str()).is_some_and(|e| AUDIO_EXT.contains(&e.to_ascii_lowercase().as_str())))
        .filter_map(|p| p.canonicalize().ok()).map(|p| p.to_string_lossy().into_owned()).collect()
}
/// Command-line arguments (Windows/Linux open files this way) relative to the directory they were given in.
fn arg_paths(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<PathBuf> { args.into_iter().filter(|a| !a.starts_with('-')).map(|a| cwd.join(a)).collect() }
fn receive_opened(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() { return; }
    app.state::<Opened>().0.lock().unwrap().extend(paths);
    let _ = app.emit("bootleg://opened", ());
    if let Some(w) = app.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); }
}
#[tauri::command]
fn take_opened(app: AppHandle) -> Vec<String> { std::mem::take(&mut *app.state::<Opened>().0.lock().unwrap()) }

/// Some(dir) when launched for the self-test.
#[tauri::command]
fn selftest_config() -> Option<String> { env::var("BOOTLEG_SELFTEST").ok() }

/// Some(url) when the self-test should also exercise a Subsonic server (BOOTLEG_SELFTEST_SUBSONIC).
#[tauri::command]
fn selftest_subsonic() -> Option<String> { env::var("BOOTLEG_SELFTEST_SUBSONIC").ok() }

/// Some(url) when the self-test should also exercise a (mock) Plex server through the media proxy (BOOTLEG_SELFTEST_PLEX).
#[tauri::command]
fn selftest_plex() -> Option<String> { env::var("BOOTLEG_SELFTEST_PLEX").ok() }

/// Some(address) when the self-test should also read a (mock) iTunes share, or a simulated Rio Karma (BOOTLEG_SELFTEST_DAAP, _KARMA).
#[tauri::command]
fn selftest_share(kind: String) -> Option<String> { match kind.as_str() { "daap" => env::var("BOOTLEG_SELFTEST_DAAP").ok(), "karma" => env::var("BOOTLEG_SELFTEST_KARMA").ok(), _ => None } }

/// Some(description URL) when the self-test should also drive a (mock) DLNA renderer.
#[tauri::command]
fn selftest_dlna() -> Option<String> { env::var("BOOTLEG_SELFTEST_DLNA").ok() }

#[tauri::command]
fn selftest_done(app: AppHandle, result: String) {
    if let Ok(out) = env::var("BOOTLEG_SELFTEST_OUT") { let _ = fs::write(out, result); }
    app.exit(0);
}

/// Plugin spec 2.0 (docs/PLUGIN-SPEC.md): which spec this app implements and which native plugins this build contains.
#[tauri::command]
fn plugin_runtime() -> serde_json::Value {
    #[allow(unused_mut)] let mut native: Vec<&str> = vec![];
    #[cfg(feature = "plugin-cd")] native.push("cd");
    #[cfg(feature = "plugin-checker")] native.push("checker");
    #[cfg(feature = "plugin-ipod")] native.push("ipod");
    #[cfg(feature = "plugin-acoustid")] native.push("acoustid");
    #[cfg(feature = "plugin-capture")] native.push("capture");
    #[cfg(feature = "plugin-karma")] native.push("karma");
    serde_json::json!({ "spec": bootleg_plugin_api::SPEC, "os": env::consts::OS, "arch": env::consts::ARCH, "native": native })
}
/// Cancel a native plugin's job (§5.3).
#[tauri::command]
fn plugin_job_cancel(id: u64) -> bool { bootleg_plugin_api::jobs().cancel(id) }

fn main() {
    let selftest = env::var("BOOTLEG_SELFTEST").is_ok();
    let mut builder = tauri::Builder::default().manage(Opened::default()).manage(link::Links::default()).manage(std::sync::Arc::new(link_target::Target::default()));
    // A second launch (opening a file while bootleg runs, on Windows/Linux) hands its files to the running app and quits.
    // Not for the self-test, which must run beside a bootleg the user may have open.
    if !selftest {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| { receive_opened(app, audio_files(arg_paths(argv.into_iter().skip(1), Path::new(&cwd)))); }));
    }
    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init());
    #[cfg(feature = "plugin-cd")] { builder = builder.plugin(bootleg_plugin_cd::init()); }
    #[cfg(feature = "plugin-checker")] { builder = builder.plugin(bootleg_plugin_checker::init()); }
    #[cfg(feature = "plugin-ipod")] { builder = builder.plugin(bootleg_plugin_ipod::init()); }
    #[cfg(feature = "plugin-acoustid")] { builder = builder.plugin(bootleg_plugin_acoustid::init()); }
    #[cfg(feature = "plugin-capture")] { builder = builder.plugin(bootleg_plugin_capture::init()); }
    #[cfg(feature = "plugin-karma")] { builder = builder.plugin(bootleg_plugin_karma::init()); }
    builder
        .invoke_handler(tauri::generate_handler![allow_path, scan_dir, read_tags_batch, write_tags, screens_list, screen_open, screen_close, open_external, mini_open, mini_close, mini_on_top, main_show, selftest_minimize, lan_share, lan_share_bytes, lan_mime, dlna_discover, dlna_add, dlna_play, dlna_transport, dlna_seek, dlna_volume, dlna_status, take_opened, net_here, selftest_config, selftest_subsonic, selftest_plex, selftest_dlna, selftest_share, selftest_done, plugin_runtime, plugin_job_cancel, devices::devices_list, devices::device_pair, devices::device_unpair, devices::device_settings, devices::device_plan, devices::device_apply, devices::device_cancel, devices::device_outbox, devices::device_outbox_ack, devices::device_write_notes, devices::device_write_eq, audio_out::audio_output, devices::device_owner, devices::device_player_outbox, devices::device_player_outbox_ack, offline::offline_open, offline::offline_info, offline::offline_fetch, offline::offline_cancel, offline::offline_remove, offline::offline_touch, offline::offline_clear_temp, secrets::secret_status, secrets::secret_unlock, secrets::secret_get, secrets::secret_set, secrets::secret_delete, proxy::media_proxy, proxy::media_url, mdns::mdns_browse, perf::perf_write, perf::perf_copy, link::link_browse, link::link_pair, link::link_open, link::link_send, link::link_close, link::link_peers, link::link_forget, link::link_devices, link_cast::cast_send, link_cast::cast_cmd, link_cast::cast_state, link_target::cast_target_start, link_target::cast_target_stop, link_target::cast_target_answer, link_target::cast_target_window, link_target::cast_target_window_left, link_target::cast_target_state, link_target::cast_target_done, link_target::cast_target_senders, link_target::cast_target_forget, link_sync::link_media, devices::device_sources])
        .on_window_event(main_window_event)
        .setup(move |app| {
            // Native plugins' permissions, for the player window only, and only for those compiled into this build (§5.4)
            #[cfg(feature = "plugin-cd")] app.add_capability(r#"{ "identifier": "plugin-cd", "windows": ["main"], "permissions": ["bootleg-cd:default"] }"#)?;
            #[cfg(feature = "plugin-checker")] app.add_capability(r#"{ "identifier": "plugin-checker", "windows": ["main"], "permissions": ["bootleg-checker:default"] }"#)?;
            #[cfg(feature = "plugin-ipod")] app.add_capability(r#"{ "identifier": "plugin-ipod", "windows": ["main"], "permissions": ["bootleg-ipod:default"] }"#)?;
            #[cfg(feature = "plugin-acoustid")] app.add_capability(r#"{ "identifier": "plugin-acoustid", "windows": ["main"], "permissions": ["bootleg-acoustid:default"] }"#)?;
            #[cfg(feature = "plugin-capture")] app.add_capability(r#"{ "identifier": "plugin-capture", "windows": ["main"], "permissions": ["bootleg-capture:default"] }"#)?;
            #[cfg(feature = "plugin-karma")] app.add_capability(r#"{ "identifier": "plugin-karma", "windows": ["main"], "permissions": ["bootleg-karma:default"] }"#)?;
            // Self-test runs with a flag injected into the page so it never touches the user's real settings, library or notes.
            let mut b = WebviewWindowBuilder::new(app, "main", WebviewUrl::default()).title("bootleg").inner_size(1360.0, 860.0).min_inner_size(900.0, 600.0);
            if env::var("BOOTLEG_SELFTEST").is_ok() { b = b.initialization_script("window.__BOOTLEG_SELFTEST = true;"); }
            let w = b.build()?;
            // The self-test plays audio with no user gesture; WebKit allows that only for an active app, so make sure it is frontmost
            if env::var("BOOTLEG_SELFTEST").is_ok() { let _ = w.show(); let _ = w.set_always_on_top(true); let _ = w.set_focus(); #[cfg(target_os = "macos")] { let _ = app.handle().show(); } }
            let _ = w.set_focus();
            if !selftest { if let Ok(cwd) = env::current_dir() { receive_opened(app.handle(), audio_files(arg_paths(env::args().skip(1), &cwd))); } }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building bootleg")
        .run(|_app, _event| {
            // macOS hands files over as an Apple Event, at launch and while running
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event { receive_opened(_app, audio_files(urls.into_iter().filter_map(|u| u.to_file_path().ok()))); }
        });
}
