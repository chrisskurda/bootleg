//! Copying one file off the iPod. The source is opened read-only (SAFE-BOOTLEG-017) and hashed as it streams; the copy
//! goes to a temporary name beside its destination, is flushed, read back past the OS cache (SAFE-BOOTLEG-003) and
//! compared, and only then renamed into place. An existing file is never replaced.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const COPY_BUFFER_BYTES: usize = 1024 * 1024;
const TEMPORARY_PREFIX: &str = ".bootleg-ipod-";

/// Which side failed matters: errors reading the iPod in a row mean it stopped answering.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyError {
    /// `source-unreadable`, `destination-unwritable`, `verify-mismatch` or `destination-exists`.
    pub code: &'static str,
    pub detail: String,
}

impl CopyError {
    fn new(code: &'static str, detail: impl Into<String>) -> Self {
        CopyError { code, detail: detail.into() }
    }

    pub fn is_source(&self) -> bool {
        self.code == "source-unreadable"
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copied {
    pub size: u64,
    pub sha256: String,
}

pub fn copy_verified(source: &Path, destination: &Path) -> Result<Copied, CopyError> {
    if destination.exists() {
        return Err(CopyError::new("destination-exists", destination.display().to_string()));
    }
    let parent = destination.parent().ok_or_else(|| CopyError::new("destination-unwritable", "no folder"))?;
    let file_name = destination.file_name().ok_or_else(|| CopyError::new("destination-unwritable", "no file name"))?;
    // Open the source first, so a file the iPod can't give leaves no empty folders behind.
    let input = File::open(source).map_err(|e| unreadable(source, e))?;
    std::fs::create_dir_all(parent).map_err(|e| unwritable(parent, e))?;
    let temporary = parent.join(format!("{TEMPORARY_PREFIX}{}", file_name.to_string_lossy()));

    let result = copy_to_temporary(input, source, &temporary).and_then(|copied| {
        let (size_back, sha256_back) =
            bootleg_sync::apply::read_back_hash(&temporary).map_err(|e| CopyError::new("destination-unwritable", e.to_string()))?;
        if size_back != copied.size || sha256_back != copied.sha256 {
            return Err(CopyError::new("verify-mismatch", destination.display().to_string()));
        }
        if destination.exists() {
            return Err(CopyError::new("destination-exists", destination.display().to_string()));
        }
        std::fs::rename(&temporary, destination).map_err(|e| unwritable(destination, e))?;
        Ok(copied)
    });
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn copy_to_temporary(mut input: File, source: &Path, temporary: &Path) -> Result<Copied, CopyError> {
    let modified = input.metadata().and_then(|m| m.modified()).ok();
    let mut output = File::create(temporary).map_err(|e| unwritable(temporary, e))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; COPY_BUFFER_BYTES];
    let mut size = 0u64;
    loop {
        let read = input.read(&mut buffer).map_err(|e| unreadable(source, e))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(|e| unwritable(temporary, e))?;
        size += read as u64;
    }
    flush_to_disk(&output).map_err(|e| unwritable(temporary, e))?;
    if let Some(time) = modified {
        // Keeping the file's own date is a courtesy; a disk that can't set it still has a good copy.
        let _ = output.set_modified(time);
    }
    Ok(Copied { size, sha256: hex(&hasher.finalize()) })
}

/// Some network shares can't flush at all (EINVAL, ENOTTY or ENOTSUP from macOS's F_FULLFSYNC); that is not a failed
/// write. The same rule as the CD plugin's writer.
fn flush_to_disk(file: &File) -> std::io::Result<()> {
    const EINVAL: i32 = 22;
    const ENOTTY: i32 = 25;
    const ENOTSUP_MACOS: i32 = 45;
    match file.sync_all() {
        Err(e) if e.kind() == std::io::ErrorKind::Unsupported => Ok(()),
        Err(e) if cfg!(unix) && matches!(e.raw_os_error(), Some(EINVAL | ENOTTY | ENOTSUP_MACOS)) => Ok(()),
        result => result,
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unreadable(path: &Path, error: std::io::Error) -> CopyError {
    CopyError::new("source-unreadable", format!("{}: {error}", path.display()))
}

fn unwritable(path: &Path, error: std::io::Error) -> CopyError {
    CopyError::new("destination-unwritable", format!("{}: {error}", path.display()))
}

/// The temporary name a copy uses beside `destination` (for tests and cleanup).
pub fn temporary_path(destination: &Path) -> Option<PathBuf> {
    let name = destination.file_name()?;
    Some(destination.with_file_name(format!("{TEMPORARY_PREFIX}{}", name.to_string_lossy())))
}
