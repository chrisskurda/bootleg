# Changelog: Rio Karma plugin

All notable changes to this plugin. It is versioned on its own, apart from the app ([docs/UPDATES.md](../../docs/UPDATES.md)). Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-14
### Added
- Connect to a Rio Karma on its Ethernet dock by address, or find it on this network (SSDP); a password when one was set in Rio Music Manager (kept in the system keychain, since the Karma asks for it at every connection).
- Read the Karma's music (title, artist, album, genre, year, track, length, size, format, bitrate, play count, last played) and its playlists.
- Playback of MP3, FLAC, Ogg Vorbis and WAV straight off the Karma: the native part reads the file in 128 KiB chunks under the Karma's read lock and serves it on loopback as a media stream (plugin spec §5.3, the first user of `Media`).
- Read-only by construction: the native client refuses to send any command that could change the player, and takes the lock only for reading (SAFE-BOOTLEG-018). The connection lets go of the Karma (lock released, hung up) after 15 idle seconds, and at once when the plugin is turned off.
- A simulated Karma (`cargo run --example sim -- <files>`) for tests and the desktop self-test.
