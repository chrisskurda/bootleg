// The Tauri plugin `bootleg-ipod` (plugin spec 2.0 §5.1). JS reaches these as `plugin:bootleg-ipod|<command>`.
//   find    which of the volumes the host lists hold an iPod (the host owns noticing volumes; this only looks inside)
//   scan    reads an iPod: its tracks with ratings and play counts, its playlists, and which tracks have no file
//   import  copies tracks into a library folder as a Job, sending each track's result as an event
use crate::{device, guard, import, plan};
use bootleg_plugin_api::{jobs, JobEvent};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, TryLockError};
use tauri::{ipc::Channel, plugin::{Builder, TauriPlugin}, Runtime};

/// One import at a time: two would read the same iPod at once and race for the same names.
static IMPORTING: Mutex<()> = Mutex::new(());

/// Take the lock if it is free. An import that crashed poisons it; that must not block every later import.
fn claim(lock: &Mutex<()>) -> Option<MutexGuard<'_, ()>> {
    match lock.try_lock() {
        Ok(guard) => Some(guard),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Found {
    root: String,
    kind: &'static str,
}

#[tauri::command]
async fn find(volumes: Vec<String>) -> Result<Vec<Found>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        volumes
            .into_iter()
            .filter_map(|volume| device::probe(Path::new(&volume)).map(|kind| Found { root: volume, kind }))
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanOut {
    #[serde(flatten)]
    ipod: device::Ipod,
    /// Tracks whose file isn't on the iPod.
    missing: Vec<u32>,
    /// Copy-protected tracks (FairPlay, Audible) and videos: never imported. The rule lives in `Track`.
    protected: Vec<u32>,
    video: Vec<u32>,
}

#[tauri::command]
async fn scan(root: String) -> Result<ScanOut, device::OpenError> {
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let ipod = device::open(Path::new(&root))?;
        let tracks = &ipod.database.tracks;
        let missing = tracks.iter().filter(|t| ipod.resolve(&t.location).is_none()).map(|t| t.id).collect();
        let protected = tracks.iter().filter(|t| t.is_protected()).map(|t| t.id).collect();
        let video = tracks.iter().filter(|t| t.is_video()).map(|t| t.id).collect();
        Ok(ScanOut { ipod, missing, protected, video })
    })
    .await;
    joined.unwrap_or_else(|e| Err(device::OpenError { code: "crashed", detail: e.to_string() }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportRequest {
    root: PathBuf,
    #[serde(flatten)]
    options: plan::Options,
}

#[tauri::command]
fn import(request: ImportRequest, on_event: Channel<JobEvent>) -> u64 {
    jobs().spawn(on_event, move |ctx| {
        let _importing = claim(&IMPORTING).ok_or("an import is already running")?;
        let ipod = device::open(&request.root).map_err(|e| e.to_string())?;
        let plan = plan::plan(&ipod, &request.options);
        // Hold the iPod against other apps' eject for the length of the import (SAFE-BOOTLEG-017). Import only reads, so
        // a hold that can't be taken is a warning: the import still runs, and stops cleanly if the iPod goes away.
        let _hold = guard::platform().hold(&request.root).unwrap_or_else(|error| {
            ctx.log("warn", &format!("could not hold the iPod against eject: {error}"));
            None
        });
        let mut emit = |result: &import::TrackResult| ctx.event(serde_json::to_value(result).unwrap_or_default());
        let mut progress = |fraction: f64, name: &str| ctx.progress(fraction, name);
        let cancelled = || ctx.cancelled();
        let summary = import::run(&plan, &mut import::Hooks { progress: &mut progress, emit: &mut emit, cancelled: &cancelled });
        if summary.cancelled {
            return Err("cancelled".into());
        }
        serde_json::to_value(summary).map_err(|e| e.to_string())
    })
}

#[tauri::command]
fn cancel(job: u64) -> bool {
    jobs().cancel(job)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    version: &'static str,
    spec: &'static str,
    guard: &'static str,
}

#[tauri::command]
fn info() -> Info {
    Info { version: env!("CARGO_PKG_VERSION"), spec: bootleg_plugin_api::SPEC, guard: guard::platform().name() }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("bootleg-ipod").invoke_handler(tauri::generate_handler![find, scan, import, cancel, info]).build()
}
