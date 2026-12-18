# Changelog: CD (history)

This was the changelog of the CD plugin. CD is part of the app now (2026-12-17, plugin spec §0): from here on its changes go in the app's [CHANGELOG.md](../../../CHANGELOG.md), and this file is kept as history. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Ripping no longer overwrites another disc's or track's files, a verified copy with a worse one, or an existing `cover.jpg`; a numbered copy is made. Files ripped by earlier builds carry no disc id, so ripping them again also makes a numbered copy.
- Titles containing a dot are no longer cut short; very long non-Latin titles no longer fail the rip.
- Removing the disc stops the rip instead of writing silence. Drives holding a disc should now be detected on macOS (not yet checked on hardware).
- The MusicBrainz disc id and AccurateRip result are written into tags.
- Damage AccurateRip cannot check is not reported as verified; verified audio is never filled over.
- A crashed rip no longer blocks later ones; the track selection is kept; a late lookup no longer names the wrong disc.
### Changed
- The rip log and the status marks take their colors from the app’s theme, so they stay readable in a light theme.

## [0.1.0] - 2026-11-26
### Added
- Secure ripping on macOS (experimental): every sector read until two reads agree, with the drive cache flushed in between, and slowed down for sectors that won't settle.
- AccurateRip verification, with the read offset from AccurateRip's drive list. MusicBrainz tags and cover art.
- FLAC (decoded back and compared before it is kept), WAV and AIFF. Cue sheet, playlist, and a log in text and JSON.
- Damaged discs: what can't be read is filled in and flagged as defects in the library.
- Check drive. A simulator backend for tests.
