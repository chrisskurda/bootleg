# Changelog: iPod plugin

All notable changes to this plugin. It is versioned on its own, apart from the app ([docs/UPDATES.md](../../docs/UPDATES.md)). Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Import from a click-wheel iPod**, or from a folder holding a copy of one. Every track that isn't copy-protected is copied into your library, named like a CD rip. Each copy is read back and checked before it takes its name, and no existing file is ever replaced.
- **What comes along:**
  - the rating, but only where the track has none in bootleg yet;
  - play counts, skips, last played and date added, kept per source so a second import doesn't count twice;
  - where the track came from (provenance and the tag `imported:ipod`).
- **What stays behind is counted, with the reason:** copy-protected purchases and Audible books, videos, tracks with no file, and tracks already in your library (same artist, album, title and length; skipped by default).
- **Nothing on the iPod is ever written.** If the iPod stops answering partway (unplugged or reset), the import stops, keeps what it copied, and says how many tracks were not tried.
- iPod nano 5th generation and later, and iPhone or iPod touch libraries, are recognized and refused with a reason.
- **On a Mac, other apps can't eject the iPod during an import.** Finder's iPod agent tries to, about 20 seconds after an iPod is plugged in.
