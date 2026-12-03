// The offline store: copies of server tracks (and of local files on network shares) kept on this computer, so they play
// without the server or the share, and so device sync can copy them to a card. What to keep is decided in the page
// (src/lib/offline.js: rules, space limit, quality); this side downloads, copies, indexes and deletes.
//
// Layout: <dir>/index.json, <dir>/files/<name>.<ext>, <dir>/tmp/ (downloads for a card sync that keeps nothing),
// <dir>/files/*.part (an interrupted download; resumed with an HTTP range when the server allows it).
// An entry's id is `<source key>|<quality>`: the same track can be kept at two qualities (say, original for the desktop
// and MP3 for a small player).
use bootleg_sync::disk;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Manager};
use tauri_plugin_http::reqwest;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    /// the library source key (`subsonic:<conn>/<id>`, a file path, …)
    pub key: String,
    pub quality: String,
    /// file name under files/
    pub file: String,
    pub size: u64,
    /// lowercase extension
    pub codec: String,
    /// the source's fingerprint when it was fetched (size:changed); a different one means fetch again
    #[serde(default)]
    pub fp: String,
    pub fetched: u64,
    /// last played from here (ms; for "also keep what I play")
    #[serde(default)]
    pub played: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Index {
    format: u32,
    entries: BTreeMap<String, Entry>,
}

struct Store {
    dir: PathBuf,
    index: Index,
}

