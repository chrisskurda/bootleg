// bootleg iPod plugin, native part (plugin spec 2.0 §5). Design: docs/plugins/IPOD.md.
//   itunesdb  reads the iPod's music database (iTunesDB) and its "Play Counts" file; never writes
//   device    opens an iPod (or a copy of one): finds the database, resolves each track's file safely
//   plan      decides what an import copies and where, without touching any file
//   copy      copies one file, reads the copy back past the OS cache and compares (SAFE-BOOTLEG-003)
//   import    runs a whole import: one failing file is that file's error, the run goes on
//   guard     keeps other apps (Finder's iPod agent) from ejecting the iPod while an import reads it
//   plugin    (feature "tauri") the Tauri plugin `bootleg-ipod`
// Importing never writes to the iPod (SAFE-BOOTLEG-017): every file on it is opened read-only.
pub mod copy;
pub mod device;
pub mod guard;
pub mod import;
pub mod itunesdb;
pub mod plan;
#[cfg(feature = "tauri")]
pub mod plugin;
#[cfg(feature = "tauri")]
pub use plugin::init;
