//! Keeping other apps from ejecting an iPod while an import reads it (SAFE-BOOTLEG-017). On macOS, Finder's iPod agent
//! ejects an iPod it can't register with Apple, about 20 s after it is plugged in; a DiskArbitration approval callback
//! refuses that unmount or eject while the hold lasts (seen working on macOS 27, 2026-12-03).
//!
//! A hold is a value: dropping it releases it, so it ends with the import however the import ends — done, failed,
//! cancelled or panicked. Backends: `macos` (DiskArbitration), `sim` (counts holds, for tests; chosen with
//! `BOOTLEG_IPOD_GUARD=sim`), and none elsewhere (Linux and Windows don't eject a disk behind the app's back).
#[cfg(target_os = "macos")]
mod macos;
pub mod sim;

use std::path::Path;

pub trait Guard: Send + Sync {
    /// Starts refusing unmount and eject of the disk holding `root`. `Ok(None)` where nothing needs refusing.
    fn hold(&self, root: &Path) -> Result<Option<Hold>, String>;
    fn name(&self) -> &'static str;
}

/// While this value lives, the disk is held. Dropping it releases the disk.
pub struct Hold {
    _release: Box<dyn Send>,
}

impl Hold {
    pub fn new(release: Box<dyn Send>) -> Self {
        Hold { _release: release }
    }
}

struct NoGuard;

impl Guard for NoGuard {
    fn hold(&self, _root: &Path) -> Result<Option<Hold>, String> {
        Ok(None)
    }

    fn name(&self) -> &'static str {
        "none"
    }
}

pub fn platform() -> Box<dyn Guard> {
    if std::env::var("BOOTLEG_IPOD_GUARD").as_deref() == Ok("sim") {
        return Box::new(sim::SimGuard::default());
    }
    #[cfg(target_os = "macos")]
    {
        return Box::new(macos::DiskArbitrationGuard);
    }
    #[allow(unreachable_code)]
    Box::new(NoGuard)
}

#[cfg(test)]
mod tests {
    use super::sim::SimGuard;
    use super::Guard;
    use std::path::Path;

    #[test]
    fn a_hold_ends_when_dropped_even_after_a_panic() {
        let guard = SimGuard::default();
        {
            let _hold = guard.hold(Path::new("/Volumes/IPOD")).unwrap();
            assert_eq!(guard.active(), 1);
        }
        assert_eq!(guard.active(), 0, "released at the end of its scope");
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _hold = guard.hold(Path::new("/Volumes/IPOD")).unwrap();
            panic!("the import crashed");
        }));
        assert!(result.is_err());
        assert_eq!(guard.active(), 0, "released when the import panicked");
        assert_eq!(guard.total(), 2);
    }
}
