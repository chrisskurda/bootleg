# Performances: live and studio recordings

*Desktop built 2026-11-27 (slices 1–5, unreleased); mobile capture next.* Code: `src/lib/performances.js` (formats, rules, grouping), `src/lib/perf-media.js` (BWF/iXML, MP4/MOV, JPEG EXIF), the library (`library.js`: filesets found while scanning), `src/lib/shows-ui.js` (the Shows page), `src-tauri/src/perf.rs` (writing and copying inside folders you picked). Tests: `tests/performances.test.mjs`, the Shows section of `tests/app.test.mjs`, and a Shows step in `scripts/selftest.sh`. Amateur recordings of live shows and studio sessions: audio and video, with the setlist, where and when, who recorded it and how, photos, and the story of the night. Captured on a phone or imported on the desktop.

**Principle: use what the live-recording community already does, add to it, and help share where people already are.** Tapers and traders have kept show recordings in the same shape for decades (etree, the Internet Archive's Live Music Archive, trading sites). bootleg reads and writes that shape as is; everything bootleg adds goes in a sidecar file the community's tools ignore. A show organized in bootleg is ready to share without conversion, and a fileset downloaded from the LMA or a trading site imports with its information intact.

## The unit: an etree fileset
One folder per **source** (recording) of a show, named by the etree naming standards ([etree wiki: Naming Standards](http://wiki.etree.org/index.php?page=NamingStandards)):

```
ph2000-04-20.aud.flac16/          band abbreviation + yyyy-mm-dd (+ source tag) + format
  ph2000-04-20.txt                the info file: the show's "ID card"
  ph2000-04-20d1t01.flac          disc + two-digit track
  ph2000-04-20d1t02.flac
  ph2000-04-20.ffp.txt            FLAC fingerprints (metaflac --show-md5sum)
  ph2000-04-20.md5                optional: whole-file checksums
  bootleg.json                    bootleg's additions (below); ignored by everyone else
  photos/  video/  artwork/       optional, bootleg's; left out of an LMA upload
```

- **Several sources of one show** (audience, soundboard, matrix, a second taper) stay separate folders, as the LMA allows; bootleg groups them as one performance by artist + date + venue (and MusicBrainz event ID when known).
- **The band abbreviation** comes from etree's band list when the artist has one; otherwise bootleg derives one and lets you change it.
- **Formats:** lossless audio stays FLAC (16 or 24 bit) per the LMA rules (FLAC, Apple Lossless or SHN from lossless sources). A phone's AAC/MP3 recording is kept as is, but marked lossy and never offered for an LMA upload.

### The info file
Plain text, the community's own record ([etree wiki: Seeding Guidelines](http://wiki.etree.org/index.php?page=SeedingGuidelines), [LMA FAQ](https://help.archive.org/help/live-music-archive-etree-org/)). Roughly in this order:
1. Band, date, venue, city.
2. **Source**: the equipment chain. Written in the usual shorthand, e.g. `Source: Schoeps MK4 > KC5 > CMC6 > Sound Devices MixPre-6 (24/48)`.
3. **Lineage**: the transfer chain to FLAC, e.g. `Lineage: SD card > WAV > bootleg 0.9 (tracking, fades) > FLAC 8`.
4. **Taper** and **transfer** credits (or anonymous).
5. **Setlist** with disc/track numbers and timings; `?` for unknown titles; set breaks and encores marked.
6. Notes: flaws, splices, patches. Not a repeat of the fields above (the LMA asks for that).
7. Optional: the checksums pasted at the end (common on trading sites).

bootleg **parses** these files tolerantly (they are hand-written: field names vary, setlists come numbered, as `d1t01`, or as plain lines) and **writes** them, keeping any text it doesn't understand. Editing a show in bootleg updates its info file, so the folder stays useful outside bootleg.

### Checksums
- **ffp** (FLAC fingerprint: the audio data's MD5 stored in each FLAC) identifies the audio regardless of tags or names; traders use it to compare filesets. **md5** covers the whole files; **st5** is shntool's audio-only MD5 ([etree wiki: FlacFingerprint](https://wiki.etree.org/?page=FlacFingerprint)).
- On import bootleg checks whichever is present and reports mismatches (as defects, like the CD plugin's); on export it writes ffp (and md5 if asked).
- The ffp also ties bootleg's notes to a recording: same audio, same notes, whatever the files are called.

## What bootleg adds: `bootleg.json`
```jsonc
{
  "format": "bootleg-performance", "version": 1,
  "id": "…",                                   // stable across moves and renames
  "kind": "live",                              // live | studio | rehearsal | session
  "event": { "musicbrainz": "<event MBID>", "setlistfm": "<url>", "archive": "<LMA identifier>", "etree": "<db.etree.org show id>" },
  "place": { "name": "…", "city": "…", "musicbrainz": "<place MBID>",
             "geo": { "lat": 0, "lon": 0, "accuracy_m": 30 } },   // private by default (below)
  "start": "2026-11-27T20:15:00-06:00", "end": "…",
  "performers": [{ "name": "…", "musicbrainz": "<artist MBID>", "role": "main" }],
  "source": { "tag": "aud", "devices": ["…"], "position": "FOH, 10 ft left of the board", "taper": "…" },
  "lineage": [{ "step": "transcode", "tool": "bootleg 0.9", "detail": "FLAC 8" }],   // written by bootleg as it works
  "align": { "offset_s": 0.0, "against": "<other source id>" },   // lining up sources and video angles
  "setlist": [{ "set": 1, "title": "…", "work": "<work MBID>", "file": "ph2000-04-20d1t01.flac", "from_s": 0, "to_s": 312 }],
  "narrative": [{ "at": "2026-11-27T21:40:00-06:00", "author": "…", "text": "…" }],
  "media": [{ "file": "photos/IMG_0412.jpg", "kind": "photo", "taken": "…", "caption": "…" }],
  "rights": { "policy": "trade-friendly", "checked": "2026-11-27", "basis": "LMA collection exists" }
}
```
- **Notes on the timeline** use the existing annotations (`src/lib/notes.js`): a performance's tracks get their provenance (kind, date, device, venue, source) filled from it; timeline notes stay per track.
- **Wall-clock notes** from a phone ("21:40 — they brought the opener back out") are mapped onto track positions from each recording's start time.
- **Lineage written by bootleg**: bootleg knows every step it applied (tracking, fades, transcode, normalization), so it writes that part of the lineage exactly, which is what traders look for.

## Reading what the files already carry
- **Field recorders** (Zoom, Tascam, Sound Devices): BWF `bext` (origination date and time, timecode reference, device) and iXML (scene, take, notes, track names) fill the start time and the Source line's recorder.
- **Phone audio and video** (MP4/MOV): creation time, device model and, when allowed, location.
- **Photos**: EXIF/XMP capture time, camera and GPS.
- **Folder and file names** in etree form give band, date and track order; an existing info file gives everything else.
- **Grouping on import**: files whose capture times fall in one evening and within a short distance become one proposed performance (one source per device), with the date and place filled in, for you to correct.

## Looking things up (filling in, not copying)
- **MusicBrainz** ([Event](https://musicbrainz.org/doc/Event)): events with performers, the place, and a setlist; places with coordinates. Its setlist syntax (`@ artist`, `* song`, `# comment`, links as `[MBID|name]`, [doc](https://musicbrainz.org/doc/Event/Setlist)) maps one-to-one onto bootleg's setlist. Recordings link to events with *recorded at* / *video shot at* ([relationships](https://musicbrainz.org/relationships/event-recording)). Setlist text is supplementary data, not CC0 core data (a dataset built from the dump says it is under a non-commercial licence; check MusicBrainz's data licence page before relying on that); fine for a personal library, so cite it.
- **setlist.fm**: the API is read-only, free only for non-commercial use, and its terms forbid keeping copies beyond short caching ([terms](https://www.setlist.fm/help/terms)). So bootleg shows a setlist.fm setlist on request (with the required link back) and lets you **write your own** from it; it never stores theirs.
- **Venue suggestions** come from MusicBrainz place search by name and city; turning raw coordinates into a venue is opt-in (it sends them to a lookup service).

## Sharing where people already are
- **Live Music Archive** (archive.org, `etree` collection): *Prepare for the LMA* builds an upload-ready fileset (lossless only, etree names, two-digit tracks, info file, ffp) and fills the uploader's fields: description = setlist, source, lineage, taper, venue, coverage (city, state), date ([upload guide](https://archive.org/cors/lmaupload/lmaupload.html)). Venue, setlist and source are required ("unknown" when not known); no HTML in source or lineage. Offered only when the artist has an LMA collection (their rights section allows it). **Taper's Section** for artists without one: a Community Audio item with the subject `taperssection`, creator = the artist, date = the show date ([guide](https://ia801607.us.archive.org/29/items/lmaupload/tsupload.pdf)). First version prepares the files and fields for the official uploader; uploading with your own archive.org keys (kept in the secrets store) comes later.
- **MusicBrainz**: add the event (performers, place, date, setlist) and link your recordings with *recorded at*. bootleg prepares the setlist in MusicBrainz syntax and the event's fields to paste or open in the editor; edits stay yours, under your account.
- **setlist.fm**: no write API, so a link out and the setlist ready to copy.
- **Trading sites and etree trackers**: the folder already is a standard fileset; bootleg makes nothing extra.
- **Video**: the LMA is audio-only; video goes to archive.org Community Video or a video site, by hand at first. Alignment and angles stay in `bootleg.json`.
- **Rights first**: *Share* shows the artist's taping and trading policy when known (etree: everything circulated must be trade-friendly; the LMA hosts only artists that allowed it), refuses lossy files for the LMA, and never offers sharing for anything marked as commercially released.

## Privacy: personal or shareable, per item
- **Every item has its own mark**, switched with one click on the show's page: each photo and video (*Personal* / *Shareable*, plus *All shareable* / *All personal*), each story entry, and the recording itself. Media start **personal** (Import can mark a show's photos and video shareable up front); story entries and the recording start shareable. The marks live in `bootleg.json` (`media[].share`, `narrative[].private`, `share.recording`).
- **The pack** (*Share… → Make the pack…*) holds the audio, the info file, ffp checksums, the shareable photos (`photos/`) and video (`video/`), and a `bootleg.json` with only what is shareable. A personal recording is never packed (nor offered to the LMA). Video is for archive.org Community Video or trading; the LMA uploader takes audio.
- **Location** (the place's coordinates, and what photos and video carry inside them) stays out unless *Include the location when sharing* is on. The copies in a pack have it **blanked inside the files**: JPEG GPS directories and MP4/MOV/M4A location atoms are zeroed in the copy (the files stay valid and keep their date and camera; the originals are untouched). Formats bootleg can't clean yet (HEIC, PNG, WebP, MKV, WebM) are left out of the pack while location is private, and the pack says so.
- Coordinates and personal items stay in `bootleg.json` on your own storage. The info file never carries coordinates; venue and city are enough for the community.

## Where it comes in
- **Desktop** (the editor): *Import a performance…* takes a folder (an existing fileset, or a recorder's card) or dropped files; grouping and fields as above; the Performances view lists shows by date, artist and venue, with sources, setlist, media and the story.
- **Mobile** (with the mobile profile): capture at the show: record or pick recordings, photos, wall-clock notes, and the place (with permission). It goes to an **inbox** that reaches the desktop or server through the planned network sync transport (the one Android players and handhelds without Samba need) as a new outbox event; large video goes straight to the server/NAS storage. Until then, files arrive any way (AirDrop, a synced folder, a photo export) and the desktop import reads their metadata.
- **bootleg-pod** shows a performance's setlist and story with its tracks; synced like notes.

## Slices
Built: 1–5 on the desktop (the Shows page, Edit, Share, MusicBrainz, Import a show…, Check files). Not yet: 6 (mobile capture, the inbox, archive.org upload with your keys); converting WAV to FLAC for an upload (the check says so); HEIC photos' metadata (JPEG only); lining up sources by their audio.

1. **Reader** (`src/lib/performances.js`, tested in Node): etree folder and file names, the info file (tolerant parse, round-trip write), ffp/md5/st5 checks; a fileset imports as one show with its tracks in setlist order and provenance filled. Fixtures: made-up filesets in the common shapes (LMA download, trading-site seed, hand-made).
2. **`bootleg.json`** and the Performances view: narrative, media, place, MusicBrainz IDs, several sources per show.
3. **Recorder and phone metadata** (BWF/iXML, MP4, EXIF) and grouping on import.
4. **Export**: etree names, info file, ffp, *Prepare for the LMA* / Taper's Section, MusicBrainz setlist text.
5. **Lookups**: MusicBrainz events, places, setlists; setlist.fm on request.
6. **Mobile capture** and the inbox; archive.org upload with your keys.

## Open
- Whether to keep a copy of etree's band abbreviation list in bootleg (offline) or look it up.
- Video angles of one show: one performance with several video sources and offsets (as planned above), or separate items linked by event.
- The db.etree.org show id (shnid) as an identifier: still in common use on trading sites; confirm its current state before relying on it.
