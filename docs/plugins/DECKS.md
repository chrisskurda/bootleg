# Decks: playback panels modeled on pro hardware

Status: **phases 1 and 2 built, unreleased** (2026-12-12): the CD deck on Now playing for any track, with speed and key lock in the player, then cues and the broadcast functions. The rest is design. The owner's decisions are at the end. A clickable mockup of the CD deck and a Record deck was shared with the owner on 2026-12-12. It is not in this repository.

## The idea
- **A deck is a playback interface for the whole app** (owner, 2026-12-12: "ripping to archive and tuning playback to your own taste are different things"). It is a front panel over the main player, chosen on Now playing, and works for any track: files, servers, and later a disc in the drive.
- **Each deck is modeled on a professional machine of its kind.** The model is how that machine works: its features, its controls and its display. Its faceplate is not copied. Decks wear bootleg's own themes and never use another maker's name, logo or industrial design, the same rule as for themes ([THEMES.md](../THEMES.md)).
- **Capture stays archival** (owner, 2026-12-12: "if we are ripping we are interested in the cleanest to original archival, but playback is where these controls come into play"):
  - The Rip page and the Record page aim for the copy closest to the original. No deck control reaches them.
  - Playback is where the controls live: speed, key lock, cues, loops, review, jog.
- **Which decks:** the CD deck first. A turntable and a reel-to-reel deck are later playback panels. The Record page gets no turntable or tape panel: it stays a transfer station (see "Capture" below).

## Reference machines for the CD deck
Facts come from the makers' manuals and guides ([Studer D730/D731 operating instructions](https://archive.org/details/manual_D730_OM_STUDER_EN_DE), [BC-1 user guide](https://teenage.engineering/guides/bc-1)) and from published descriptions of the SL-P1200.

| Machine | What it is | What the deck takes from it |
|---|---|---|
| Studer D730 | 1990s broadcast player | **Cues:** three start/stop cue pairs per disc, remembered for about 120 discs, and LAST CUE. **Review:** START-REVIEW, REVIEW-END (the last 7 s before the stop cue, 3 s more for each press) and MID-REVIEW. **Automatic:** AUTO CUE finds where the music starts or ends; AUTO PAUSE stops at the stop cue or the track end; an end-of-music signal comes 15 s before. **Modes:** loop between the cues, cue sequences, intro mode. **Speed and search:** varispeed ±10% in 0.2% steps; a cue wheel in DIAL mode (1 s a turn when paused, 30–120 s when playing) or SHUTTLE mode (fine within ±90°, then search up to 400×). **Display and keypad:** keypad entry of track, index and MM:SS:FF; elapsed, remaining, time to the stop cue, and disc time; EMPHASIS and CD QUALITY lights. **Remote:** fader start, RS-232 and a parallel remote. |
| Technics SL-P1200 | 1986 broadcast and DJ player with a large search dial | **Search dial:** cueing sound, two speeds (1 s a turn slow, 30 s fast) in 1/10 s steps. **Speed:** pitch ±8% with an on/off key. **Cueing:** auto cue to the first sound. **Program and repeat:** a program of up to 20 tracks; repeat disc, track or program; music scan. **Direct access:** time recall and index search; a 10-key pad for track, time or index. **Display:** elapsed and remaining time, for the track and for the disc. |
| Teenage Engineering EP/BC-1 | 2026 portable player | The **layout**: one LED line with track, index and time, 2 × 9-bar level meters. **Speed:** varispeed 50–150% with time stretch. **Cues:** three cue keys (press to set or jump, hold to clear; remembered for 40 discs). **Search and keypad:** a jog stick that scrubs at 2×, 4× and 8×; a keypad with *time*, *enter* and *cancel*; repeat one or all. **Tempo:** BPM with a confidence reading, and tap tempo. **Remote:** MIDI CC for the transport. |

