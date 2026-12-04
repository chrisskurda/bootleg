//! The macOS guard: a DiskArbitration session on its own thread whose unmount and eject approval callbacks refuse the
//! held disk. Bindings are written here by hand (a few functions of two system frameworks), so nothing new is linked.
//! The disk is found from the volume holding the iPod's folder (`statfs`'s device name, e.g. `/dev/disk10s2`); both
//! that partition and its whole disk (`disk10`) are refused, since an eject names the whole disk.
use super::{Guard, Hold};
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::Path;
use std::sync::mpsc;

type CfRef = *const c_void;
type Callback = extern "C" fn(disk: *mut c_void, context: *mut c_void) -> *mut c_void;

#[link(name = "DiskArbitration", kind = "framework")]
extern "C" {
    fn DASessionCreate(allocator: CfRef) -> *mut c_void;
    fn DASessionScheduleWithRunLoop(session: *mut c_void, run_loop: *mut c_void, mode: CfRef);
    fn DASessionUnscheduleFromRunLoop(session: *mut c_void, run_loop: *mut c_void, mode: CfRef);
    fn DARegisterDiskUnmountApprovalCallback(session: *mut c_void, matching: CfRef, callback: Callback, context: *mut c_void);
    fn DARegisterDiskEjectApprovalCallback(session: *mut c_void, matching: CfRef, callback: Callback, context: *mut c_void);
    fn DAUnregisterApprovalCallback(session: *mut c_void, callback: *mut c_void, context: *mut c_void);
    fn DADiskGetBSDName(disk: *mut c_void) -> *const c_char;
    fn DADissenterCreate(allocator: CfRef, status: i32, string: CfRef) -> *mut c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRunLoopGetCurrent() -> *mut c_void;
    fn CFRunLoopRun();
    fn CFRunLoopStop(run_loop: *mut c_void);
    fn CFRelease(object: CfRef);
    fn CFStringCreateWithCString(allocator: CfRef, text: *const c_char, encoding: u32) -> CfRef;
    static kCFRunLoopDefaultMode: CfRef;
}

const UTF8_ENCODING: u32 = 0x0800_0100;
/// `kDAReturnNotPermitted`, an unsigned constant in the header; DiskArbitration's status type is signed.
const DA_RETURN_NOT_PERMITTED: i32 = 0xF8DA_0009_u32 as i32;
/// Shown by the app whose eject was refused (Finder shows it in its alert).
const REFUSAL_REASON: &CStr = c"bootleg is copying music from this iPod";

pub struct DiskArbitrationGuard;

/// What the callbacks compare against. Owned by the guard thread; the callbacks only read it.
struct Held {
    partition: CString,
    whole_disk: CString,
}

/// A run loop pointer passed to the thread that stops it. CFRunLoopStop may be called from any thread.
struct RunLoop(*mut c_void);
unsafe impl Send for RunLoop {}

