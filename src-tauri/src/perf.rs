// Performances (docs/PERFORMANCES.md): writing a show's info file and bootleg.json into its folder, and copying files for
// an import (a recorder's card → a new etree fileset) or an LMA-ready export. Only inside folders the user picked
// (the fs scope `allow_path` grows); writes go to a temporary name first, then into place; nothing is overwritten
// unless asked (`perf_write` replaces the file it is told to write; `perf_copy` refuses an existing target).
use serde::{Deserialize, Serialize};
use std::{fs, io::{self, Seek, SeekFrom, Write}, path::{Path, PathBuf}};
use tauri::AppHandle;
use tauri_plugin_fs::FsExt;

fn allowed(app: &AppHandle, p: &Path) -> bool {
    let scope = app.fs_scope();
    allowed_by(p, |q| scope.is_allowed(q))
}
fn allowed_by(p: &Path, ok: impl Fn(&Path) -> bool) -> bool {
    // no "..": below a folder that doesn't exist yet it would pass the check on an ancestor and then, once the folders are
    // made, lead out of the allowed folder
    if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) { return false }
    // a file that doesn't exist yet: its folder (or the nearest existing one above it) must be allowed
    let mut q: PathBuf = p.to_path_buf();
    loop { if q.exists() { return ok(&q); } if !q.pop() { return false; } }
}
fn n_len(f: &fs::File) -> io::Result<u64> { Ok(f.metadata()?.len()) }
fn tmp_of(p: &Path) -> PathBuf { let mut t = p.as_os_str().to_owned(); t.push(".bootleg-tmp"); PathBuf::from(t) }

#[tauri::command(async)]
pub fn perf_write(app: AppHandle, path: String, text: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !allowed(&app, &p) { return Err(format!("not in a folder bootleg may write to: {path}")); }
    if let Some(d) = p.parent() { fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?; }
    let t = tmp_of(&p);
    fs::write(&t, text.as_bytes()).and_then(|_| crate::flush_to_disk(&t)).map_err(|e| { let _ = fs::remove_file(&t); format!("{}: {e}", t.display()) })?;
    fs::rename(&t, &p).map_err(|e| { let _ = fs::remove_file(&t); format!("{path}: {e}") })
}

#[derive(Deserialize)]
pub struct CopyItem { from: String, to: String, #[serde(default)] zero: Vec<(u64, u64)> }
#[derive(Serialize, Clone)]
pub struct CopyProgress { done: usize, total: usize, file: String }

/// `zero`: byte ranges blanked in the copy (location a photo or video carries, when the user keeps it private); the original is untouched
fn copy_one(from: &Path, to: &Path, zero: &[(u64, u64)]) -> io::Result<u64> {
    if to.exists() { return Err(io::Error::new(io::ErrorKind::AlreadyExists, "already exists")); }
    if let Some(d) = to.parent() { fs::create_dir_all(d)?; }
    let t = tmp_of(to);
    let n = fs::copy(from, &t).map_err(|e| { let _ = fs::remove_file(&t); e })?;
    if fs::metadata(&t)?.len() != fs::metadata(from)?.len() { let _ = fs::remove_file(&t); return Err(io::Error::other("copy is short")); }
    if !zero.is_empty() {
        let blank = (|| -> io::Result<()> { let mut f = fs::OpenOptions::new().write(true).open(&t)?; for &(o, n) in zero { if o.saturating_add(n) > n_len(&f)? { return Err(io::Error::other("range past the end")); } f.seek(SeekFrom::Start(o))?; f.write_all(&vec![0u8; n as usize])?; } f.sync_all() })();
        if let Err(e) = blank { let _ = fs::remove_file(&t); return Err(e); }
    }
    // an imported recording may be the only copy once the recorder's card is wiped
    crate::flush_to_disk(&t).and_then(|_| fs::rename(&t, to)).map_err(|e| { let _ = fs::remove_file(&t); e })?;
    Ok(n)
}

/// Copies each `from` to `to` (folders made as needed). Stops at the first failure and reports what was copied.
#[tauri::command]
pub async fn perf_copy(app: AppHandle, items: Vec<CopyItem>, on_progress: tauri::ipc::Channel<CopyProgress>) -> Result<usize, String> {
    for it in &items {
        if !allowed(&app, Path::new(&it.from)) { return Err(format!("not readable by bootleg: {}", it.from)); }
        if !allowed(&app, Path::new(&it.to)) { return Err(format!("not in a folder bootleg may write to: {}", it.to)); }
    }
    let total = items.len();
    tauri::async_runtime::spawn_blocking(move || {
        for (i, it) in items.iter().enumerate() {
            let _ = on_progress.send(CopyProgress { done: i, total, file: it.to.clone() });
            copy_one(Path::new(&it.from), Path::new(&it.to), &it.zero).map_err(|e| format!("{} → {}: {e} ({i} of {total} copied)", it.from, it.to))?;
        }
        let _ = on_progress.send(CopyProgress { done: total, total, file: String::new() });
        Ok(total)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dot_dot_never_leaves_an_allowed_folder() {
        let d = std::env::temp_dir().join(format!("bootleg-perfscope-{}", std::process::id())); let _ = fs::remove_dir_all(&d); fs::create_dir_all(d.join("lib")).unwrap();
        let lib = d.join("lib");
        let ok = |q: &Path| q.starts_with(&lib) && !q.components().any(|c| matches!(c, std::path::Component::ParentDir));
        assert!(allowed_by(&lib.join("new/show.txt"), ok));
        assert!(!allowed_by(&lib.join("new/../../outside.txt"), ok), "\"new\" doesn't exist yet, so only {} would be checked", lib.display());
        assert!(!allowed_by(&d.join("outside.txt"), ok));
        let _ = fs::remove_dir_all(&d);
    }
    #[test]
    fn copies_blank_ranges_and_never_overwrite() {
        let d = std::env::temp_dir().join(format!("bootleg-perf-{}", std::process::id())); let _ = fs::remove_dir_all(&d); fs::create_dir_all(&d).unwrap();
        let (a, b) = (d.join("a.bin"), d.join("out/b.bin")); fs::write(&a, b"0123456789").unwrap();
        copy_one(&a, &b, &[(2, 3), (8, 1)]).unwrap();
        assert_eq!(fs::read(&b).unwrap(), b"01\0\0\0567\x009"); assert_eq!(fs::read(&a).unwrap(), b"0123456789");
        assert!(copy_one(&a, &b, &[]).is_err(), "an existing target is never overwritten");
        let locked = d.join("locked.bin"); fs::write(&locked, b"x").unwrap(); let mut ro = fs::metadata(&locked).unwrap().permissions(); ro.set_readonly(true); fs::set_permissions(&locked, ro).unwrap();
        copy_one(&locked, &d.join("out/locked.bin"), &[]).expect("a read-only source (a locked card) still copies");
        assert!(copy_one(&a, &d.join("c.bin"), &[(9, 5)]).is_err() && !d.join("c.bin").exists() && !tmp_of(&d.join("c.bin")).exists(), "a range past the end fails and leaves nothing");
        let _ = fs::remove_dir_all(&d);
    }
}
