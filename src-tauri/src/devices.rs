// Portable players and SD cards (device format 1, vendor/bootleg-sync). The page chooses what goes on a card;
// everything that touches the card happens here, through bootleg-sync, which never replaces or deletes a file
// bootleg did not write.
use bootleg_sync::apply::{apply, Progress};
use bootleg_sync::config::{clean_root, Mode, Size};
use bootleg_sync::plan::{plan, Item, Op, Plan, PlanOptions, PlaylistSpec, Skip};
use bootleg_sync::{disk, find_media, outbox, players, Device};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

#[derive(Serialize, Default)]
pub struct Medium {
    pub volume: String,
    /// what the volume is: "" a drive or card; "image" a mounted disk image (shown only when asked: Devices → Advanced)
    pub volume_kind: String,
    /// the volume's own id where the system has one (macOS VolumeUUID), so the page can hide it by more than its name
    pub uuid: String,
    pub label: String,
    pub paired: bool,
    pub error: Option<String>,
    pub id: String,
    pub name: String,
    pub kind: String,
    pub mode: String,
    pub root: String,
    pub playlists: Vec<String>,
    pub stems: bool,
    /// the page's own selection settings (kept in device.toml under [select], so they travel with the card)
    pub select: Value,
    pub keep_free: String,
    pub max_use: Option<u8>,
    pub codecs: Vec<String>,
    /// file and folder names in plain ASCII (simple players)
    pub ascii: bool,
    /// what tracks the player can't play are converted to ("" = skip them)
    pub transcode_to: String,
    pub last_sync: Option<u64>,
    pub free: Option<u64>,
    pub total: Option<u64>,
    pub fat32: bool,
    pub files: usize,
    pub bytes: u64,
    pub players: Vec<players::PlayerRecord>,
    /// the server connections chosen for this device (connection ids; device.toml `servers`), sent at each sync
    pub servers: Vec<String>,
    /// the connections on the device now (.bootleg/sources.toml, device format §5a); for Wi-Fi storage not known here
    pub sources: Vec<String>,
    pub outbox: usize,
    pub recovered: Option<String>,
    /// who it belongs to (device format §5c, `[owner]`: `{player, name}`); None when not recorded
    pub owner: Option<Value>,
    /// over Wi-Fi: the role on it of the device carrying it (`owner`, `guest`, `unowned`); None for storage in this
    /// computer or a device older than link protocol revision 1.1
    pub role: Option<String>,
    /// over Wi-Fi: the device carrying it speaks revision 1.1 (owners, conversion, its own outbox)
    pub rev11: bool,
    /// over Wi-Fi: the device carrying it (`{id, name}`)
    pub carrier: Option<Value>,
}

fn label_of(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.display().to_string())
}

fn mode_name(m: Mode) -> String {
    match m { Mode::Add => "add", Mode::Mirror => "mirror", Mode::Fill => "fill" }.into()
}

/// The page's view of a paired medium's settings (shared with Wi-Fi storage, link_sync.rs)
pub(crate) fn fill_config(m: &mut Medium, c: &bootleg_sync::config::DeviceConfig) {
    m.id = c.id.clone();
    m.name = c.name.clone();
    m.kind = c.kind.clone();
    m.mode = mode_name(c.mode);
    m.root = c.root.clone();
    m.playlists = c.playlists.clone();
    m.stems = c.stems;
    m.select = c.extra.get("select").and_then(|v| serde_json::to_value(v).ok()).unwrap_or(Value::Null);
    m.servers = c.extra.get("servers").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    m.keep_free = match &c.fill.keep_free { Some(Size::Bytes(n)) => n.to_string(), Some(Size::Text(s)) => s.clone(), None => String::new() };
    m.max_use = c.fill.max_use;
    m.codecs = c.profile.codecs.clone();
    m.ascii = c.profile.ascii;
    m.transcode_to = c.profile.transcode_to.clone();
    m.last_sync = c.last_sync;
    m.owner = c.owner.as_ref().map(|o| serde_json::json!({ "player": o.player, "name": o.name }));
}