## What phase 1 built (2026-12-12)
- **Where:** Now playing has a *Panel* switch, Standard or CD deck, kept in the settings. The deck sits above the usual Now playing page. Code: `src/lib/deck.js` (the pure parts, `tests/deck.test.mjs`) and `src/lib/deck-ui.js`; speed and key lock in `src/lib/player.js` (`tests/mixer.test.mjs`); end to end in `tests/app.test.mjs`.
- **Display:**
  - a grid of 20 track cells: the page of the queue the current track is on
  - track, index and time to the frame (75 a second); the index shows 01 until a disc can report indexes (phase 4)
  - elapsed, remaining, or total remaining to the end of the queue; *Disc time* counts across the whole queue, as a CD player counts across the disc
  - the end-of-music warning: the time flashes in the last 15 s of a track
  - status legends (play, pause, search, random, repeat), a message line, and the speed with its range
  - level meters, left and right, in dBFS with peak hold. They read the player's mix before the volume, so a mono file shows on both sides.
  - four display colors (amber, red, green, blue). The display glass is the theme's stage color, which is dark in every theme.
- **Transport:** play/pause; stop (pressed again: back to track 1, stopped); previous and next; search held down at 8× (a click, or the keyboard, jumps 5 s).
- **Keypad:** a track number, then *Time* for minutes, seconds and frames, then *Enter*. *Clear* starts over. A track that isn't in the queue, or a time past the track's end, is refused on the display.
- **Jog:** DIAL moves 1 s or 30 s a turn; SHUTTLE searches faster the further it is turned (up to 32×). The mouse wheel and the arrow keys move one frame, Shift with an arrow one second. It is silent while it moves: sound comes in phase 3.
- **Varispeed:** ranges ±8% (the default, owner 2026-12-12), ±10%, ±16% and wide 50–150%; *Key lock*; *Reset to 0*. The speed holds for every track until it is reset, and is not kept across launches. Key lock is kept. While the speed is not normal, the bottom bar shows it ("+3.4% lock"); clicking it resets.
- **Limits, by design:**
  - DJ mode turns the deck speed off: each DJ deck has its own tempo.
  - A stem set plays at normal speed: the stem engine has no rate yet.
  - With key lock on away from normal speed, the track plays from the audio element, because only it can keep the pitch. So gapless and crossfade are off while that lasts; they come back at normal speed or with key lock off.
- **Not tested here:** how well `preservesPitch` sounds in WKWebView and WebKitGTK (the tests run in Chrome).

## What phase 2 built (2026-12-12)
- **Cues:** three cue keys per track. An empty key sets a start cue where the track is; a set key goes there (playing on if it was playing). *Edit stop*, then a cue key, sets that cue's stop. Holding a key (or Shift-click) clears it. The display shows the three cues and the one in use.
- **Kept as notes:** each cue is a timeline note of kind `cue` with a `slot` (1 to 3), `at` the start and `to` the stop (an addition to `bootleg-notes` v1, described in `src/lib/notes.js`). So cues show on the timeline and under the seek bar, sync and export with the other notes, and two computers' cues merge like any note: the newest note of a slot counts.
- **Last cue:** back to where play last started (the play key, a cue, the keypad), paused.
- **Cue play:**
  - *Loop* plays the cue in use from its start to its stop, round and round.
  - *Auto pause* pauses at the cue's stop and, through the player, at the end of each track with the next one cued, paused. Nothing is prepared to follow while it is on, so there is no gapless or crossfade. It only works while the deck is the Now playing panel.
  - *Auto cue* moves a new start cue to the first sound and a new stop cue to where the sound ends, at a level that can be set (−60 to −36 dBFS, −48 by default). The track is read once into a peak per CD frame, so a cue lands on a frame.
  - *Review start* plays 3 s from the start cue; *Review end* plays the last 7 s before the stop cue (3 s more for each press). Both then go back to the start cue, paused.
  - *Intro scan* plays the first 10 s of each track in turn, once round the queue; *Play* keeps the track you hear.
