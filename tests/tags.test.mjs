// Tag reader against real files made with ffmpeg: mp3 (ID3v2.3, v2.4, v1), flac, m4a — Unicode, cover art, track numbers, duration.
import { spawnSync } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { readTags, bufferReader } from '../src/lib/tags.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootleg-tags-')); let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const ff = (...a) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]); if (r.status) throw new Error(r.stderr.toString()); };
ff('-f', 'lavfi', '-i', 'color=c=0xcc5533:s=320x320:d=1', '-frames:v', '1', path.join(dir, 'art.png'));
const TITLE = 'Café Ünïcødé ✓ 日本語', META = { title: TITLE, artist: 'The Quarterlies', album: 'Funk Report', date: '2026-03-01', track: '3/12', genre: 'Business Funk', composer: 'A. Analyst', BPM: '104' };
const md = o => Object.entries(o).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
const sine = ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=3'], art = ['-i', path.join(dir, 'art.png')];
const make = (name, ...a) => { ff(...a, path.join(dir, name)); return new Uint8Array(fs.readFileSync(path.join(dir, name))); };
const files = {
  'v23.mp3': make('v23.mp3', ...sine, ...art, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'mjpeg', '-id3v2_version', '3', ...md(META)),
  'v24.mp3': make('v24.mp3', ...sine, ...art, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-c:v', 'mjpeg', '-id3v2_version', '4', ...md(META)),
  'tagged.flac': make('tagged.flac', ...sine, ...art, '-map', '0:a', '-map', '1:v', '-c:a', 'flac', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', ...md({ ...META, initialkey: 'Am', DISCNUMBER: '2' })),
  'tagged.m4a': make('tagged.m4a', ...sine, ...art, '-map', '0:a', '-map', '1:v', '-c:a', 'aac', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', ...md(META)),
  'v1.mp3': (() => { const mp3 = make('plain.mp3', ...sine, '-c:a', 'libmp3lame', '-map_metadata', '-1', '-id3v2_version', '0'); const v1 = new Uint8Array(128), put = (s, o) => v1.set(new TextEncoder().encode(s), o);   // a hand-made 128-byte ID3v1 block
    put('TAG', 0); put('Old Tag', 3); put('Old Artist', 33); put('Old Album', 63); put('1999', 93); v1[125] = 0; v1[126] = 7; v1[127] = 17; const o = new Uint8Array(mp3.length + 128); o.set(mp3); o.set(v1, mp3.length); return o; })(),
  'bare.wav': make('bare.wav', ...sine),
};
for (const [name, u8] of Object.entries(files)) {
  const g = await readTags(bufferReader(u8)); const tag = `${name}:`;
  if (name === 'v1.mp3') { t(`${tag} ID3v1 fallback`, g.title === 'Old Tag' && g.artist === 'Old Artist' && g.album === 'Old Album' && g.year === '1999' && g.track === 7, JSON.stringify(g)); continue; }
  if (name === 'bare.wav') { t(`${tag} no tags -> empty, no crash`, Object.keys(g).length === 0, JSON.stringify(g)); continue; }
  t(`${tag} title keeps Unicode`, g.title === TITLE, g.title); t(`${tag} artist / album / year / genre`, g.artist === 'The Quarterlies' && g.album === 'Funk Report' && g.year === '2026' && g.genre === 'Business Funk', `${g.artist} | ${g.album} | ${g.year} | ${g.genre}`);
  t(`${tag} track 3 of 12`, g.track === 3 && g.trackTotal === 12, `${g.track}/${g.trackTotal}`);
  t(`${tag} cover art is a real JPEG`, g.cover && g.cover.mime === 'image/jpeg' && g.cover.data[0] === 0xff && g.cover.data[1] === 0xd8 && g.cover.data.length > 500, g.cover ? `${g.cover.mime} ${g.cover.data.length} B` : 'none');
  if (name !== 'v23.mp3' && name !== 'v24.mp3') t(`${tag} duration ≈ 3 s`, Math.abs(g.duration - 3) < 0.2, String(g.duration));
  if (name.endsWith('.mp3')) t(`${tag} composer and BPM`, g.composer === 'A. Analyst' && g.bpm === 104, `${g.composer} ${g.bpm}`);
  if (name.endsWith('.flac')) t(`${tag} key and disc`, g.key === 'Am' && g.disc === 2, `${g.key} ${g.disc}`);
}
// robustness: truncated and garbage input must not throw
const cut = files['tagged.flac'].subarray(0, 200); t('truncated flac: no crash', typeof (await readTags(bufferReader(cut))) === 'object');
t('garbage bytes: no crash', Object.keys(await readTags(bufferReader(new Uint8Array(500).map((_, i) => (i * 37) & 255)))).length === 0);
// only the ranges it needs: a "huge" flac with the tags at the start must not be read whole
let bytesRead = 0; const big = files['tagged.flac']; await readTags({ size: 500e6, read: async (o, l) => { bytesRead += l; return big.subarray(o, Math.min(big.length, o + l)); } });
t('reads only what it needs from a large file', bytesRead < 4e6, `${(bytesRead / 1024).toFixed(0)} KB requested of 500 MB`);
// an MP4 whose moov box has a 64-bit size (hand-made): its contents start after the 16-byte header
{
  const s = x => Buffer.from(x, 'latin1'), box = (type, ...body) => { const b = Buffer.concat(body), h = Buffer.alloc(8); h.writeUInt32BE(b.length + 8); h.write(type, 4, 'latin1'); return Buffer.concat([h, b]); };
  const data = box('data', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]), s('Big Moov')), udta = box('udta', box('meta', Buffer.alloc(4), box('ilst', box('©nam', data))));
  const h = Buffer.alloc(16); h.writeUInt32BE(1); h.write('moov', 4, 'latin1'); h.writeUInt32BE(udta.length + 16, 12);
  const g = await readTags(bufferReader(new Uint8Array(Buffer.concat([box('ftyp', s('M4A '), Buffer.alloc(4)), h, udta])))); t('m4a with a 64-bit moov size: tags are read', g.title === 'Big Moov', JSON.stringify(g));
  const frame = Buffer.concat([s('TIT2'), Buffer.from([0, 0, 0, 4, 0, 0]), Buffer.from([0, 0x41, 0xff, 0x42])]), body = Buffer.from([...frame].flatMap((b, i) => b === 0xff ? [b, 0] : [b]));
  const u = await readTags(bufferReader(new Uint8Array(Buffer.concat([s('ID3'), Buffer.from([3, 0, 0x80, 0, 0, 0, body.length]), body])))); t('ID3v2.3 unsynchronisation is undone', u.title === 'AÿB', JSON.stringify(u));
}
// the extra fields (tag-extras.js); src-tauri/src/tags.rs asserts the same for the native reader
const X = { composer: 'A. Writer', ISRC: 'USABC2600001', COMPILATION: '1', DISCTOTAL: '2', MUSICBRAINZ_TRACKID: 'rec-1', MUSICBRAINZ_ALBUMID: 'rel-1', REPLAYGAIN_TRACK_GAIN: '-6.50 dB', REPLAYGAIN_TRACK_PEAK: '0.98' };
{ const g = await readTags(bufferReader(make('extra.flac', ...sine, '-c:a', 'flac', ...md(X))));
  t('flac: composer, ISRC, compilation, disc total', g.composer === 'A. Writer' && g.isrc === 'USABC2600001' && g.compilation === true && g.discTotal === 2, JSON.stringify(g));
  t('flac: MusicBrainz ids and ReplayGain', g.mbRecordingId === 'rec-1' && g.mbReleaseId === 'rel-1' && g.replayGainTrack === -6.5 && g.replayPeakTrack === 0.98, JSON.stringify(g));
  t('flac: what the audio is', g.sampleRate === 44100 && g.channels === 1 && g.bitDepth >= 16 && g.bitrate > 0, `${g.sampleRate} ${g.channels} ${g.bitDepth} ${g.bitrate}`); }
{ const g = await readTags(bufferReader(make('extra.mp3', ...sine, '-c:a', 'libmp3lame', ...md({ 'MusicBrainz Album Id': 'rel-2', replaygain_track_gain: '+1.25 dB', TSRC: 'USABC2600002' }))));
  t('mp3: ids and ReplayGain from TXXX, ISRC from TSRC', g.mbReleaseId === 'rel-2' && g.replayGainTrack === 1.25 && g.isrc === 'USABC2600002', JSON.stringify(g)); }

fs.rmSync(dir, { recursive: true, force: true }); console.log(bad ? `\n${bad} FAILED` : '\nall tag tests pass'); process.exit(bad ? 1 : 0);