/// What a mounted volume is: "image" (a disk image), "system" (this computer's own volumes: Recovery, Preboot and the
/// like, or a partition labeled recovery) or "" (a drive or card), and its id where the system has one.
fn volume_kind(v: &Path) -> (&'static str, String) {
    #[cfg(target_os = "macos")]
    {
        let Ok(o) = std::process::Command::new("diskutil").args(["info", "-plist"]).arg(v).output() else { return ("", String::new()) };
        let x = String::from_utf8_lossy(&o.stdout);
        // a plist value: the element after <key>k</key> (<string>…</string>, <true/> or <false/>)
        let val = |k: &str| -> Option<String> {
            let rest = x.split(&format!("<key>{k}</key>")).nth(1)?.trim_start();
            if rest.starts_with("<true/>") { return Some("true".into()) }
            if rest.starts_with("<false/>") { return Some("false".into()) }
            rest.strip_prefix("<string>")?.split("</string>").next().map(String::from)
        };
        let uuid = val("VolumeUUID").unwrap_or_default();
        if val("BusProtocol").as_deref() == Some("Disk Image") { return ("image", uuid) }
        let name = val("VolumeName").unwrap_or_default().to_lowercase();
        if val("Internal").as_deref() == Some("true") && val("Removable").as_deref() != Some("true") || matches!(name.as_str(), "recovery" | "preboot" | "vm" | "update" | "efi") { return ("system", uuid) }
        ("", uuid)
    }
    #[cfg(target_os = "linux")]
    {
        // the device behind the mount: a loop device is a disk image
        let mounts = std::fs::read_to_string("/proc/self/mounts").unwrap_or_default();
        let dev = mounts.lines().filter_map(|l| { let mut f = l.split_whitespace(); Some((f.next()?, f.next()?.replace("\\040", " "))) }).find(|(_, m)| Path::new(m) == v).map(|(d, _)| d.to_string()).unwrap_or_default();
        if dev.starts_with("/dev/loop") { return ("image", String::new()) }
        let label = std::fs::read_dir("/dev/disk/by-label").ok().and_then(|r| r.flatten().find(|e| std::fs::canonicalize(e.path()).ok().is_some_and(|t| t == Path::new(&dev))).map(|e| e.file_name().to_string_lossy().to_lowercase())).unwrap_or_default();
        let name = v.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if label.contains("recovery") || name.contains("recovery") { return ("system", String::new()) }
        ("", String::new())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    { let _ = v; ("", String::new()) }
}

fn describe(volume: &Path) -> Medium {
    let d = disk::info(volume).ok();
    let mut m = Medium { volume: volume.display().to_string(), label: label_of(volume), free: d.map(|d| d.free), total: d.map(|d| d.total), fat32: d.map(|d| d.fat32).unwrap_or(false), ..Default::default() };
    if !Device::is_paired(volume) {
        return m;
    }
    m.paired = true;
    match Device::open(volume) {
        Err(e) => m.error = Some(e.to_string()),
        Ok(dev) => {
            fill_config(&mut m, &dev.config);
            m.files = dev.manifest.len();
            m.bytes = dev.manifest.bytes();
            m.players = players::list(volume);
            m.sources = bootleg_sync::sources::list(volume).into_iter().map(|s| s.id).collect();
            m.outbox = outbox::read_all(volume).map(|f| f.iter().map(|x| x.events.len()).sum()).unwrap_or(0);
            m.recovered = dev.recovered.as_ref().map(|r| format!("An interrupted sync was cleaned up: {} finished file(s) recorded, {} partial file(s) removed.", r.adopted.len(), r.temps_removed));
        }
    }
    m
}

/// Removable volumes (and any folder already paired that the page remembers), paired or not.
#[tauri::command]
pub async fn devices_list(known: Vec<String>) -> Vec<Medium> {
    tauri::async_runtime::spawn_blocking(move || {
        let extra: Vec<PathBuf> = known.into_iter().map(PathBuf::from).filter(|p| p.is_dir()).collect();
        find_media(&extra).into_iter().filter_map(|(p, _)| {
            let (kind, uuid) = volume_kind(&p);
            let mut m = describe(&p);
            // the computer's own system and recovery volumes are never offered (paired storage always shows)
            if kind == "system" && !m.paired { return None }
            m.volume_kind = if kind == "system" { String::new() } else { kind.into() }; m.uuid = uuid;
            Some(m)
        }).collect()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn device_pair(app: tauri::AppHandle, volume: String, name: String, mode: String, root: String, kind: Option<String>) -> Result<Medium, String> {
    // storage on a paired device over Wi-Fi: the device asks the person holding it, and sets itself up (SAFE-BOOTLEG-015)
    if let Some((id, path)) = crate::link_sync::split(&volume) { mode.parse::<Mode>()?; return crate::link_sync::pair(app, id, path, name, mode, root).await }
    pair_local(volume, name, mode, root, kind)
}
pub(crate) fn pair_local(volume: String, name: String, mode: String, root: String, kind: Option<String>) -> Result<Medium, String> {
    let v = PathBuf::from(&volume);
    let mode: Mode = mode.parse()?;
    Device::init(&v, &name, kind.as_deref().unwrap_or("generic"), mode, &root).map_err(|e| e.to_string())?;
    Ok(describe(&v))
}

/// Change who storage belongs to (device format §5c), after the person said yes: over Wi-Fi the device carrying it
/// asks too (`sync.owner`); storage in this computer is changed here, the page's own question being the yes. `player`:
/// the bootleg-pod that owns it from now on (over Wi-Fi only the carrier itself), or None for a player that doesn't run
/// bootleg; `drop`: player records that come off it, with what was sealed to them.
#[tauri::command]
pub async fn device_owner(app: tauri::AppHandle, volume: String, player: Option<String>, name: String, drop: Vec<String>) -> Result<Medium, String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::owner(app, id, path, player, name, drop).await }
    tauri::async_runtime::spawn_blocking(move || {
        let v = PathBuf::from(&volume);
        let mut dev = Device::open(&v).map_err(|e| e.to_string())?;
        bootleg_sync::owner::set_owner(&mut dev, bootleg_sync::config::Owner { player, name, ..Default::default() }, &drop, None).map_err(|e| e.to_string())?;
        Ok(describe(&v))
    }).await.map_err(|e| e.to_string())?
}

/// A paired device's own outbox (plays and ratings it made as a guest, or on plain folders: device format §6, link
/// protocol revision 1.1), and removing what was merged
#[tauri::command(async)]
pub fn device_player_outbox(app: tauri::AppHandle, id: String) -> Result<Vec<OutboxOut>, String> { crate::link_sync::player_outbox(&app, &id) }
#[tauri::command(async)]
pub fn device_player_outbox_ack(app: tauri::AppHandle, id: String, files: Vec<String>) -> Result<(), String> { crate::link_sync::player_outbox_ack(&app, &id, files) }

/// Changes to a medium's settings and files below run off the main thread; one at a time, as they read, change and
/// replace the same files.
static CHANGES: Mutex<()> = Mutex::new(());
fn one_change() -> std::sync::MutexGuard<'static, ()> { CHANGES.lock().unwrap_or_else(|e| e.into_inner()) }

/// Remove the pairing (`.bootleg/`). The music bootleg put there stays, as ordinary files.
#[tauri::command(async)]
pub fn device_unpair(volume: String) -> Result<(), String> {
    if crate::link_sync::split(&volume).is_some() { return Err("unpairing storage over Wi-Fi isn't available: do it on the device, or with its storage connected to this computer".into()) }
    let v = PathBuf::from(&volume);
    let _one = one_change();
    if !Device::is_paired(&v) {
        return Err("not paired".into());
    }
    std::fs::remove_dir_all(Device::meta_dir_of(&v)).map_err(|e| e.to_string())
}

/// Change a paired card's settings. Keys: name, mode, root, playlists, stems, keep_free, max_use, codecs, ascii, kind,
/// transcode_to, playlist, max_component, select.
#[tauri::command(async)]
pub fn device_settings(app: tauri::AppHandle, volume: String, patch: serde_json::Map<String, Value>) -> Result<Medium, String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::settings(&app, &id, &path, patch) }
    settings_local(volume, patch)
}
/// device_settings for storage on this computer
pub(crate) fn settings_local(volume: String, patch: serde_json::Map<String, Value>) -> Result<Medium, String> {
    let v = PathBuf::from(&volume);
    let _one = one_change();
    let mut dev = Device::open(&v).map_err(|e| e.to_string())?;
    patch_config(&mut dev.config, patch)?;
    dev.save_config().map_err(|e| e.to_string())?;
    Ok(describe(&v))
}