- **Display:** *To cue* counts down to the stop cue, and the end-of-music flash comes 15 s before the stop cue while it is ahead.
- **Precision:** loops, stops and reviews are checked every 40 ms, so they land within about 40 ms of the cue (more at high speed). Loops exact to the sample need the audio window of phase 3.
- **Not built:** mid review (its exact behavior on the Studer is still to be read in the manual); cue sequences; keyboard keys for the cues (phase 5).

## The disc: following the album or playlist (owner feedback, 2026-12-12; built)
The owner: "have the readouts and controls follow either the album or playlist so track numbers and timers are correct". So the deck's disc, what it counts across and moves through, is the album or playlist being played, not the queue.
- **Follow** (a key on the deck, kept in the settings): *auto* (the default) follows the playlist playback came from, else the track's album; *album*, *playlist* and *queue* choose one. When there is none to follow (a stem set, a track without an album, a playlist that does not hold the track), the deck follows the queue.
- **An album counts one disc**, as a CD player does: on an album with disc numbers, the disc the track is on.
- **Readouts:** the track number is the album's track number (from the tags; a playlist's is the place in it), the grid shows the disc's tracks, and disc time, total remaining and the line under the grid (ALBUM, PLAYLIST or QUEUE, elapsed / total) count across the disc.
- **A length nobody knows yet** shows dashes, not a wrong time. The deck learns a track's length when it plays, for tracks whose tags do not give one (an MP3 without a length header, for one).
- **Keys:** previous and next, stop pressed twice, the keypad (on an album it takes the track number), intro scan and a click on the grid move through the disc. When the disc is the queue, previous and next are the player's own, so shuffle and repeat work as always.
- **A track the queue does not hold** is brought in the way *Play* works in Settings → Playing: by default the album or playlist becomes the queue; when you build the queue yourself, the track goes in after the current one and the rest of the queue is kept.
- **Where playback came from:** the player remembers a playlist played from the Playlists list (`player.from`). It is not kept across a restart; after one, the deck follows the album until the playlist is played again.

## CD deck: feature map
*Player* means bootleg's main player; *deck* means `deck-ui.js`; *drive* means native reads from a disc; *notes* means the notes store.

