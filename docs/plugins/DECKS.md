# Decks: playback and capture panels modeled on pro hardware

Status: **draft, nothing built** (2026-12-12). Owner answers of the same day are at the end: front panel, the mockup look, and ±8% are decided; whether decks are playback-only interfaces is open. A clickable mockup of the CD deck and the Record deck was shared with the owner on 2026-12-12. It is not in this repository.

## The idea
- **Each capture kind gets a deck** modeled on a professional machine of the same kind. The model is how that machine works: its features, its controls and its display. Its faceplate is not copied. Decks wear bootleg's own themes and never use another maker's name, logo or industrial design, the same rule as for themes ([THEMES.md](../THEMES.md)).
- **Two jobs, kept apart** (owner, 2026-12-12: "if we are ripping we are interested in the cleanest to original archival, but playback is where these controls come into play"):
  - **Ripping and capture are archival.** They aim for the copy closest to the original, and no deck control reaches them.
  - **Playback is where the controls live:** speed, key lock, cues, loops, review, jog.
- **What bootleg can control decides how a deck works:**
  - A **CD** is driven by bootleg, so the deck's keys run the drive.
  - A **turntable or tape deck** can't be driven, so the deck's keys run the recording. An editor in the style of Audacity then works on what was recorded.

## Reference machines for the CD deck
Facts come from the makers' manuals and guides ([Studer D730/D731 operating instructions](https://archive.org/details/manual_D730_OM_STUDER_EN_DE), [BC-1 user guide](https://teenage.engineering/guides/bc-1)) and from published descriptions of the SL-P1200.

| Machine | What it is | What the deck takes from it |
|---|---|---|
| Studer D730 | 1990s broadcast player | **Cues:** three start/stop cue pairs per disc, remembered for about 120 discs, and LAST CUE. **Review:** START-REVIEW, REVIEW-END (the last 7 s before the stop cue, 3 s more for each press) and MID-REVIEW. **Automatic:** AUTO CUE finds where the music starts or ends; AUTO PAUSE stops at the stop cue or the track end; an end-of-music signal comes 15 s before. **Modes:** loop between the cues, cue sequences, intro mode. **Speed and search:** varispeed ±10% in 0.2% steps; a cue wheel in DIAL mode (1 s a turn when paused, 30–120 s when playing) or SHUTTLE mode (fine within ±90°, then search up to 400×). **Display and keypad:** keypad entry of track, index and MM:SS:FF; elapsed, remaining, time to the stop cue, and disc time; EMPHASIS and CD QUALITY lights. **Remote:** fader start, RS-232 and a parallel remote. |
| Technics SL-P1200 | 1986 broadcast and DJ player with a large search dial | **Search dial:** cueing sound, two speeds (1 s a turn slow, 30 s fast) in 1/10 s steps. **Speed:** pitch ±8% with an on/off key. **Cueing:** auto cue to the first sound. **Program and repeat:** a program of up to 20 tracks; repeat disc, track or program; music scan. **Direct access:** time recall and index search; a 10-key pad for track, time or index. **Display:** elapsed and remaining time, for the track and for the disc. |
| Teenage Engineering EP/BC-1 | 2026 portable player | The **layout**: one LED line with track, index and time, 2 × 9-bar level meters. **Speed:** varispeed 50–150% with time stretch. **Cues:** three cue keys (press to set or jump, hold to clear; remembered for 40 discs). **Search and keypad:** a jog stick that scrubs at 2×, 4× and 8×; a keypad with *time*, *enter* and *cancel*; repeat one or all. **Tempo:** BPM with a confidence reading, and tap tempo. **Remote:** MIDI CC for the transport. |

## CD deck: feature map
*Drive* means native reads from the disc. *Deck* means the plugin page. *Player* means bootleg's main player. *Notes* means the notes store.