/// Apply the page's settings changes to a medium's config (shared with Wi-Fi storage)
pub(crate) fn patch_config(c: &mut bootleg_sync::config::DeviceConfig, patch: serde_json::Map<String, Value>) -> Result<(), String> {
    for (k, val) in patch {
        let s = || val.as_str().map(String::from).ok_or_else(|| format!("{k}: expected text"));
        match k.as_str() {
            "name" => c.name = s()?,
            "mode" => c.mode = s()?.parse()?,
            "root" => c.root = clean_root(&s()?),
            "stems" => c.stems = val.as_bool().unwrap_or(false),
            "playlists" => c.playlists = serde_json::from_value(val).map_err(|e| e.to_string())?,
            "codecs" => {
                let v: Vec<String> = serde_json::from_value(val).map_err(|e| e.to_string())?;
                if v.is_empty() { return Err("choose at least one format the player plays".into()) }
                c.profile.codecs = v;
            }
            "ascii" => c.profile.ascii = val.as_bool().unwrap_or(false),
            // the device's type (a device profile id, device-profiles.js), or generic
            "kind" => { let k = s()?; if k.is_empty() || k.len() > 64 || !k.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_') { return Err(format!("bad device type {k:?}")) } c.kind = k; }
            "transcode_to" => { let t = s()?; if !t.is_empty() { crate::transcode::target(&t)?; } c.profile.transcode_to = t; }
            "playlist" => { let t = s()?; if t != "m3u" && t != "m3u8" { return Err(format!("playlist: m3u or m3u8, not {t:?}")) } c.profile.playlist = t; }
            "max_component" => c.profile.max_component = val.as_u64().filter(|n| (32..=255).contains(n)).ok_or("max_component: 32 to 255")? as usize,
            "keep_free" => {
                let t = s()?;
                if t.trim().is_empty() { c.fill.keep_free = None } else {
                    bootleg_sync::config::parse_size(&t)?;
                    c.fill.keep_free = Some(Size::Text(t));
                }
            }
            "max_use" => c.fill.max_use = val.as_u64().map(|n| n.min(100) as u8),
            // server connections sent to this device at each sync (connection ids; their details stay on this computer)
            "servers" => {
                let ids: Vec<String> = serde_json::from_value(val).map_err(|e| format!("servers: {e}"))?;
                if ids.iter().any(|i| i.is_empty() || i.len() > 64) { return Err("servers: bad connection id".into()) }
                c.extra.insert("servers".into(), toml::Value::Array(ids.into_iter().map(toml::Value::String).collect()));
            }
            "select" => {
                let t: toml::Value = serde_json::from_value(val).map_err(|e| e.to_string())?;
                c.extra.insert("select".into(), t);
            }
            _ => return Err(format!("unknown setting {k}")),
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct ItemIn {
    /// bootleg track key
    pub track: String,
    /// the file on this computer
    pub path: String,
    /// where it goes under the managed folder, e.g. `Artist/Album/01 Title.flac`
    pub rel: String,
}

#[derive(Deserialize)]
pub struct PlaylistIn {
    pub name: String,
    pub tracks: Vec<String>,
}

#[derive(Serialize)]
pub struct Skipped {
    pub track: String,
    pub why: String,
}

#[derive(Serialize)]
pub struct PlanOut {
    pub id: u64,
    pub copy: usize,
    pub delete: usize,
    pub playlists: usize,
    pub unchanged: usize,
    pub bytes_in: u64,
    pub bytes_freed: u64,
    pub short_by: Option<u64>,
    pub kept_unselected: usize,
    pub free: u64,
    pub skipped: Vec<Skipped>,
    pub renamed: Vec<(String, String)>,
    /// the first operations, for a preview: ["+ path", "- path", "≡ path"]
    pub preview: Vec<String>,
}

fn plans() -> &'static Mutex<HashMap<u64, (PathBuf, Plan)>> {
    static P: OnceLock<Mutex<HashMap<u64, (PathBuf, Plan)>>> = OnceLock::new();
    P.get_or_init(Default::default)
}
static NEXT: AtomicU64 = AtomicU64::new(1);
pub(crate) static CANCEL: AtomicBool = AtomicBool::new(false);

pub(crate) fn why(s: &Skip) -> &'static str {
    match s {
        Skip::NoSpace => "no room",
        Skip::NeedsTranscode => "the player can't play this format, and converting is off for this device (or this track is part of a larger file)",
        Skip::TooBigForFat32 => "over 4 GB, too big for FAT32",
        Skip::NameTaken => "no free file name",
        Skip::EmptyPlaylist => "none of its tracks could go on the device, so the playlist wasn’t written",
    }
}

pub fn items_from(input: Vec<ItemIn>) -> (Vec<Item>, Vec<Skipped>) {
    let (mut items, mut skipped) = (vec![], vec![]);
    for i in input {
        let p = PathBuf::from(&i.path);
        match std::fs::metadata(&p) {
            Ok(m) if m.is_file() => {
                let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                let codec = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
                items.push(Item { track: i.track, src: p, rel: i.rel, size: m.len(), src_fp: format!("{}:{mtime}", m.len()), codec, range: None });
            }
            _ => skipped.push(Skipped { track: i.track, why: "file not found on this computer".into() }),
        }
    }
    (items, skipped)
}

/// Work out a sync without changing anything. The plan is kept here and run by `device_apply`.
#[tauri::command]
pub async fn device_plan(app: tauri::AppHandle, volume: String, items: Vec<ItemIn>, playlists: Vec<PlaylistIn>) -> Result<PlanOut, String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::plan(app, id, path, items, playlists).await }
    tauri::async_runtime::spawn_blocking(move || {
        let v = PathBuf::from(&volume);
        let dev = Device::open(&v).map_err(|e| e.to_string())?;
        let (items, mut skipped) = items_from(items);
        let pls: Vec<PlaylistSpec> = playlists.into_iter().map(|p| PlaylistSpec { name: p.name, tracks: p.tracks }).collect();
        let d = disk::info(&v).map_err(|e| format!("free space: {e}"))?;
        // tracks the player can't play are converted to its transcode_to format (transcode.rs, MP3 via LAME)
        let p = plan(&dev, &items, &pls, &d, &PlanOptions { can_transcode: true, ..Default::default() }).map_err(|e| e.to_string())?;
        skipped.extend(p.skipped.iter().map(|(t, s)| Skipped { track: t.clone(), why: why(s).into() }));
        let count = |f: fn(&Op) -> bool| p.ops.iter().filter(|o| f(o)).count();
        let preview = p.ops.iter().take(200).map(|o| match o {
            Op::Copy { dest, .. } => format!("+ {dest}"),
            Op::Delete { path, .. } => format!("- {path}"),
            Op::Playlist { dest, .. } => format!("≡ {dest}"),
        }).collect();
        let out = PlanOut {
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            copy: count(|o| matches!(o, Op::Copy { .. })),
            delete: count(|o| matches!(o, Op::Delete { .. })),
            playlists: count(|o| matches!(o, Op::Playlist { .. })),
            unchanged: p.unchanged,
            bytes_in: p.bytes_in,
            bytes_freed: p.bytes_freed,
            short_by: p.short_by,
            kept_unselected: p.kept_unselected,
            free: d.free,
            skipped,
            renamed: p.renamed.clone(),
            preview,
        };
        let mut all = plans().lock().unwrap();
        all.retain(|_, (vol, _)| vol != &v); // one pending plan per card
        all.insert(out.id, (v, p));
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, Clone)]
pub struct Prog {
    pub done: usize,
    pub total: usize,
    pub what: String,
}

struct Chan(tauri::ipc::Channel<Prog>);
impl Progress for Chan {
    fn step(&mut self, done: usize, total: usize, what: &str) {
        let _ = self.0.send(Prog { done, total, what: what.into() });
    }
    fn cancelled(&self) -> bool {
        CANCEL.load(Ordering::Relaxed)
    }
}

#[derive(Serialize)]
pub struct ApplyOut {
    pub copied: usize,
    pub deleted: usize,
    pub playlists: usize,
    pub bytes: u64,
    pub failed: Vec<(String, String)>,
    pub cancelled: bool,
    /// files that read back wrong from the medium once and were written again
    pub rewritten: usize,
}

#[tauri::command]
pub async fn device_apply(app: tauri::AppHandle, plan_id: u64, on_progress: tauri::ipc::Channel<Prog>) -> Result<ApplyOut, String> {
    if crate::link_sync::has_plan(plan_id) { return crate::link_sync::apply(app, plan_id, on_progress).await }
    let (v, p) = plans().lock().unwrap().remove(&plan_id).ok_or("that sync plan is out of date; check again")?;
    CANCEL.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        let mut dev = Device::open(&v).map_err(|e| e.to_string())?;
        let r = apply(&mut dev, &p, &mut Chan(on_progress), Some(&crate::transcode::Lame)).map_err(|e| e.to_string())?;
        Ok(ApplyOut { copied: r.copied + r.transcoded, deleted: r.deleted, playlists: r.playlists, bytes: r.bytes, failed: r.failed, cancelled: r.cancelled, rewritten: r.rewritten })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn device_cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

#[derive(Serialize)]
pub struct OutboxOut {
    pub file: String,
    pub events: Vec<outbox::Event>,
}

/// Plays, ratings, notes and tags made on players, waiting on the card.
#[tauri::command(async)]
pub fn device_outbox(app: tauri::AppHandle, volume: String) -> Result<Vec<OutboxOut>, String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::outbox(&app, &id, &path) }
    let files = outbox::read_all(Path::new(&volume)).map_err(|e| e.to_string())?;
    Ok(files.into_iter().map(|f| OutboxOut { file: f.path.display().to_string(), events: f.events }).collect())
}