static STORE: OnceLock<Mutex<Option<Store>>> = OnceLock::new();
/// Counts presses of Stop: a fetch stops when it has moved since the fetch began. (A flag cleared at the start of each
/// fetch would be cleared again by the next one, such as "keep what I play", and undo a Stop.)
static STOPS: AtomicU64 = AtomicU64::new(0);
fn stops() -> u64 {
    STOPS.load(Ordering::Relaxed)
}
/// One lock per partial file: two fetches of the same item take turns instead of writing into each other's download.
fn turn(part: &Path) -> Arc<tauri::async_runtime::Mutex<()>> {
    static T: OnceLock<Mutex<HashMap<PathBuf, Arc<tauri::async_runtime::Mutex<()>>>>> = OnceLock::new();
    let mut m = T.get_or_init(Default::default).lock().unwrap();
    m.retain(|_, l| Arc::strong_count(l) > 1);
    m.entry(part.to_path_buf()).or_insert_with(|| Arc::new(tauri::async_runtime::Mutex::new(()))).clone()
}
/// Where the download of `final_path` waits until it is whole. The source's fingerprint is part of the name: what is
/// left of an older version of a file is never resumed with the newer one's bytes.
fn part_of(final_path: &Path, fp: &str) -> PathBuf {
    PathBuf::from(format!("{}.{:016x}.part", final_path.display(), hash(fp)))
}
fn hash(s: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}
/// Whether this is a name the store gives its files (`name_for`, and `part_of` for a download): nothing else is deleted
/// by clearing up, since the folder may be one the person chose, with their own things in `tmp/` or `files/`.
fn ours(name: &str) -> bool {
    let Some((stem, rest)) = name.split_once('.') else { return false };
    let Some((start, h)) = stem.rsplit_once('-') else { return false };
    let hex = |s: &str| s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let parts: Vec<&str> = rest.split('.').collect();
    let ext = |s: &str| !s.is_empty() && s.chars().count() <= 8 && s.chars().all(char::is_alphanumeric);
    !start.is_empty() && hex(h) && match parts.as_slice() { [e] => ext(e), [e, "part"] => ext(e), [e, f, "part"] => ext(e) && hex(f), _ => false }
}
fn store() -> &'static Mutex<Option<Store>> {
    STORE.get_or_init(|| Mutex::new(None))
}
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl Store {
    fn open(dir: PathBuf) -> Result<Store, String> {
        for d in [dir.clone(), dir.join("files"), dir.join("tmp")] {
            std::fs::create_dir_all(&d).map_err(|e| format!("{}: {e}", d.display()))?;
        }
        let index = match std::fs::read_to_string(dir.join("index.json")) {
            Ok(t) => serde_json::from_str(&t).map_err(|e| format!("offline index: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Index { format: 1, entries: BTreeMap::new() },
            // there but unreadable (a share that hiccups, permissions): an empty index saved over it would forget every copy
            Err(e) => return Err(format!("offline index: {e}")),
        };
        let mut s = Store { dir, index };
        // drop entries whose file is gone (deleted by hand, or a disk that was swapped)
        let gone: Vec<String> = s.index.entries.iter().filter(|(_, e)| !s.dir.join("files").join(&e.file).is_file()).map(|(k, _)| k.clone()).collect();
        if !gone.is_empty() {
            for k in gone {
                s.index.entries.remove(&k);
            }
            s.save()?;
        }
        Ok(s)
    }
    fn save(&self) -> Result<(), String> {
        let tmp = self.dir.join("index.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&self.index).map_err(|e| e.to_string())?).and_then(|_| crate::flush_to_disk(&tmp)).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, self.dir.join("index.json")).map_err(|e| e.to_string())
    }
    fn path_of(&self, e: &Entry) -> PathBuf {
        self.dir.join("files").join(&e.file)
    }
    /// a file name for an id: readable start + a hash, so ids with any characters fit any file system
    fn name_for(&self, id: &str, ext: &str) -> String {
        let stem: String = id.rsplit(['/', ':']).next().unwrap_or("track").split('|').next().unwrap_or("track").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(40).collect();
        let ext: String = ext.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect::<String>().to_lowercase();
        format!("{}-{:016x}.{}", if stem.is_empty() { "track" } else { &stem }, hash(id), if ext.is_empty() { "bin" } else { &ext })
    }
    /// Empty tmp/ and drop partial downloads older than `stale`, of the store's own files only
    fn clear_temp(&self, stale: std::time::Duration) {
        let our = |e: &std::fs::DirEntry| e.file_name().to_str().is_some_and(ours);
        if let Ok(rd) = std::fs::read_dir(self.dir.join("tmp")) {
            for e in rd.flatten().filter(our) {
                let _ = std::fs::remove_file(e.path());
            }
        }
        if let Ok(rd) = std::fs::read_dir(self.dir.join("files")) {
            for e in rd.flatten().filter(our) {
                let old = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok()).map(|a| a > stale).unwrap_or(false);
                if old && e.path().extension().map(|x| x == "part").unwrap_or(false) {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
    }
    fn info(&self) -> Info {
        let d = disk::info(&self.dir).ok();
        let entries: Vec<EntryOut> = self.index.entries.iter().map(|(id, e)| EntryOut { id: id.clone(), path: self.path_of(e).display().to_string(), e: e.clone() }).collect();
        Info { dir: self.dir.display().to_string(), used: entries.iter().map(|x| x.e.size).sum(), free: d.as_ref().map(|d| d.free), total: d.as_ref().map(|d| d.total), entries }
    }
}

#[derive(Serialize)]
pub struct EntryOut {
    id: String,
    /// absolute path (the page turns it into an asset URL to play)
    path: String,
    #[serde(flatten)]
    e: Entry,
}

#[derive(Serialize)]
pub struct Info {
    dir: String,
    used: u64,
    free: Option<u64>,
    total: Option<u64>,
    entries: Vec<EntryOut>,
}

fn with_store<T>(f: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
    let mut g = store().lock().unwrap();
    let s = g.as_mut().ok_or("the offline store is not open")?;
    f(s)
}

fn default_dir(app: &AppHandle) -> Result<PathBuf, String> {
    // the self-test keeps its store beside its test library, never in the user's
    if let Ok(t) = std::env::var("BOOTLEG_SELFTEST") {
        return Ok(PathBuf::from(t).parent().map(|p| p.join("offline")).unwrap_or_else(|| std::env::temp_dir().join("bootleg-selftest-offline")));
    }
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("offline"))
}

/// Open (or move to) the store at `dir` (default: the app's data folder) and let the page play from it.
#[tauri::command(async)]
pub fn offline_open(app: AppHandle, dir: Option<String>) -> Result<Info, String> {
    let dir = match dir.filter(|d| !d.trim().is_empty()) { Some(d) => PathBuf::from(d), None => default_dir(&app)? };
    // held across the read of the index: a download finishing meanwhile would be missing from the copy that replaces it
    let mut open = store().lock().unwrap();
    let s = Store::open(dir)?;
    app.asset_protocol_scope().allow_directory(s.dir.join("files"), true).map_err(|e| e.to_string())?;
    app.asset_protocol_scope().allow_directory(s.dir.join("tmp"), true).map_err(|e| e.to_string())?;
    let info = s.info();
    *open = Some(s);
    Ok(info)
}

#[tauri::command(async)]
pub fn offline_info() -> Result<Info, String> {
    with_store(|s| Ok(s.info()))
}

#[derive(Deserialize, Clone)]
pub struct Job {
    /// `<key>|<quality>`
    pub id: String,
    pub key: String,
    pub quality: String,
    /// download this… (headers: auth the plugin needs beyond the URL)
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// …or copy this local file (a library folder on a network share)
    #[serde(default)]
    pub path: Option<String>,
    /// extension of what arrives (`flac`, `mp3`, …)
    pub ext: String,
    #[serde(default)]
    pub fp: String,
    /// expected size, for progress (0 = unknown)
    #[serde(default)]
    pub size: u64,
}

#[derive(Serialize, Clone)]
pub struct Prog {
    done: usize,
    total: usize,
    bytes: u64,
    /// expected size of the current file (0 = unknown)
    size: u64,
    what: String,
}

#[derive(Serialize)]
pub struct FetchOut {
    id: String,
    path: Option<String>,
    size: u64,
    error: Option<String>,
}

/// a server that sends nothing for this long (a converting server can be slow to start) is given up on
const SILENCE: std::time::Duration = std::time::Duration::from_secs(120);

async fn download(job: &Job, url: &str, part: &Path, since: u64, mut tick: impl FnMut(u64)) -> Result<u64, String> {
    let mut have = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    let client = reqwest::Client::builder().connect_timeout(std::time::Duration::from_secs(15)).read_timeout(SILENCE).build().map_err(|e| e.to_string())?;
    let (mut resp, status) = loop {
        let mut req = client.get(url);
        for (k, v) in &job.headers {
            req = req.header(k, v);
        }
        if have > 0 {
            req = req.header("Range", format!("bytes={have}-"));
        }
        let resp = req.send().await.map_err(|e| format!("could not reach the server ({e})"))?;
        let status = resp.status();
        // nothing past what is already here (it was all downloaded but not yet renamed, or it shrank): from the start,
        // or this item would fail the same way every time
        if status.as_u16() == 416 && have > 0 {
            let _ = std::fs::remove_file(part);
            have = 0;
            continue;
        }
        break (resp, status);
    };
    if !status.is_success() {
        return Err(format!("the server answered {status}"));
    }
    // a server that ignores the range sends the whole file again: start over
    let resumed = have > 0 && status.as_u16() == 206;
    let from = resp.headers().get("content-range").and_then(|v| v.to_str().ok());
    if resumed && from.is_some_and(|v| !v.starts_with(&format!("bytes {have}-"))) {
        let _ = std::fs::remove_file(part);
        return Err("the server resumed the download at the wrong place; the next try starts over".into());
    }
    let ctype = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    if ctype.contains("json") || ctype.contains("xml") || ctype.starts_with("text/") {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("the server sent a message, not audio: {}", body.chars().take(200).collect::<String>()));
    }
    let mut f = std::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(part).map_err(|e| e.to_string())?;
    let mut n = if resumed { have } else { 0 };
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("download interrupted ({e})"))? {
        if stops() != since {
            return Err("stopped".into());
        }
        f.write_all(&chunk).map_err(|e| e.to_string())?;
        n += chunk.len() as u64;
        tick(n);
    }
    f.sync_all().map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("the server sent an empty file".into());
    }
    Ok(n)
}

fn copy_local(src: &Path, part: &Path, since: u64, mut tick: impl FnMut(u64)) -> Result<u64, String> {
    use std::io::Read;
    let mut i = std::fs::File::open(src).map_err(|e| format!("{} is not reachable ({e})", src.display()))?;
    let mut o = std::fs::File::create(part).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    let mut n = 0u64;
    loop {
        if stops() != since {
            return Err("stopped".into());
        }
        let k = i.read(&mut buf).map_err(|e| e.to_string())?;
        if k == 0 {
            break;
        }
        o.write_all(&buf[..k]).map_err(|e| e.to_string())?;
        n += k as u64;
        tick(n);
    }
    o.sync_all().map_err(|e| e.to_string())?;
    Ok(n)
}

/// Fetch jobs one after another. `temp`: into tmp/ and not kept (a card sync with "temporary only"). Already-kept
/// entries with the same fingerprint are not fetched again. One failure doesn't stop the rest.
#[tauri::command]
pub async fn offline_fetch(jobs: Vec<Job>, temp: bool, on_progress: tauri::ipc::Channel<Prog>) -> Result<Vec<FetchOut>, String> {
    let since = stops();
    let (dir, names): (PathBuf, Vec<String>) = with_store(|s| Ok((s.dir.clone(), jobs.iter().map(|j| s.name_for(&j.id, &j.ext)).collect())))?;
    let total = jobs.len();
    let mut out = vec![];
    for (i, (job, name)) in jobs.iter().zip(names).enumerate() {
        if stops() != since {
            out.push(FetchOut { id: job.id.clone(), path: None, size: 0, error: Some("stopped".into()) });
            continue;
        }
        let final_path = dir.join(if temp { "tmp" } else { "files" }).join(&name);
        let part = part_of(&final_path, &job.fp);
        let lock = turn(&part);
        let _turn = lock.lock().await;
        // looked at after taking the turn: another fetch may just have brought it in
        if !temp {
            let kept = with_store(|s| Ok(s.index.entries.get(&job.id).filter(|e| e.fp == job.fp && s.path_of(e).is_file()).map(|e| (s.path_of(e), e.size))))?;
            if let Some((p, size)) = kept {
                out.push(FetchOut { id: job.id.clone(), path: Some(p.display().to_string()), size, error: None });
                continue;
            }
        }
        let what = job.key.rsplit('/').next().unwrap_or(&job.key).to_string();
        let _ = on_progress.send(Prog { done: i, total, bytes: 0, size: job.size, what: what.clone() });
        let mut last = 0u64;
        let tick = |n: u64| {
            if n - last >= 1 << 20 {
                last = n;
                let _ = on_progress.send(Prog { done: i, total, bytes: n, size: job.size, what: what.clone() });
            }
        };
        let res = match (&job.url, &job.path) {
            (Some(u), _) => download(job, u, &part, since, tick).await,
            (None, Some(p)) => {
                let (p, part2) = (PathBuf::from(p), part.clone());
                tauri::async_runtime::spawn_blocking(move || copy_local(&p, &part2, since, |_| {})).await.map_err(|e| e.to_string()).and_then(|r| r)
            }
            _ => Err("nothing to fetch from".into()),
        };
        match res.and_then(|size| std::fs::rename(&part, &final_path).map(|_| size).map_err(|e| e.to_string())) {
            Ok(size) => {
                if !temp {
                    with_store(|s| {
                        if s.dir != dir {
                            return Err("the offline folder was changed during the download".into());
                        }
                        let played = s.index.entries.get(&job.id).map(|e| e.played).unwrap_or(0);
                        if let Some(old) = s.index.entries.get(&job.id) {
                            if old.file != name {
                                let _ = std::fs::remove_file(s.path_of(old));
                            }
                        }
                        s.index.entries.insert(job.id.clone(), Entry { key: job.key.clone(), quality: job.quality.clone(), file: name.clone(), size, codec: job.ext.to_lowercase(), fp: job.fp.clone(), fetched: now_ms(), played });
                        s.save()
                    })?;
                }
                out.push(FetchOut { id: job.id.clone(), path: Some(final_path.display().to_string()), size, error: None });
            }
            Err(e) => {
                if e != "stopped" && job.url.is_none() {
                    let _ = std::fs::remove_file(&part);
                }
                out.push(FetchOut { id: job.id.clone(), path: None, size: 0, error: Some(e) });
            }
        }
    }
    let _ = on_progress.send(Prog { done: total, total, bytes: 0, size: 0, what: String::new() });
    Ok(out)
}

#[tauri::command]
pub fn offline_cancel() {
    STOPS.fetch_add(1, Ordering::Relaxed);
}

/// Delete kept entries (and their files).
#[tauri::command(async)]
pub fn offline_remove(ids: Vec<String>) -> Result<Info, String> {
    with_store(|s| {
        for id in ids {
            if let Some(e) = s.index.entries.remove(&id) {
                let _ = std::fs::remove_file(s.path_of(&e));
            }
        }
        s.save()?;
        Ok(s.info())
    })
}

/// Note that these entries were just played (for "also keep what I play": oldest-played go first).
#[tauri::command(async)]
pub fn offline_touch(ids: Vec<String>) -> Result<(), String> {
    with_store(|s| {
        let t = now_ms();
        let mut any = false;
        for id in ids {
            if let Some(e) = s.index.entries.get_mut(&id) {
                e.played = t;
                any = true;
            }
        }
        if any { s.save() } else { Ok(()) }
    })
}

/// Empty tmp/ (after a card sync that kept nothing) and drop leftover partial downloads older than a week.
#[tauri::command(async)]
pub fn offline_clear_temp() -> Result<(), String> {
    with_store(|s| {
        s.clear_temp(std::time::Duration::from_secs(7 * 86400));
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_survives_reopen_and_forgets_missing_files() {
        let tmp = std::env::temp_dir().join(format!("bootleg-offline-test-{}", now_ms()));
        let mut s = Store::open(tmp.clone()).unwrap();
        let name = s.name_for("subsonic:c1/abc|original", "FLAC");
        assert!(name.starts_with("abc-") && name.ends_with(".flac"), "{name}");
        assert_ne!(name, s.name_for("subsonic:c1/abc|high", "flac"));
        std::fs::write(tmp.join("files").join(&name), b"audio").unwrap();
        s.index.entries.insert("subsonic:c1/abc|original".into(), Entry { key: "subsonic:c1/abc".into(), quality: "original".into(), file: name.clone(), size: 5, codec: "flac".into(), fp: "5:1".into(), fetched: 1, played: 0 });
        s.index.entries.insert("subsonic:c1/gone|original".into(), Entry { key: "subsonic:c1/gone".into(), quality: "original".into(), file: "gone.flac".into(), size: 9, codec: "flac".into(), fp: String::new(), fetched: 1, played: 0 });
        s.save().unwrap();
        let s2 = Store::open(tmp.clone()).unwrap();
        assert_eq!(s2.index.entries.len(), 1);
        assert_eq!(s2.info().used, 5);
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn clearing_up_deletes_only_the_stores_own_files() {
        let tmp = std::env::temp_dir().join(format!("bootleg-offline-clear-{}", now_ms()));
        let s = Store::open(tmp.clone()).unwrap();
        let name = s.name_for("subsonic:c1/abc|original", "flac");
        let part = part_of(&tmp.join("files").join(&name), "5:1");
        let mine = [tmp.join("tmp/notes.txt"), tmp.join("tmp/report-final.flac"), tmp.join("files/video.mp4.part"), tmp.join("files").join(&name)];
        let stores = [tmp.join("tmp").join(&name), part, tmp.join("files").join(format!("{name}.part"))];
        for f in mine.iter().chain(&stores) { std::fs::write(f, b"x").unwrap(); }
        std::thread::sleep(std::time::Duration::from_millis(20));
        s.clear_temp(std::time::Duration::from_millis(1));
        for f in &mine { assert!(f.exists(), "{} is not the store's to delete", f.display()); }
        for f in &stores { assert!(!f.exists(), "{}", f.display()); }
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn an_unreadable_index_is_not_replaced_by_an_empty_one() {
        let tmp = std::env::temp_dir().join(format!("bootleg-offline-bad-{}", now_ms()));
        std::fs::create_dir_all(tmp.join("index.json")).unwrap();      // there, but not readable as a file
        assert!(Store::open(tmp.clone()).is_err_and(|e| e.starts_with("offline index")));
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn a_partial_download_belongs_to_one_version_of_the_file() {
        let f = Path::new("/store/files/a-0000000000000000.flac");
        assert_ne!(part_of(f, "5:1"), part_of(f, "6:2"));
        assert_eq!(part_of(f, "5:1").extension().unwrap(), "part");
        assert!(ours(part_of(f, "5:1").file_name().unwrap().to_str().unwrap()));
    }

    #[test]
    fn a_finished_partial_download_is_fetched_again_not_refused_forever() {
        // a loopback server that can't serve a range past its end
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/a.flac", server.server_addr().to_ip().unwrap().port());
        std::thread::spawn(move || for r in server.incoming_requests() {
            let ranged = r.headers().iter().any(|h| h.field.equiv("Range"));
            let _ = if ranged { r.respond(tiny_http::Response::empty(416)) } else { r.respond(tiny_http::Response::from_data(b"0123456789".to_vec())) };
        });
        let part = std::env::temp_dir().join(format!("bootleg-offline-416-{}.part", now_ms()));
        std::fs::write(&part, b"0123456789").unwrap();
        let job: Job = serde_json::from_value(serde_json::json!({ "id": "a|original", "key": "a", "quality": "original", "ext": "flac" })).unwrap();
        assert_eq!(tauri::async_runtime::block_on(download(&job, &url, &part, stops(), |_| {})), Ok(10));
        assert_eq!(std::fs::read(&part).unwrap(), b"0123456789");
        let _ = std::fs::remove_file(part);
    }

    #[test]
    fn copies_a_local_file() {
        let tmp = std::env::temp_dir().join(format!("bootleg-offline-copy-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("a.flac"), b"0123456789").unwrap();
        assert_eq!(copy_local(&tmp.join("a.flac"), &tmp.join("b.part"), stops(), |_| {}).unwrap(), 10);
        assert_eq!(std::fs::read(tmp.join("b.part")).unwrap(), b"0123456789");
        assert!(copy_local(&tmp.join("nope.flac"), &tmp.join("c.part"), stops(), |_| {}).unwrap_err().contains("not reachable"));
        let _ = std::fs::remove_dir_all(tmp);
    }
}
