// bootleg Rio Karma plugin, native part (docs/plugins/SHARES.md): reads a docked Rio Karma's music over its network
// protocol, PEARL. Read-only (SAFE-BOOTLEG-018). The JS side (plugins/karma) turns the Karma's file details into library
// tracks; this part finds the Karma, signs in, hands over the details, and serves files as media streams.
//   pearl.rs   the protocol (read-only half)        karma.rs   one Karma's connection, and a file read in chunks
//   ssdp.rs    finding a docked Karma               sim.rs     a simulated Karma for tests and the self-test
pub mod karma;
pub mod pearl;
pub mod sim;
pub mod ssdp;
#[cfg(feature = "tauri")]
mod plugin;
#[cfg(feature = "tauri")]
pub use plugin::init;