/// The page merged these outbox files into its notes: remove them from the card.
#[tauri::command(async)]
pub fn device_outbox_ack(app: tauri::AppHandle, volume: String, files: Vec<String>) -> Result<(), String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::outbox_ack(&app, &id, &path, files) }
    let dir = Device::meta_dir_of(Path::new(&volume)).join("outbox");
    for f in files {
        let p = PathBuf::from(&f);
        if p.parent() != Some(dir.as_path()) {
            return Err(format!("not an outbox file: {f}"));
        }
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

/// A server connection to put on a device (device format §5a): its settings without secrets, and which fields are secret
#[derive(Deserialize, Serialize, Clone)]
pub struct SourceIn {
    pub id: String,
    pub plugin: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub config: serde_json::Map<String, Value>,
    #[serde(default)]
    pub secrets: Vec<String>,
}

#[derive(Serialize, Default)]
pub struct SourcesOut { pub sources: usize, pub sealed: usize, pub players: Vec<String> }

pub(crate) fn to_source(s: &SourceIn) -> Result<bootleg_sync::sources::Source, String> {
    // secret fields never go into the device's file, even if the caller left them in
    let config: serde_json::Map<String, Value> = s.config.iter().filter(|(k, _)| !s.secrets.contains(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
    let config: toml::Table = toml::Table::try_from(Value::Object(config)).map_err(|e| format!("{}: {e}", s.id))?;
    Ok(bootleg_sync::sources::Source { id: s.id.clone(), plugin: s.plugin.clone(), title: s.title.clone(), secrets: s.secrets.clone(), config, extra: Default::default() })
}

/// Put the chosen server connections on a device (device format §5a), each one's secrets sealed to every player there
/// that reported a network and a key (§5b, SAFE-BOOTLEG-016). An empty list takes them off. `secrets` holds each
/// connection's secret fields by connection id; they are passed through to sealing (or over the link) and not kept.
#[tauri::command]
pub async fn device_sources(app: tauri::AppHandle, volume: String, sources: Vec<SourceIn>, secrets: serde_json::Map<String, Value>) -> Result<SourcesOut, String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::sources(app, id, path, sources, secrets).await }
    tauri::async_runtime::spawn_blocking(move || sources_local(&volume, &sources, &secrets)).await.map_err(|e| e.to_string())?
}

pub(crate) fn sources_local(volume: &str, sources: &[SourceIn], secrets: &serde_json::Map<String, Value>) -> Result<SourcesOut, String> {
    let v = PathBuf::from(volume);
    if !Device::is_paired(&v) { return Err("not paired".into()) }
    let dev = Device::open(&v).map_err(|e| e.to_string())?;
    let list = sources.iter().map(to_source).collect::<Result<Vec<_>, _>>()?;
    let w = bootleg_sync::sources::write(&dev, &list, &|s| secrets.get(&s.id).and_then(|x| x.as_object()).cloned()).map_err(|e| e.to_string())?;
    Ok(SourcesOut { sources: w.sources, sealed: w.sealed, players: w.players })
}

/// Write `.bootleg/notes.json` (bootleg-notes v1 for the tracks on the card), for players that show notes.
#[tauri::command(async)]
pub fn device_write_notes(app: tauri::AppHandle, volume: String, doc: Value) -> Result<(), String> {
    if let Some((id, path)) = crate::link_sync::split(&volume) { return crate::link_sync::notes(&app, &id, &path, doc) }
    let v = PathBuf::from(&volume);
    let _one = one_change();
    if !Device::is_paired(&v) {
        return Err("not paired".into());
    }
    let file = Device::meta_dir_of(&v).join("notes.json");
    let tmp = file.with_extension("json.bootleg-tmp");
    std::fs::write(&tmp, serde_json::to_vec(&doc).map_err(|e| e.to_string())?).and_then(|_| crate::flush_to_disk(&tmp)).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
}

/// The headphone profiles for a player (contracts/audio/headphone_eq.md): over the link they go to the player itself; for storage
/// in this computer they are written to `.bootleg/eq.json`, for players that read it from the card. Returns how many models.
#[tauri::command(async)]
pub fn device_write_eq(app: tauri::AppHandle, volume: String, doc: Value) -> Result<usize, String> {
    if doc["format"] != "bootleg-headphone-eq" || doc["version"] != 1 || !doc["models"].is_array() { return Err("not a headphone profile list".into()) }
    if let Some((id, _)) = crate::link_sync::split(&volume) { return crate::link_sync::eq(&app, &id, doc) }
    eq_local(&volume, &doc)
}

/// `.bootleg/eq.json` on paired storage in this computer
pub(crate) fn eq_local(volume: &str, doc: &Value) -> Result<usize, String> {
    let v = PathBuf::from(volume);
    let _one = one_change();
    if !Device::is_paired(&v) { return Err("not paired".into()) }
    let file = Device::meta_dir_of(&v).join("eq.json");
    let tmp = file.with_extension("json.bootleg-tmp");
    std::fs::write(&tmp, serde_json::to_vec(doc).map_err(|e| e.to_string())?).and_then(|_| crate::flush_to_disk(&tmp)).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    Ok(doc["models"].as_array().map(|m| m.len()).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_are_stat_ed_and_missing_ones_reported() {
        let d = std::env::temp_dir().join(format!("bootleg-devices-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("a.FLAC");
        std::fs::write(&f, b"1234").unwrap();
        let (items, skipped) = items_from(vec![
            ItemIn { track: "file:a#4".into(), path: f.display().to_string(), rel: "A/a.flac".into() },
            ItemIn { track: "file:b#1".into(), path: d.join("gone.mp3").display().to_string(), rel: "b.mp3".into() },
        ]);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].size, 4);
        assert_eq!(items[0].codec, "flac");
        assert!(items[0].src_fp.starts_with("4:"));
        assert_eq!(skipped.len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_speaker_type_converts_to_mp3_on_the_drive() {
        let d = std::env::temp_dir().join(format!("bootleg-devices-spk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (vol, lib) = (d.join("vol"), d.join("lib"));
        std::fs::create_dir_all(&vol).unwrap(); std::fs::create_dir_all(&lib).unwrap();
        // 1 s of 44.1 kHz stereo silence-ish as WAV
        let n = 44_100u32; let mut w = Vec::new();
        for i in 0..n { let v = ((i as f32 * 0.06).sin() * 8000.0) as i16; w.extend_from_slice(&v.to_le_bytes()); w.extend_from_slice(&v.to_le_bytes()); }
        let mut h = b"RIFF".to_vec(); h.extend((36 + w.len() as u32).to_le_bytes()); h.extend(b"WAVEfmt "); h.extend(16u32.to_le_bytes()); h.extend(1u16.to_le_bytes()); h.extend(2u16.to_le_bytes());
        h.extend(44_100u32.to_le_bytes()); h.extend((44_100u32 * 4).to_le_bytes()); h.extend(4u16.to_le_bytes()); h.extend(16u16.to_le_bytes()); h.extend(b"data"); h.extend((w.len() as u32).to_le_bytes()); h.extend(&w);
        std::fs::write(lib.join("a.wav"), h).unwrap();
        std::fs::write(lib.join("cover.jpg"), b"\xff\xd8 not really a jpeg").unwrap();
        pair_local(vol.display().to_string(), "Speaker".into(), "add".into(), "Music".into(), None).unwrap();
        // the Speaker type's sync block (vendor/bootleg-devices/profiles/storage-speaker.json), as the page sends it
        let patch: serde_json::Map<String, Value> = serde_json::from_value(serde_json::json!({ "kind": "storage-speaker", "codecs": ["mp3"], "transcode_to": "mp3-v0", "mode": "mirror", "root": "Music", "stems": false, "ascii": true, "playlist": "m3u" })).unwrap();
        let m = settings_local(vol.display().to_string(), patch).unwrap();
        assert_eq!((m.kind.as_str(), m.mode.as_str(), m.transcode_to.as_str(), m.ascii), ("storage-speaker", "mirror", "mp3-v0", true));
        for bad in [serde_json::json!({ "transcode_to": "aac-256" }), serde_json::json!({ "kind": "../x" }), serde_json::json!({ "playlist": "pls" }), serde_json::json!({ "codecs": [] })] {
            assert!(settings_local(vol.display().to_string(), serde_json::from_value(bad.clone()).unwrap()).is_err(), "{bad}");
        }
        let (items, _) = items_from(vec![ItemIn { track: "file:a".into(), path: lib.join("a.wav").display().to_string(), rel: "Art/Alb/01 a.wav".into() },
            ItemIn { track: "cover:lib".into(), path: lib.join("cover.jpg").display().to_string(), rel: "Art/Alb/cover.jpg".into() }]);
        let dev = Device::open(&vol).unwrap();
        let p = plan(&dev, &items, &[], &disk::info(&vol).unwrap(), &PlanOptions { can_transcode: true }).unwrap();
        assert!(p.skipped.is_empty(), "{:?}", p.skipped);
        let mut dev = Device::open(&vol).unwrap();
        let r = apply(&mut dev, &p, &mut (), Some(&crate::transcode::Lame)).unwrap();
        assert_eq!((r.transcoded, r.copied, r.failed.len()), (1, 1, 0), "{:?}", r.failed);
        let mp3 = std::fs::read(vol.join("Music/Art/Alb/01 a.mp3")).unwrap();
        assert!(mp3.len() > 1000 && (mp3.starts_with(b"ID3") || mp3[0] == 0xff), "an MP3 is on the drive");
        assert!(vol.join("Music/Art/Alb/cover.jpg").is_file(), "the cover went as it is");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn headphone_profiles_are_written_only_to_paired_storage() {
        let d = std::env::temp_dir().join(format!("bootleg-devices-eq-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d); std::fs::create_dir_all(&d).unwrap();
        let v = d.display().to_string();
        let doc = serde_json::json!({ "format": "bootleg-headphone-eq", "version": 1, "models": [{ "id": "a", "name": "A", "variants": [] }, { "id": "b", "name": "B", "variants": [] }] });
        assert!(eq_local(&v, &doc).is_err(), "nothing is written before the device is paired (SAFE-BOOTLEG-002)");
        assert!(!d.join(".bootleg/eq.json").exists());
        pair_local(v.clone(), "Handheld".into(), "add".into(), "Music/bootleg".into(), None).unwrap();
        assert_eq!(eq_local(&v, &doc).unwrap(), 2);
        assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(d.join(".bootleg/eq.json")).unwrap()).unwrap()["models"].as_array().unwrap().len(), 2);
        assert!(!d.join(".bootleg/eq.json.bootleg-tmp").exists() && !d.join(".bootleg/eq.json.json.bootleg-tmp").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn chosen_servers_go_to_the_device_with_their_secrets_sealed() {
        let d = std::env::temp_dir().join(format!("bootleg-devices-src-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d); std::fs::create_dir_all(&d).unwrap();
        let v = d.display().to_string();
        pair_local(v.clone(), "Phone".into(), "add".into(), "Music/bootleg".into(), None).unwrap();
        // the device's choice travels in its device.toml
        let mut patch = serde_json::Map::new(); patch.insert("servers".into(), serde_json::json!(["c1"]));
        assert_eq!(settings_local(v.clone(), patch).unwrap().servers, vec!["c1"]);
        // a bootleg-pod that reported a network and its key
        let key = bootleg_sync::sealed::KeyPair::generate().unwrap();
        players::touch(&d, &players::PlayerRecord { id: "pod-1".into(), network: true, public_key: Some(bootleg_sync::sealed::encode_key(&key.public)), ..Default::default() }).unwrap();
        // the caller leaves the token in the config too: it must still only reach the device sealed
        let src = SourceIn { id: "c1".into(), plugin: "subsonic".into(), title: "Home".into(), secrets: vec!["token".into()],
            config: serde_json::json!({ "url": "https://music.example", "username": "me", "token": "DESK-TOKEN" }).as_object().unwrap().clone() };
        let secrets = serde_json::json!({ "c1": { "token": "DESK-TOKEN" } }).as_object().unwrap().clone();
        let out = sources_local(&v, &[src], &secrets).unwrap();
        assert_eq!((out.sources, out.sealed, out.players.clone()), (1, 1, vec!["pod-1".to_string()]));
        let toml = std::fs::read_to_string(d.join(".bootleg/sources.toml")).unwrap();
        assert!(toml.contains("music.example") && !toml.contains("DESK-TOKEN"), "{toml}");
        let s = &bootleg_sync::sources::list(&d)[0];
        assert!(matches!(bootleg_sync::sources::secrets_for(&d, "pod-1", &key, s), bootleg_sync::sources::Secrets::Open(m) if m["token"] == "DESK-TOKEN"));
        assert_eq!(describe(&d).sources, vec!["c1"], "the page sees what is on the device");
        // nothing chosen: taken off again
        sources_local(&v, &[], &serde_json::Map::new()).unwrap();
        assert!(describe(&d).sources.is_empty() && !d.join(".bootleg/secrets/pod-1").exists());
        // not paired: refused
        let other = d.join("unpaired"); std::fs::create_dir_all(&other).unwrap();
        assert!(sources_local(&other.display().to_string(), &[], &serde_json::Map::new()).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
    #[test]
    fn pair_plan_apply_round_trip() {
        let d = std::env::temp_dir().join(format!("bootleg-devices-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (vol, lib) = (d.join("vol"), d.join("lib"));
        std::fs::create_dir_all(&vol).unwrap();
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::write(lib.join("x.mp3"), b"mp3!").unwrap();
        let m = pair_local(vol.display().to_string(), "Card".into(), "mirror".into(), "Music/bootleg".into(), None).unwrap();
        assert!(m.paired && m.mode == "mirror");
        let mut patch = serde_json::Map::new();
        patch.insert("select".into(), serde_json::json!({ "min_rating": 4, "starred": true }));
        patch.insert("playlists".into(), serde_json::json!(["Road"]));
        let m = settings_local(vol.display().to_string(), patch).unwrap();
        assert_eq!(m.select["min_rating"], 4);
        assert_eq!(m.playlists, vec!["Road"]);
        let (items, _) = items_from(vec![ItemIn { track: "file:x".into(), path: lib.join("x.mp3").display().to_string(), rel: "A/x.mp3".into() }]);
        let dev = Device::open(&vol).unwrap();
        let p = plan(&dev, &items, &[], &disk::info(&vol).unwrap(), &PlanOptions::default()).unwrap();
        drop(dev);
        let mut dev = Device::open(&vol).unwrap();
        apply(&mut dev, &p, &mut (), None).unwrap();
        assert!(vol.join("Music/bootleg/A/x.mp3").is_file());
        assert_eq!(describe(&vol).files, 1);
        device_unpair(vol.display().to_string()).unwrap();
        assert!(!Device::is_paired(&vol));
        assert!(vol.join("Music/bootleg/A/x.mp3").is_file(), "unpairing leaves the music");
        let _ = std::fs::remove_dir_all(&d);
    }
}