| # | Feature | From | How bootleg does it | Phase |
|---|---|---|---|---|
| 1 | Play the disc from the drive, track after track | all | each track is a `Media` stream of offset-corrected reads; the main player plays it like a file (drive, player) | 1 |
| 2 | Play/pause, stop (pressed twice: back to track 1), previous/next, search with sound, eject | all | player; eject through DiskArbitration (drive) | 1 |
| 3 | Keypad: track, then minutes, seconds and frames (*Time* moves to the next field), *Enter* plays, *Clear*; what is typed before the TOC has been read is kept | Studer, Technics, BC-1 | deck | 1 |
| 4 | Display: track, index and time to the frame (75 a second); elapsed, remaining, total remaining; disc time; remaining to the stop cue; the time flashes in the last 15 s before a stop; a grid of the disc's tracks | Studer, Technics | deck (the index needs the Q subchannel: phase 4) | 1 |
| 5 | Level meters, left and right, with peak hold, in dBFS | BC-1, broadcast practice | `api.viz.onFrame` levels (deck) | 1 |
| 6 | Varispeed ranges: ±8%, ±10%, ±16%, wide 50–150%; reset to 0 | Technics, Studer, BC-1 | `playbackRate` in the player | 1 |
| 7 | Key lock: time stretch keeps the pitch | BC-1 | `preservesPitch` on the player's media element | 1 |
| 8 | Repeat one or all; a program is the queue | Technics, BC-1 | player | 1 |
| 9 | **Cues:** three per disc, each a start with an optional stop. Press an empty key to set it and a set key to jump; hold to clear. *Edit start / stop* picks which half the keys set. LAST CUE. | Studer pairs, BC-1 keys | deck. The cues are kept in the notes as timeline notes of kind `cue` on `cd:<disc id>/<track>`, so they come back when the disc is inserted again and move to the files when it is ripped (CD.md, Provides) | 2 |
| 10 | Auto cue: a new start cue snaps to the first sound and a new stop cue to the last; the threshold can be set | Studer, Technics | a scan from the drive (drive) | 2 |
| 11 | Auto pause at the stop cue or the end of the track (single play) | Studer | deck | 2 |
| 12 | Loop from the stop cue back to the start cue | Studer | deck | 2 |
| 13 | Review start (3 s from the start cue), review end (the last 7 s before the stop, 3 s more for each press), mid review | Studer | deck | 2 |
| 14 | Intro scan: the first seconds of each track | Technics (music scan), Studer (intro mode) | deck | 2 |
| 15 | Jog: DIAL moves in frames (1 s or 30 s a turn), SHUTTLE searches faster the further it is turned; both with sound | Studer, Technics, BC-1 | a short window of audio held in memory (deck) | 3 |
| 16 | Instant start from a cue | Studer | the audio at each cue preloaded | 3 |
| 17 | Secure playback and a quality light: reads run ahead faster than real time, each sector is read twice and compared (the ripper's engine), C2 is used when the drive's check trusts it; re-reads and unreadable stretches show on the display | goes beyond Studer's CD QUALITY light | drive | 4 |
| 18 | EMPH light from the track's TOC flag, and de-emphasis (50/15 µs) applied at playback | Studer | the player's insert chain | 4 |
| 19 | Index, pregap and hidden track one audio from the Q subchannel | Studer, Technics (index search) | drive | 4 |
| 20 | Remotes: the keyboard, MIDI CC (BC-1's map: 23 play, 24 stop, 25 next, 26 previous), the 6-key and knob control pad (the knob is the jog), the Car Thing | stand in for fader start and RS-232 | deck | 5 |
| 21 | BPM with a confidence reading, and tap tempo | BC-1 | the DJ panel's tempo analysis | later |
| 22 | Cue sequences | Studer | deck | later |

**Not taken:**
- Fader-start voltage inputs and word clock: bootleg has no such hardware, so the remotes stand in.
- The monitor speaker's compressor.
- The sync clock output: it would need an output device.
- CD-R skip areas: maybe later.

## Archival and playback (owner, 2026-12-12)
- **The Rip page stays as it is:** secure reading, the read offset, AccurateRip (CTDB planned), FLAC that is decoded and compared before it is kept, salvage, and defects in the library.
- **No deck control changes a rip:** not the speed, key lock, loop, cues, EQ or de-emphasis.
- **The audio stays as pressed.** A pre-emphasized disc is ripped pre-emphasized, and its cue sheet carries `FLAGS PRE` (already done). Proposal: also write a tag on such a rip, so that library playback can apply de-emphasis the way the deck does.
- **Only annotations move from the deck into a rip.** Cue points become timeline notes on the ripped files.
- **The deck does not record what it plays,** unlike the BC-1's "record the playing track". *Rip this track* hands the disc to the secure ripper.

## How playback reaches the drive
**Recommendation: the disc is a transient source in the main player, and the deck is a front panel over it.** That way EQ profiles, outputs, the visualizer, play history, scrobbling, resume, the Car Thing and the pod remotes all keep working. A deck with its own audio engine would have to redo each of them.

**Native side (the CD plugin):**
- A `CdTrack` media source (plugin spec §5.3 `Media`) answers `read_at` with a WAV header followed by offset-corrected PCM, mapping bytes to sectors. A read-ahead cache of a few seconds sits in front of the drive. With secure playback on, the cache is filled with verified sectors.
- The drive is held at a quiet speed (`set_speed`, 4× by default).
- Playback and ripping never run at once: the existing `busy` lock covers both.
- New commands:
  - `stream(drive, track)`: returns a stream id.
  - `scan(drive, track, from, direction, threshold_db)`: returns a frame (auto cue).
  - `window(drive, lba, frames)`: returns raw PCM through `ipc::Response`, for scrubbing, review and instant start.
  - `eject(drive)`.
  - `quality`, which reports re-reads and unreadable sectors.

**Core gaps to fill first** (all listed as not implemented in [PLUGIN-SPEC.md](../PLUGIN-SPEC.md)):
- `Media` and `api.media.url`.
- `api.sources.attach`: the disc as a transient connection, with tracks keyed `cd:<disc id>/<track>`.
- `api.player.setRate(r)` and `api.player.setKeepPitch(b)`. These are new. On the media element they map to `playbackRate` and `preservesPitch`; the buffer decks need the same.
- `api.native.on` for insert, eject and quality events. Until it exists, the deck polls.

**What `<audio>` can't do:** scrubbing with sound, review loops and instant start. For these the deck plays a short window of PCM read around the position (about ±2 s) through its own buffer source into the same bus.

**Considered and set aside for now:** a deck with its own AudioWorklet engine that reads PCM in chunks. It would give full control (reverse play, loops accurate to the sample), but it bypasses the player. Look at it again in phase 3 if seeking through the media element turns out too slow for cueing.

**Unknowns:**
- Whether `DKIOCCDREAD` works while macOS has the disc mounted is still unconfirmed on a real drive (CD.md milestone 1). Playback depends on the same path.
- The quality of `preservesPitch` in WKWebView.
- Seek latency from a spinning disc, which the read-ahead cache at the cue points should hide.

## Analog decks: vinyl and tape
- **bootleg can't drive the hardware.** The deck still mirrors the machine, so a session reads like one: a real-time counter as on a pro tape recorder, peak meters with a clip count (built), *Record*, *Pause*, *Finish side*, and marks set live.
- **The keys act on the recording:**
  - *Record* arms the input, and recording can start on signal. *Pause* holds the recording's place. *Finish side* ends it.
  - *Mark track* puts a split at this moment, and *Undo mark* takes the last one away.
  - The automatic modes: start on signal, stop at the run-out (silence for N seconds), and mark at the quiet gaps (the analyzer is built).
- **What the source was is saved as provenance:**
  - the speed: 33⅓, 45 or 78 (many 78s were not cut with the RIAA curve, so the deck asks about the curve)
  - for tape: the tape type (I, II or IV) and the noise reduction (Dolby B, C or none)
  - the deck's name
- **Editor after the side**, in the style of Audacity: select, split here, join, trim, fade in and out, a preview of click removal on a selection, play and loop the selection, zoom. Edits are a list that is applied when saving. The recording itself is never changed.
- **Archival:**
  - The flat transfer is kept as recorded: 32-bit float at the input's own rate.
  - Proposal: offer to save it as an archival master (24-bit FLAC) beside the tracks, with its provenance. Today the raw WAV can only be kept in the app's data folder or deleted after saving.
  - Click removal and edits go into the library copies only.
- **Reference machines:** not chosen yet. Candidates are a broadcast turntable or the DJ-standard direct-drive turntable, and a pro reel-to-reel or pro cassette deck. The owner has not decided (2026-12-12).

## Phases
1. **Play a disc:**
   - core: `Media`, `api.sources.attach`, rate and key lock
   - the CD stream
   - the deck: transport, keypad, display modes, meters, varispeed, key lock, track grid, repeat
2. **Cues and broadcast functions:** three cue pairs per disc kept in the notes (and moved into rips), auto cue, auto pause, loop, review, the end-of-music flash, intro scan.
3. **Memory window:** jog with sound, dial and shuttle, instant start.
4. **Drive extras:** secure playback and the quality light; index and pregap from the Q subchannel; the EMPH light and de-emphasis, in the deck and for rips in the library.
5. **Remotes:** the keyboard, MIDI, the control pad and the Car Thing.
6. **Analog decks** on the Record page: the deck panel, live marks, automatic start and stop, the editor, and the archival master.

Each phase is tested against the simulator backends. Nothing is called supported before it has a row in the hardware log (spec §7).

## Owner answers and open questions
Decided (owner, 2026-12-12):
1. **The deck is a front panel over the main player**, not a standalone engine.
2. **The look in the mockup is approved.**
3. **Varispeed starts at ±8%.**

Still open:
4. Should rips of pre-emphasized discs carry a tag so library playback applies de-emphasis? The owner is still considering it: the library and curation side and the audiophile side lean different ways. One point for the decision: a CD player applies de-emphasis by itself whenever the flag is set, so the tag would record a fact about the pressing, and applying it would be ordinary correct playback. The archival file stays as pressed either way.
5. and 6. **Are decks playback interfaces for the whole app rather than capture interfaces?** The owner raised this (2026-12-12): "ripping to archive and tuning playback to your own taste are different things". The agent's proposal:
   - Decks become front panels for any track, and a CD is one source that turns on the disc-only parts.
   - The Rip and Record pages stay archival tools. Record keeps the recording keys, meters, marks and editor, without a turntable or tape-deck panel.
   - Turntable and tape decks become later playback panels.
   - The deck could then be built before CD streaming.
   This waits for the owner's go. Until then, the sections above still describe the first plan.
