// The tags beyond what lists show: who wrote it, identifiers, ReplayGain, and what the audio is. Read by both tag
// readers (tags.js here, src-tauri/src/tags.rs natively) under these names; absent when a file doesn't say.
//   composer, comment, lyrics, discTotal, compilation (true), isrc,
//   mbRecordingId, mbTrackId, mbReleaseId, mbReleaseGroupId, mbArtistId, mbAlbumArtistId,
//   replayGainTrack, replayGainAlbum (dB), replayPeakTrack, replayPeakAlbum,
//   sampleRate (Hz), bitDepth, channels, bitrate (kbps)

/** Raised when the readers learn new fields: cached tags from before are read again, in the background. */
export const TAGS_VERSION = 2;

const text = value => (typeof value === 'string' ? value.replace(/\0+$/g, '').trim() : '') || undefined;
const number = value => { const n = parseFloat(value); return Number.isFinite(n) ? n : undefined; };
const flag = value => (/^\s*(1|true|yes)\s*$/i.test(String(value ?? '')) ? true : undefined);
// Opus keeps its gain as a Q7.8 number against -23 LUFS; ReplayGain's reference is 5 dB louder
const fromR128 = value => { const n = number(value); return n === undefined ? undefined : Math.round((n / 256 + 5) * 100) / 100; };

/** The extra fields from a lookup of names: `get(name)` answers a file's value for a Vorbis-comment style name. */
export function extrasFrom(get) {
  return {
    isrc: text(get('ISRC')),
    compilation: flag(get('COMPILATION')),
    mbRecordingId: text(get('MUSICBRAINZ_TRACKID')),
    mbTrackId: text(get('MUSICBRAINZ_RELEASETRACKID')),
    mbReleaseId: text(get('MUSICBRAINZ_ALBUMID')),
    mbReleaseGroupId: text(get('MUSICBRAINZ_RELEASEGROUPID')),
    mbArtistId: text(get('MUSICBRAINZ_ARTISTID')),
    mbAlbumArtistId: text(get('MUSICBRAINZ_ALBUMARTISTID')),
    replayGainTrack: number(get('REPLAYGAIN_TRACK_GAIN')) ?? fromR128(get('R128_TRACK_GAIN')),
    replayGainAlbum: number(get('REPLAYGAIN_ALBUM_GAIN')) ?? fromR128(get('R128_ALBUM_GAIN')),
    replayPeakTrack: number(get('REPLAYGAIN_TRACK_PEAK')),
    replayPeakAlbum: number(get('REPLAYGAIN_ALBUM_PEAK')),
  };
}

// ID3 (TXXX descriptions) and MP4 (freeform names) spell the MusicBrainz ids out, as MusicBrainz Picard writes them
const SPELLED = {
  MUSICBRAINZ_TRACKID: 'MUSICBRAINZ TRACK ID', MUSICBRAINZ_RELEASETRACKID: 'MUSICBRAINZ RELEASE TRACK ID', MUSICBRAINZ_ALBUMID: 'MUSICBRAINZ ALBUM ID',
  MUSICBRAINZ_RELEASEGROUPID: 'MUSICBRAINZ RELEASE GROUP ID', MUSICBRAINZ_ARTISTID: 'MUSICBRAINZ ARTIST ID', MUSICBRAINZ_ALBUMARTISTID: 'MUSICBRAINZ ALBUM ARTIST ID',
};
export const spelledName = name => SPELLED[name] || name;
