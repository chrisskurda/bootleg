# Changelog: iTunes shared library plugin (DAAP)

All notable changes to this plugin. It is versioned on its own, apart from the app ([docs/UPDATES.md](../../docs/UPDATES.md)). Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-14
### Added
- Connect to a DAAP share by address, or pick one found on this network (Bonjour); a password when the share asks for one (kept in the system keychain, since every login sends it).
- The validation that iTunes 4.2 to 6.x check on every request (our own implementation of the published algorithm), so their shares can be read. iTunes 7 and later refuse other software (403), and bootleg says so.
- Read the share's music (title, artist, album artist, album, genre, year, track, disc, length, size, format, bitrate, rating) and its playlists (read-only). Protected purchases (`.m4p`) and videos are left out, since they can't play here.
- Playback through the desktop app's loopback proxy, which sends each request's validation headers; an expired session logs in again by itself.
