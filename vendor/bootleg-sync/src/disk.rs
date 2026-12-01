//! Free space, filesystem type and removable mounts. Best effort per OS.
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Disk {
    pub free: u64,
    pub total: u64,
    /// FAT32 (or older FAT): no single file may reach 4 GiB
    pub fat32: bool,
}

pub const FAT32_MAX_FILE: u64 = 4 * 1024 * 1024 * 1024 - 1;

#[cfg(unix)]
pub fn info(path: &Path) -> std::io::Result<Disk> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c = CString::new(path.as_os_str().as_bytes()).map_err(|_| std::io::Error::other("path has a NUL byte"))?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut s) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let frsize = if s.f_frsize > 0 { s.f_frsize as u64 } else { s.f_bsize as u64 };
    Ok(Disk { free: s.f_bavail as u64 * frsize, total: s.f_blocks as u64 * frsize, fat32: is_fat32(path) })
}

#[cfg(windows)]
pub fn info(path: &Path) -> std::io::Result<Disk> {
    let w = win::wide(path.as_os_str());
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    // the free space this user may use (quotas included), as statvfs's f_bavail is elsewhere
    if unsafe { win::GetDiskFreeSpaceExW(w.as_ptr(), &mut avail, &mut total, &mut free) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(Disk { free: avail, total, fat32: is_fat32(path) })
}

#[cfg(not(any(unix, windows)))]
pub fn info(_path: &Path) -> std::io::Result<Disk> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "free space is not implemented on this OS yet"))
}

/// The few kernel32 calls this module needs, declared here so the crate stays dependency-light.
#[cfg(windows)]
mod win {
    use std::os::windows::ffi::OsStrExt;

    pub const DRIVE_REMOVABLE: u32 = 2;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetDiskFreeSpaceExW(dir: *const u16, free_to_caller: *mut u64, total: *mut u64, total_free: *mut u64) -> i32;
        pub fn GetVolumePathNameW(file: *const u16, volume: *mut u16, len: u32) -> i32;
        #[allow(clippy::too_many_arguments)]
        pub fn GetVolumeInformationW(root: *const u16, name: *mut u16, name_len: u32, serial: *mut u32, max_component: *mut u32, flags: *mut u32, fs_name: *mut u16, fs_name_len: u32) -> i32;
        pub fn GetLogicalDrives() -> u32;
        pub fn GetDriveTypeW(root: *const u16) -> u32;
    }

    /// NUL-terminated UTF-16, as the W functions take it
    pub fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(Some(0)).collect()
    }

    /// The text of a NUL-terminated UTF-16 buffer
    pub fn text(b: &[u16]) -> String {
        String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())])
    }
}

#[cfg(windows)]
fn is_fat32(path: &Path) -> bool {
    let w = win::wide(path.as_os_str());
    let mut root = [0u16; 1024];
    if unsafe { win::GetVolumePathNameW(w.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0 {
        return false;
    }
    let mut fs = [0u16; 64];
    let (n, z) = (std::ptr::null_mut(), std::ptr::null_mut());
    if unsafe { win::GetVolumeInformationW(root.as_ptr(), n, 0, z, z, z, fs.as_mut_ptr(), fs.len() as u32) } == 0 {
        return false;
    }
    // "FAT32", or "FAT" for FAT12/16; exFAT and NTFS have no 4 GiB file limit
    matches!(win::text(&fs).as_str(), "FAT32" | "FAT")
}

#[cfg(target_os = "macos")]
fn is_fat32(path: &Path) -> bool {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = CString::new(path.as_os_str().as_bytes()) else { return false };
    let mut s: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c.as_ptr(), &mut s) } != 0 {
        return false;
    }
    let name = unsafe { CStr::from_ptr(s.f_fstypename.as_ptr()) };
    name.to_bytes() == b"msdos"
}

#[cfg(target_os = "linux")]
fn is_fat32(path: &Path) -> bool {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let Ok(c) = CString::new(path.as_os_str().as_bytes()) else { return false };
    let mut s: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c.as_ptr(), &mut s) } != 0 {
        return false;
    }
    s.f_type as i64 == 0x4d44 // MSDOS_SUPER_MAGIC (vfat)
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
fn is_fat32(_: &Path) -> bool {
    false
}

/// Mount points of removable-looking filesystems.
pub fn removable_mounts() -> Vec<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        const TYPES: [&str; 8] = ["vfat", "exfat", "msdos", "ntfs", "ntfs3", "fuseblk", "hfsplus", "sdcardfs"];
        let text = std::fs::read_to_string("/proc/self/mounts").unwrap_or_default();
        let mut v: Vec<PathBuf> = text
            .lines()
            .filter_map(|l| {
                let mut f = l.split_whitespace();
                let (_dev, mnt, ty) = (f.next()?, f.next()?, f.next()?);
                (TYPES.contains(&ty) && mnt != "/" && !mnt.starts_with("/boot")).then(|| PathBuf::from(mnt.replace("\\040", " ")))
            })
            .collect();
        v.dedup();
        v
    }
    #[cfg(target_os = "macos")]
    {
        std::fs::read_dir("/Volumes")
            .map(|r| r.flatten().map(|e| e.path()).filter(|p| std::fs::read_link(p).is_err()).collect())
            .unwrap_or_default()
    }
    #[cfg(windows)]
    {
        // drive letters Windows calls removable: SD cards, USB sticks, players that mount as storage
        let mask = unsafe { win::GetLogicalDrives() };
        (0..26u8)
            .filter(|i| mask & (1 << i) != 0)
            .map(|i| format!("{}:\\", (b'A' + i) as char))
            .filter(|root| unsafe { win::GetDriveTypeW(win::wide(std::ffi::OsStr::new(root)).as_ptr()) } == win::DRIVE_REMOVABLE)
            .map(PathBuf::from)
            .collect()
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        vec![]
    }
}

/// Hide `.bootleg/` from players that show dot-folders. Windows: FAT hidden attribute. Elsewhere the
/// leading dot already hides it on Unix-like firmware.
pub fn hide(_dir: &Path) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("attrib").arg("+h").arg(_dir).status();
    }
}
