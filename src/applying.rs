//! Which volumes this process is syncing right now. `Device::open` skips recovery for them (a running sync is not an
//! interrupted one), and a second sync on the same volume is refused while one runs. In-process only: two programs
//! syncing one volume at once is still not detected.
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

fn set() -> &'static Mutex<HashSet<PathBuf>> {
    static S: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    S.get_or_init(Default::default)
}
fn key(v: &Path) -> PathBuf {
    v.canonicalize().unwrap_or_else(|_| v.to_path_buf())
}

/// Held while a sync runs on a volume; dropping it ends that.
pub struct Applying(PathBuf);
impl Drop for Applying {
    fn drop(&mut self) {
        set().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

/// Mark `volume` as being synced, or `None` when a sync already runs on it.
pub fn begin(volume: &Path) -> Option<Applying> {
    let k = key(volume);
    set().lock().unwrap_or_else(|e| e.into_inner()).insert(k.clone()).then(|| Applying(k))
}

pub fn is_applying(volume: &Path) -> bool {
    set().lock().unwrap_or_else(|e| e.into_inner()).contains(&key(volume))
}