| # | Feature | From | How bootleg does it | Phase |
|---|---|---|---|---|
| 1 | Transport, keypad, display modes, track grid, level meters | all | deck over the player | 1, built |
| 2 | Varispeed ranges and reset | Technics, Studer, BC-1 | `setSpeed` in the player: `playbackRate` on the media element, the rate of the buffer decks | 1, built |
| 3 | Key lock: time stretch keeps the pitch | BC-1 | `setKeyLock`: `preservesPitch` on the media element | 1, built |
| 4 | Repeat one or all, random; a program is the queue | Technics, BC-1 | player | 1, built |
| 5 | Jog DIAL and SHUTTLE, silent | Studer, Technics, BC-1 | deck | 1, built |
| 6 | **Cues:** three per track, each a start with an optional stop. Press an empty key to set it and a set key to jump; hold to clear. *Edit stop* sets a stop. LAST CUE. Remaining time to the stop cue. | Studer pairs, BC-1 keys | timeline notes of kind `cue` with a `slot` on the track (an addition to `bootleg-notes` v1), so they show on the timeline, sync and export with the other notes. On a disc: kept on `cd:<disc id>/<track>` and moved to the files when it is ripped (CD.md, Provides) | 2, built |
| 7 | Auto cue: a new start cue snaps to the first sound and a new stop cue to the last; the threshold can be set | Studer, Technics | a peak per CD frame of the decoded track | 2, built |
| 8 | Auto pause at the stop cue or the end of the track (single play) | Studer | deck; `setAutoPause` in the player | 2, built |
| 9 | Loop from the stop cue back to the start cue | Studer | deck | 2, built |
| 10 | Review start (3 s from the start cue), review end (the last 7 s before the stop, 3 s more for each press), mid review | Studer | deck | 2, built; mid review not yet |
| 11 | Intro scan: the first seconds of each track | Technics (music scan), Studer (intro mode) | deck | 2, built |
| 12 | Jog and search with sound | Studer, Technics, BC-1 | a short window of decoded audio around the position (about ±2 s) through its own buffer source into the player's bus | 3 |
| 13 | Instant start from a cue | Studer | the audio at each cue decoded ahead | 3 |
| 14 | **A disc as a source:** play the disc in the drive, track after track; eject | all | see "Playing a disc" | 4 |
| 15 | Secure playback and a quality light: re-reads and unreadable stretches show on the display | goes beyond Studer's CD QUALITY light | drive (raw reads only) | 4 |
| 16 | EMPH light from the track's flag, and de-emphasis (50/15 µs) at playback | Studer | the player's insert chain; see "Pre-emphasis" | 4 |
| 17 | Index, pregap and hidden track one audio from the Q subchannel | Studer, Technics (index search) | drive (raw reads only) | 4 |
| 18 | The deck switches itself to the CD deck when a disc plays | | deck | 4 |
| 19 | Remotes: the keyboard, MIDI CC (BC-1's map: 23 play, 24 stop, 25 next, 26 previous), the 6-key and knob control pad (the knob is the jog), the Car Thing | stand in for fader start and RS-232 | deck | 5 |
| 20 | BPM with a confidence reading, and tap tempo | BC-1 | the DJ panel's tempo analysis | later |
| 21 | Cue sequences | Studer | deck | later |

**Not taken:**
- Fader-start voltage inputs and word clock: bootleg has no such hardware, so the remotes stand in.
- The monitor speaker's compressor.
- The sync clock output: it would need an output device.
- CD-R skip areas: maybe later.
- Recording what the deck plays (the BC-1's "record the playing track"): *Rip this track* hands the disc to the secure ripper instead.

## Pre-emphasis (owner, 2026-12-12: decided)
- **The rip stays as pressed.** A pre-emphasized disc is ripped pre-emphasized, and its cue sheet carries `FLAGS PRE` (already done).
- **The rip also gets a tag** saying the audio is pre-emphasized. The tag's name is chosen when it is built, after checking what other rippers write. The audio is not touched.
- **Playback applies de-emphasis by default** to a track with that tag, and to a disc track with the flag, the way every CD player does when the flag is set. A setting turns it off, for anyone who wants to hear the files as pressed.

## Playing a disc (phase 4)
The disc becomes a transient source in the main player, and the CD deck is its front panel. EQ profiles, outputs, the visualizer, play history, scrobbling, the Car Thing and the pod remotes keep working, as they do for any track.

**Two routes to the audio:**
1. **macOS, first: the mounted disc.** macOS mounts an audio CD as a volume with one AIFF file per track (`1 Audio Track.aiff`). bootleg Composer already reads discs this way, and the owner's test with an external drive worked there (2026-12-12). bootleg can play those files like local files, with no new native code. They are not offset-corrected or checked for read errors. That is fine for listening, and why ripping never uses them.
2. **Raw reads, then: the CD plugin's secure reading engine.** It gives what the mount can't: the quality light, indexes and pregaps, the emphasis flag per track, hidden track one audio. It is also the only route on Linux and Windows. These reads (`DKIOCCDREAD` on macOS) are still unverified on a real drive (CD.md, hardware log).

**Native side for the raw route (the CD plugin):**
- A `CdTrack` media source (plugin spec §5.3 `Media`) answers `read_at` with a WAV header followed by offset-corrected PCM, mapping bytes to sectors. A read-ahead cache of a few seconds sits in front of the drive. With secure playback on, the cache is filled with verified sectors.
- The drive is held at a quiet speed (`set_speed`, 4× by default).
- Playback and ripping never run at once: the existing `busy` lock covers both.
- New commands: `stream(drive, track)`, `window(drive, lba, frames)` for search with sound, `eject(drive)`, and `quality` for re-reads and unreadable sectors.

**Core gaps for the raw route** (listed as not implemented in [PLUGIN-SPEC.md](../PLUGIN-SPEC.md)): `Media` and `api.media.url`; `api.sources.attach` (the disc as a transient connection, tracks keyed `cd:<disc id>/<track>`); `api.native.on` for insert, eject and quality events (until then the deck polls). `api.player.setRate` and `setKeepPitch` for plugins can now map onto `setSpeed` and `setKeyLock`.

**Unknowns:** seek latency from a spinning disc, which read-ahead at the cue points should hide; how macOS handles the mounted volume while raw reads run.

## Capture: the Rip and Record pages stay archival
- **Rip:** secure reading, the read offset, AccurateRip (CTDB planned), FLAC that is decoded and compared before it is kept, salvage, defects in the library, and the pre-emphasis tag above. No deck control changes a rip. Only annotations move from a deck into a rip: cue points become timeline notes on the ripped files.
- **Record** (turntables, tape, any analog input): bootleg can't drive the machine, so the page runs the recording, the way a pro transfer station does. No turntable or tape panel.
  - Keys: *Record* (it can start on signal), *Pause*, *Finish side*, *Mark track* and *Undo mark*.
  - A real-time counter and peak meters with a clip count (built).
  - Automatic modes: start on signal, stop at the run-out (silence for N seconds), mark at the quiet gaps (the analyzer is built).
  - Provenance: the speed (33⅓, 45 or 78; many 78s were not cut with the RIAA curve, so it asks about the curve); for tape the tape type (I, II or IV) and noise reduction (Dolby B, C or none); the deck's name.
  - An editor after the side, in the style of Audacity: select, split here, join, trim, fade in and out, a preview of click removal on a selection, play and loop the selection, zoom. Edits are a list applied when saving; the recording itself is never changed.
  - The flat transfer is kept as recorded: 32-bit float at the input's own rate. Proposal: offer to save it as an archival master (24-bit FLAC) beside the tracks, with its provenance. Click removal and edits go into the library copies only.

## Later playback decks: turntable and reel-to-reel
Panels for any track, like the CD deck, for listening the way those machines are played: a turntable's platter speeds (33⅓, 45, 78), pitch fader and start and stop time; a reel-to-reel's tape speeds, counter and spooling. Reference machines are not chosen yet (owner, 2026-12-12).

## Phases
1. **The CD deck for any track, with speed and key lock in the player.** Built 2026-12-12, unreleased.
2. **Cues and broadcast functions:** three cues per track kept as notes of kind `cue`, auto cue, auto pause, loop, review, the time to the stop cue, intro scan. Built 2026-12-12, unreleased (mid review not yet).
3. **Sound while cueing:** jog and search with sound, instant start.
4. **A disc as a source:** macOS through the mounted disc first, then raw secure reads with the quality light, indexes and pregaps, the EMPH light, de-emphasis, the rip tag, and the automatic switch to the CD deck.
5. **Remotes:** the keyboard, MIDI, the control pad and the Car Thing.
6. **More:** the turntable and reel-to-reel playback decks; on the Record page, live marks, automatic start and stop, the editor and the archival master.

Each phase is tested against generated fixtures and the simulator backends. Nothing that touches a drive is called supported before it has a row in the hardware log (spec §7).

## Owner decisions (2026-12-12)
1. **The deck is a front panel over the main player**, not a standalone engine.
2. **The look in the mockup is approved.**
3. **Varispeed starts at ±8%.**
4. **Pre-emphasis:** rips keep the audio as pressed and carry a tag; playback applies de-emphasis by default, with a switch to turn it off ("good call on emphasis").
5. **Decks are playback interfaces for the whole app; Rip and Record stay archival.** Turntable and reel-to-reel become later playback panels ("I like your proposals … proceed as proposed").
6. **The deck follows the album or playlist being played**, so track numbers and times are right (owner feedback, 2026-12-12). The agent chose: *auto* by default, one disc of a multi-disc album, dashes for unknown lengths, and bringing a missing track in the way Settings → Playing says.
