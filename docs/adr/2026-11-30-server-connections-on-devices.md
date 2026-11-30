# 2026-11-30: server connections go to devices, their secrets sealed to the device

**Status:** decided (owner, 2026-11-30). **Amends:** SAFE-BOOTLEG-004 (secrets rest only in the OS credential store). **Adds:** SAFE-BOOTLEG-016.

**Decision.** A device's page can send it the server connections set up here (Subsonic, Jellyfin, Plex, a stem server) at each sync, by card or over Wi-Fi, so the device can use them without being set up by hand. It is offered by **capability**: only for storage that a player with a network and a key has used (bootleg-pod 0.6 reports both), whichever way it syncs. The credentials sent are **this computer's own tokens** (a Subsonic token and salt, or a Jellyfin or Plex access token; never a password), **sealed to that one player's key**. The owner chose this over a separate sign-in per device ("Seal desktop's tokens", 2026-11-30).

**How.** Device format §5a and §5b (bootleg-pod `contracts/device_format.md`, canonical there): `.bootleg/sources.toml` holds each connection without its secret fields; `.bootleg/secrets/<player>/<source>.sealed` holds them sealed to the player's X25519 key (ChaCha20-Poly1305, BLAKE2s key, the source id bound in). Here: `serversFor` in `src/lib/devices.js` reads from the keychain only the fields the source plugin declares as `secrets`, for the chosen connections, at the moment of the sync; `device_sources` in `src-tauri/src/devices.rs` passes them to `bootleg_sync::sources::write` (a card) or over the encrypted link as `sync.sources` (Wi-Fi), and keeps nothing.

**What this changes in SAFE-BOOTLEG-004.** On this computer, secrets still rest only in the credential store. A chosen connection's secret now also rests **sealed** on a device's storage, readable only with that player's private key.

**Limits** (the device format's threat model, §5b): a lost card leaks nothing usable *unless the player keeps its key on that same card* (one-card PortMaster handhelds do); a lost player holds its key and can use the account until the token is revoked on the server.