struct Release {
    run_loop: RunLoop,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Release {
    fn drop(&mut self) {
        unsafe { CFRunLoopStop(self.run_loop.0) };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

extern "C" fn refuse_if_held(disk: *mut c_void, context: *mut c_void) -> *mut c_void {
    // Never unwind into the system's callback machinery.
    std::panic::catch_unwind(|| unsafe {
        let held = &*(context as *const Held);
        let name = DADiskGetBSDName(disk);
        if name.is_null() {
            return std::ptr::null_mut();
        }
        let name = CStr::from_ptr(name);
        if name != held.partition.as_c_str() && name != held.whole_disk.as_c_str() {
            return std::ptr::null_mut();
        }
        let reason = CFStringCreateWithCString(std::ptr::null(), REFUSAL_REASON.as_ptr(), UTF8_ENCODING);
        let dissenter = DADissenterCreate(std::ptr::null(), DA_RETURN_NOT_PERMITTED, reason);
        if !reason.is_null() {
            CFRelease(reason);
        }
        // DiskArbitration releases the dissenter it is handed.
        dissenter
    })
    .unwrap_or(std::ptr::null_mut())
}

/// The device a volume is mounted from, without `/dev/` (`disk10s2`), when `path` is that volume's mount point. A
/// folder inside a volume (a copy of an iPod on this Mac's own disk) is `None`: there is no iPod to hold.
fn device_of(path: &Path) -> Result<Option<String>, String> {
    let text = path.to_str().ok_or("the iPod's path is not valid text")?;
    let c_path = CString::new(text).map_err(|_| "the iPod's path contains a zero byte".to_string())?;
    let mut info: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c_path.as_ptr(), &mut info) } != 0 {
        return Err(format!("statfs {text}: {}", std::io::Error::last_os_error()));
    }
    let mounted_on = unsafe { CStr::from_ptr(info.f_mntonname.as_ptr()) }.to_string_lossy().into_owned();
    let canonical = std::fs::canonicalize(path).map_err(|e| format!("{text}: {e}"))?;
    let mount_point = std::fs::canonicalize(&mounted_on).unwrap_or_else(|_| mounted_on.clone().into());
    if canonical != mount_point {
        return Ok(None);
    }
    let from = unsafe { CStr::from_ptr(info.f_mntfromname.as_ptr()) }.to_string_lossy().into_owned();
    Ok(from.strip_prefix("/dev/").filter(|device| device.starts_with("disk")).map(str::to_string))
}

/// `disk10s2` → `disk10`. A whole disk names itself.
fn whole_disk_of(partition: &str) -> String {
    match partition.rfind('s') {
        Some(at) if at > "disk".len() && partition[at + 1..].chars().all(|c| c.is_ascii_digit()) && at + 1 < partition.len() => {
            partition[..at].to_string()
        }
        _ => partition.to_string(),
    }
}

impl Guard for DiskArbitrationGuard {
    fn hold(&self, root: &Path) -> Result<Option<Hold>, String> {
        let Some(partition) = device_of(root)? else {
            return Ok(None);
        };
        let held = Box::new(Held {
            whole_disk: CString::new(whole_disk_of(&partition)).map_err(|e| e.to_string())?,
            partition: CString::new(partition).map_err(|e| e.to_string())?,
        });
        let (ready_tx, ready_rx) = mpsc::channel::<Result<RunLoop, String>>();
        let thread = std::thread::Builder::new()
            .name("ipod-eject-guard".into())
            .spawn(move || unsafe {
                let context = Box::into_raw(held) as *mut c_void;
                let session = DASessionCreate(std::ptr::null());
                if session.is_null() {
                    drop(Box::from_raw(context as *mut Held));
                    let _ = ready_tx.send(Err("could not open a DiskArbitration session".into()));
                    return;
                }
                let run_loop = CFRunLoopGetCurrent();
                DARegisterDiskUnmountApprovalCallback(session, std::ptr::null(), refuse_if_held, context);
                DARegisterDiskEjectApprovalCallback(session, std::ptr::null(), refuse_if_held, context);
                DASessionScheduleWithRunLoop(session, run_loop, kCFRunLoopDefaultMode);
                let _ = ready_tx.send(Ok(RunLoop(run_loop)));
                CFRunLoopRun();
                DASessionUnscheduleFromRunLoop(session, run_loop, kCFRunLoopDefaultMode);
                DAUnregisterApprovalCallback(session, refuse_if_held as *mut c_void, context);
                DAUnregisterApprovalCallback(session, refuse_if_held as *mut c_void, context);
                CFRelease(session);
                drop(Box::from_raw(context as *mut Held));
            })
            .map_err(|e| e.to_string())?;
        let run_loop = ready_rx.recv().map_err(|e| e.to_string())??;
        Ok(Some(Hold::new(Box::new(Release { run_loop, thread: Some(thread) }))))
    }

    fn name(&self) -> &'static str {
        "diskarbitration"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_on_this_macs_own_disk_is_not_held() {
        let folder = std::env::temp_dir();
        assert!(DiskArbitrationGuard.hold(&folder).unwrap().is_none(), "a folder copy is not a mounted iPod");
    }

    #[test]
    fn whole_disk_names() {
        assert_eq!(whole_disk_of("disk10s2"), "disk10");
        assert_eq!(whole_disk_of("disk4"), "disk4");
        assert_eq!(whole_disk_of("disk3s1s1"), "disk3s1");
    }

    /// Attaches a throwaway disk image, holds it, and checks that `diskutil eject` is refused while held and works
    /// after. Real DiskArbitration, no iPod needed: `cargo test -- --ignored macos_guard`.
    #[test]
    #[ignore = "attaches a temporary disk image with hdiutil"]
    fn macos_guard_refuses_eject_while_held() {
        let dir = std::env::temp_dir().join(format!("bootleg-ipod-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let image = dir.join("guard.dmg");
        let created = std::process::Command::new("hdiutil")
            .args(["create", "-size", "2m", "-fs", "MS-DOS", "-volname", "GUARDTEST", "-quiet"])
            .arg(&image)
            .status()
            .unwrap();
        assert!(created.success());
        let mount = dir.join("mnt");
        std::fs::create_dir_all(&mount).unwrap();
        let attached = std::process::Command::new("hdiutil").args(["attach", "-quiet", "-nobrowse", "-mountpoint"]).arg(&mount).arg(&image).status().unwrap();
        assert!(attached.success());
        let eject = || std::process::Command::new("diskutil").args(["eject"]).arg(&mount).output().unwrap().status.success();

        let hold = DiskArbitrationGuard.hold(&mount).unwrap().expect("a disk image is held");
        assert!(!eject(), "eject is refused while held");
        drop(hold);
        assert!(eject(), "eject works once released");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
