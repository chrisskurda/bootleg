// Performances (docs/PERFORMANCES.md): etree names, info files in the shapes people actually write, checksums,
// setlists (etree text and MusicBrainz syntax), LMA fields and checks, grouping, and recorder/phone/photo metadata.
import * as P from '../src/lib/performances.js';
import { readWav, readMp4, readJpeg, iso6709, parseStamp, locationRanges, zeroRanges } from '../src/lib/perf-media.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note && !ok ? '   ' + note : ''}`); if (!ok) bad++; };
const J = JSON.stringify;

// ---- names
let s = P.parseSetName('ph2000-04-20.aud.flac16');
t('etree folder: abbr, date, source tag, format', s.abbr === 'ph' && s.date === '2000-04-20' && s.source === 'aud' && s.format === 'flac16', J(s));
s = P.parseSetName('gd77-05-08.sbd.hicks.4982.sbeok.shnf');
t('…two-digit years (gd77) become 1977', s.date === '1977-05-08' && s.source === 'sbd', J(s));
s = P.parseSetName('/Music/Live/Wilco - 2026-11-27 - The Pageant, St. Louis, MO');
t('plain "Artist - date - Venue, City" folders', s.artist === 'Wilco' && s.date === '2026-11-27' && s.venue === 'The Pageant' && s.city === 'St. Louis, MO', J(s));
t('no date, no set', P.parseSetName('Greatest Hits') === null);
t('track names: d1t01, s2t03, t07, 1-03', J(P.parseTrackName('ph2000-04-20d2t05.flac')) === J({ disc: 2, set: 0, track: 5, title: '', etree: true }) && P.parseTrackName('gd77-05-08s2t03.shn').set === 2 && P.parseTrackName('t07.flac').track === 7 && P.parseTrackName('1-03 Tweezer.flac').disc === 1 && P.parseTrackName('1-03 Tweezer.flac').title === 'Tweezer');
t('bare etree names are not titles', P.isBareTrackName('ph2000-04-20d1t01') && P.isBareTrackName('d1t01') && !P.isBareTrackName('Tweezer'));
t('etree output names', P.etreeTrackName('wilco', '2026-11-27', 1, 3, '.flac') === 'wilco2026-11-27d1t03.flac' && P.etreeSetName('wilco', '2026-11-27', ['aud', 'flac16']) === 'wilco2026-11-27.aud.flac16');
t('abbreviations', P.abbrFor('The Grateful Dead') === 'gd' && P.abbrFor('Wilco') === 'wil' && P.abbrFor('Béla Fleck & the Flecktones') === 'bftf');

// ---- info files: an LMA-style one with d1t01 codes and labelled fields
const lma = `Phish
2000-04-20
The Warfield
San Francisco, CA

Source: Schoeps CMC6/MK4 (DIN) > Lunatec V2 > D8
Lineage: D8 > Fostex D-5 > Delta DIO 2496 > Soundforge 6.0 > CDWav > FLAC
Taper: Joe Taper
Transfer: Sam Seeder

Disc 1
Set 1:
d1t01 - Llama [5:12]
d1t02 - Tweezer > [12:40]
d1t03 - Bathtub Gin* [9:01]

Disc 2
Set 2:
d2t01 - Down With Disease -> [14:02]
Encore:
d2t02 - Loving Cup [7:00]

* with a tease of Manteca
Notes: crowd chatter in Tweezer
ph2000-04-20d1t01.flac:0123456789abcdef0123456789abcdef
`;
let i = P.parseInfo(lma);
t('header: artist, date, venue, city', i.artist === 'Phish' && i.date === '2000-04-20' && i.venue === 'The Warfield' && i.city === 'San Francisco, CA', J([i.artist, i.date, i.venue, i.city]));
t('source / lineage / taper / transfer', i.source.startsWith('Schoeps') && i.lineage.endsWith('FLAC') && i.taper === 'Joe Taper' && i.transfer === 'Sam Seeder');
t('setlist: codes, discs, timings, segues, footnotes', i.setlist.length === 5 && i.setlist[1].segue && i.setlist[1].title === 'Tweezer' && i.setlist[1].time === 760 && i.setlist[2].note === '*' && i.setlist[3].disc === 2 && i.setlist[3].segue && i.setlist[4].setLabel === 'Encore', J(i.setlist.map(x => [x.code, x.title, x.disc, x.setLabel])));
t('notes and pasted checksums', /Manteca/.test(i.notes) && /crowd chatter/.test(i.notes) && i.checksums.ffp['ph2000-04-20d1t01.flac'] === '0123456789abcdef0123456789abcdef', i.notes);
// a trading-site seed: everything on one header line, "S:" shorthand, numbered list, Set I / II and E:
const seed = `Wilco - 11/27/2026 - The Pageant, St. Louis, MO

S: Church Audio CA-14 > Zoom H5 (24/48)
L: SD > Audacity (tracking, fades) > xACT > FLAC 8

Set I
01. Via Chicago
02. Impossible Germany [7:44]
Set II
03. Spiders (Kidsmoke)
E:
04. Hummingbird
`;
i = P.parseInfo(seed);
t('one-line header with a US date', i.artist === 'Wilco' && i.date === '2026-11-27' && i.venue === 'The Pageant' && i.city === 'St. Louis, MO', J([i.artist, i.date, i.venue, i.city]));
t('S: / L: shorthand and roman set numbers', i.source.includes('Zoom H5') && i.lineage.includes('xACT') && i.setlist.length === 4 && i.setlist[2].set === 2 && i.setlist[3].setLabel === 'Encore', J(i.setlist.map(x => [x.title, x.set, x.setLabel])));
// a bare hand-made one: plain song lines under "Set 1:" and an inline set
i = P.parseInfo('Band\n2026-01-02\nClub\n\nSet 1:\nSong A\nSong B\nSet 2: Song C > Song D, Song E\n');
t('plain lines under a set header and inline "Set 2: a > b, c"', i.setlist.map(x => x.title).join('|') === 'Song A|Song B|Song C|Song D|Song E' && i.setlist[2].segue && i.setlist[3].set === 2, J(i.setlist.map(x => [x.title, x.segue, x.set])));
// round trip
const p1 = P.parseInfo(lma), back = P.parseInfo(P.writeInfo(p1));
t('write → read keeps the header, fields, setlist and checksums', ['artist', 'date', 'venue', 'city', 'source', 'lineage', 'taper', 'transfer'].every(k => back[k] === p1[k]) && J(back.setlist.map(x => [x.disc, x.title, x.time, x.segue, x.setLabel])) === J(p1.setlist.map(x => [x.disc, x.title, x.time, x.segue, x.setLabel])) && back.checksums.ffp['ph2000-04-20d1t01.flac'], P.writeInfo(p1));
const m = P.matchSetlist(p1.setlist, ['ph2000-04-20d2t01.flac', 'ph2000-04-20d1t01.flac', 'ph2000-04-20d1t02.flac', 'ph2000-04-20d1t03.flac', 'ph2000-04-20d2t02.flac'].map(name => ({ name })));
t('setlist ↔ files by disc/track code', [...m].find(([f]) => f.name.endsWith('d2t01.flac'))[1].title === 'Down With Disease' && m.size === 5);
const m2 = P.matchSetlist(P.parseInfo(seed).setlist, ['04 x.flac', '01 x.flac', '02 x.flac', '03 x.flac'].map(name => ({ name })));
t('…and in order when the setlist has only numbers', [...m2].find(([f]) => f.name === '04 x.flac')[1].title === 'Hummingbird');

// ---- checksums
let c = P.parseChecksums('ph2000-04-20d1t01.flac:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nph2000-04-20d1t02.flac:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n');
t('ffp files', c.kind === 'ffp' && Object.keys(c.sums).length === 2);
c = P.parseChecksums('cccccccccccccccccccccccccccccccc *d1t01.flac\ndddddddddddddddddddddddddddddddd  d1t02.flac\n');
t('md5 files (binary * and text spacing)', c.kind === 'md5' && c.sums['d1t02.flac'] === 'd'.repeat(32));
const cmp = P.compareSums({ a: '1', b: '2', c: '3', d: '4' }, { a: '1', b: 'x', d: null });
t('compare: ok / bad / missing / unchecked', J(cmp) === J({ ok: ['a'], bad: ['b'], missing: ['c'], unchecked: ['d'] }));
const flac = new Uint8Array(42); flac.set([0x66, 0x4c, 0x61, 0x43, 0x00]); for (let k = 0; k < 16; k++) flac[26 + k] = k;
t('FLAC audio MD5 from STREAMINFO', await P.flacAudioMd5({ size: 42, read: async (o, l) => flac.subarray(o, o + l) }) === '000102030405060708090a0b0c0d0e0f');

// ---- MusicBrainz setlists
const mb = P.toMbSetlist({ performers: [{ name: 'Phish', musicbrainz: 'e01646f2-2a04-450d-8bf2-0d993082e058' }], setlist: p1.setlist.map(x => ({ ...x, title: x.title === 'Llama' ? 'Llama [live]' : x.title })) });
t('to MusicBrainz syntax: @ artist link, # sets, * songs, brackets escaped', mb.startsWith('@ [e01646f2-2a04-450d-8bf2-0d993082e058|Phish]') && mb.includes('# Encore') && mb.includes('* Llama &lsqb;live&rsqb;'), mb);
const fm = P.fromMbSetlist(mb);
t('…and back', fm.performers[0].musicbrainz.startsWith('e01646f2') && fm.setlist[0].title === 'Llama [live]' && fm.setlist[4].setLabel === 'Encore', J(fm.setlist.map(x => x.title)));

// ---- sidecar
const side = P.emptySidecar({ place: { name: 'Club', geo: { lat: 1, lon: 2 } }, narrative: [{ text: 'public' }, { text: 'mine', private: true }], media: [{ file: 'photos/a.jpg', geo: { lat: 1, lon: 2 } }] });
const back2 = P.readSidecar(P.sidecarText(side));
t('sidecar round trip', back2 && back2.id === side.id && back2.place.name === 'Club');
t('not a bootleg sidecar → null', P.readSidecar('{"x":1}') === null && P.readSidecar('nope') === null);
t('media start personal: a photo without a mark is not shared', !P.isShared(side, 'photos/a.jpg') && !P.isShared(side, 'photos/unlisted.jpg'));
P.setShared(side, 'photos/a.jpg', 'photo', true); P.setShared(side, 'video/clip.mov', 'video', false); P.setShared(side, 'photos/b.jpg', 'photo', true);
const sh = P.shareable(side);
t('shareable(): only shareable media, no coordinates, no private story (location only when switched on)', !sh.place.geo && sh.media.map(m => m.file).join() === 'photos/a.jpg,photos/b.jpg' && !sh.media[0].geo && sh.narrative.length === 1 && P.shareable({ ...side, share: { location: true } }).place.geo && P.shareable({ ...side, share: { location: true } }).media[0].geo, J(sh.media));
t('the recording starts shareable and can be made personal', P.recordingShared(P.emptySidecar()) && !P.recordingShared(P.emptySidecar({ share: { recording: false } })));
const pk = P.packMedia(side, [{ file: 'photos/a.jpg', kind: 'photo' }, { file: 'other/a.jpg', kind: 'photo' }, { file: 'video/clip.mov', kind: 'video' }, { file: 'photos/b.jpg', kind: 'photo' }]);
P.setShared(side, 'other/a.jpg', 'photo', true); const pk2 = P.packMedia(side, [{ file: 'photos/a.jpg', kind: 'photo' }, { file: 'other/a.jpg', kind: 'photo' }]);
t('the pack takes only shareable media, photos/ and video/, names kept apart', pk.map(m => m.to).join() === 'photos/a.jpg,photos/b.jpg' && pk2.map(m => m.to).join() === 'photos/a.jpg,photos/a-2.jpg', J([pk, pk2]));

// ---- grouping filesets into shows
const shows = P.groupShows([
  { dir: '/L/ph2000-04-20.aud.flac16', set: P.parseSetName('ph2000-04-20.aud.flac16'), info: P.parseInfo(lma) },
  { dir: '/L/ph2000-04-20.sbd.flac16', set: P.parseSetName('ph2000-04-20.sbd.flac16'), info: null },
  { dir: '/L/Wilco - 2026-11-27 - The Pageant', set: P.parseSetName('Wilco - 2026-11-27 - The Pageant'), info: P.parseInfo(seed) },
]);
t('two sources of one show group together; another show stays apart', shows.length === 2 && shows.find(x => x.date === '2000-04-20').sources.length === 2 && shows.find(x => x.date === '2000-04-20').sources.map(x => x.tag).sort().join() === 'aud,sbd', J(shows.map(x => [x.date, x.artist, x.sources.length])));
const srcOrder = list => P.groupShows(list.map(n => ({ dir: `/L/${n}`, set: P.parseSetName(n), info: null })))[0].sources.map(x => x.tag).join();
t('…a show\'s sources come in folder order, whatever order the folders were found in (APFS lists sorted, ext4 does not)', srcOrder(['ph2000-04-20.sbd.flac16', 'ph2000-04-20.aud.flac16']) === 'aud,sbd' && srcOrder(['ph2000-04-20.aud.flac16', 'ph2000-04-20.sbd.flac16']) === 'aud,sbd', srcOrder(['ph2000-04-20.sbd.flac16', 'ph2000-04-20.aud.flac16']));

// ---- the LMA
const f = P.lmaFields({ artist: 'Phish', date: '2000-04-20', venue: 'The Warfield', city: 'San Francisco, CA', abbr: 'ph', tag: 'aud', info: { ...p1, source: '<b>Schoeps</b>' }, setlist: p1.setlist });
t('LMA fields: identifier, description = setlist, HTML stripped', f.identifier === 'ph2000-04-20.aud.flac16' && f.description.startsWith('Set 1:\nLlama [5:12]') && f.source === 'Schoeps' && f.lineage.includes('FLAC') && f.mediatype === 'etree', J(f));
t('…unknowns say "unknown"', P.lmaFields({ artist: 'X', date: '2026-01-01', info: {} }).venue === 'unknown' && P.lmaFields({ artist: 'X', date: '2026-01-01', info: {} }).source === 'unknown');
let ck = P.lmaCheck({ files: [{ name: 'a.flac' }, { name: 'b.mp3' }], info: {}, venue: '', setlist: [] });
t('LMA check: lossy files stop it; missing fields are warnings', !ck.ok && ck.stop[0].includes('b.mp3') && ck.warn.length === 3, J(ck));
ck = P.lmaCheck({ files: [{ name: 'a.flac' }], info: { source: 's' }, venue: 'v', setlist: [{}], lmaCollection: false });
t('…and no LMA collection points to the Taper’s Section', !ck.ok && /Taper/.test(ck.stop[0]));
t('…and a personal recording is never packed', /personal/.test(P.lmaCheck({ files: [{ name: 'a.flac' }], info: { source: 's' }, venue: 'v', setlist: [{}], personal: true }).stop[0]));
t('Taper’s Section: subject taperssection, creator = artist', P.tapersSectionFields(f).subject === 'taperssection' && P.tapersSectionFields(f).creator === 'Phish');
const plan = P.exportPlan({ abbr: 'wilco', date: '2026-11-27', tag: 'aud', files: ['03 c.flac', '01 a.flac', '02 b.flac', 'cover.jpg', 'x.mp3'].map(name => ({ name })) });
t('export plan: setlist order, etree names, info/ffp names', plan.folder === 'wilco2026-11-27.aud.flac16' && plan.items.map(x => x.to).join() === 'wilco2026-11-27d1t01.flac,wilco2026-11-27d1t02.flac,wilco2026-11-27d1t03.flac' && plan.items[0].from.name === '01 a.flac' && plan.ffp === 'wilco2026-11-27.ffp.txt', J(plan.items.map(x => [x.from.name, x.to])));

// ---- loose captures → proposed shows
const T0 = Date.UTC(2026, 10, 28, 2, 0), H = 3600e3, here = { lat: 38.6554, lon: -90.3046 }, far = { lat: 38.75, lon: -90.3 };
const g = P.groupCaptures([
  { name: 'ZOOM0001.WAV', kind: 'audio', start: T0, end: T0 + 1.5 * H, geo: null, device: 'ZOOM H5' },
  { name: 'IMG_1.jpg', kind: 'photo', start: T0 + 0.2 * H, geo: here, device: 'Apple iPhone 15' },
  { name: 'IMG_2.mov', kind: 'video', start: T0 + 0.5 * H, end: T0 + 0.51 * H, geo: here, device: 'Apple iPhone 15' },
  { name: 'IMG_3.jpg', kind: 'photo', start: T0 + 2 * H, geo: far, device: 'Apple iPhone 15' },
  { name: 'old.wav', kind: 'audio', start: T0 + 30 * H, device: 'ZOOM H5' },
  { name: 'mystery.flac', kind: 'audio', start: null },
]);
t('captures: one evening in one place is one show; far away or the next day is another; untimed apart', g.length === 4 && g[0].items.length === 3 && g[1].items[0].name === 'IMG_3.jpg' && g[3].untimed, J(g.map(x => x.items.map(y => y.name))));
t('…sources by device; photos are media', g[0].sources.length === 2 && g[0].sources.find(x => x.device === 'ZOOM H5').files.length === 1 && g[0].sources.find(x => x.device.startsWith('Apple')).kind === 'video');
t('wall-clock note → seconds into a recording', P.atInRecording(T0 + 600e3, { start: T0, end: T0 + H }) === 600 && P.atInRecording(T0 - 1, { start: T0 }) === null);
t('source and lineage lines', P.sourceLine({ device: 'ZOOM H5', mics: 'XYH-5', rate: 48000, bits: 24, format: 'WAV' }) === 'XYH-5 > ZOOM H5 > WAV 24/48' && P.lineageLine([{ tool: 'bootleg 0.7', detail: 'tracking' }, { tool: 'FLAC', detail: '8' }], 'SD') === 'SD > bootleg 0.7 tracking > FLAC 8');
t('source tag from the source text', P.sourceTagOf({}, { source: 'Soundboard > DAT' }) === 'sbd' && P.sourceTagOf({}, { source: 'Schoeps MK4 > V3' }) === 'aud' && P.sourceTagOf({}, { source: 'Matrix of SBD + AUD' }) === 'mtx');

// ---- media metadata: a BWF from a field recorder
const enc = new TextEncoder(), cat = (...a) => { const n = a.reduce((x, y) => x + y.length, 0), o = new Uint8Array(n); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
const le32 = v => Uint8Array.of(v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24), le16 = v => Uint8Array.of(v & 255, v >> 8 & 255), be32 = v => Uint8Array.of(v >>> 24, v >> 16 & 255, v >> 8 & 255, v & 255);
const fixed = (s, n) => { const b = new Uint8Array(n); b.set(enc.encode(s).subarray(0, n)); return b; };
const chunk = (id, body) => cat(enc.encode(id), le32(body.length), body, body.length & 1 ? new Uint8Array(1) : new Uint8Array(0));
const bext = cat(fixed('Show', 256), fixed('ZOOM H5', 32), fixed('ref', 32), fixed('2026-11-27', 10), fixed('20:15:00', 8), le32(0), le32(0), new Uint8Array(602 - 346));
const ixml = enc.encode('<?xml version="1.0"?><BWFXML><PROJECT>Pageant</PROJECT><SCENE>1</SCENE><TAKE>3</TAKE><NOTE>FOH left</NOTE><TRACK_LIST><TRACK><NAME>L</NAME></TRACK><TRACK><NAME>R</NAME></TRACK></TRACK_LIST></BWFXML>');
const fmt = cat(le16(1), le16(2), le32(48000), le32(48000 * 6), le16(6), le16(24));
const body = cat(enc.encode('WAVE'), chunk('fmt ', fmt), chunk('bext', bext), chunk('iXML', ixml), chunk('data', new Uint8Array(48000 * 6 * 2)));
const wav = cat(enc.encode('RIFF'), le32(body.length), body), R = b => ({ size: b.length, read: async (o, l) => b.subarray(o, o + l) });
const w = await readWav(R(wav));
t('BWF: start from bext, device, 24/48, duration, iXML', w.device === 'ZOOM H5' && w.start === new Date(2026, 10, 27, 20, 15).getTime() && w.rate === 48000 && w.bits === 24 && Math.abs(w.duration - 2) < 0.01 && w.ixml.project === 'Pageant' && w.ixml.take === '3' && w.ixml.tracks.join() === 'L,R', J(w));
// a phone video: ftyp + moov(mvhd, udta(©xyz), meta(keys, ilst))
const box = (type, ...kids) => { const b = cat(...kids); return cat(be32(b.length + 8), Uint8Array.from(type, ch => ch.charCodeAt(0)), b); };
const mvhd = box('mvhd', new Uint8Array(4), be32(3870000000), be32(3870000000), be32(600), be32(600 * 90), new Uint8Array(80));
const xyz = box('©xyz', le16(0), le16(0), enc.encode('+38.6554-090.3046/'));
const keyb = k => cat(be32(k.length + 8), enc.encode('mdta'), enc.encode(k));
const keys = box('keys', new Uint8Array(4), be32(2), keyb('com.apple.quicktime.model'), keyb('com.apple.quicktime.creationdate'));
const item = (n, v) => box(String.fromCharCode(0, 0, 0, n), box('data', be32(1), be32(0), enc.encode(v)));
const mp4 = cat(box('ftyp', enc.encode('qt  '), be32(0)), box('moov', mvhd, box('trak', box('mdia', box('hdlr', new Uint8Array(8), enc.encode('vide'), new Uint8Array(12)))), box('udta', xyz), box('meta', box('hdlr', new Uint8Array(8), enc.encode('mdta'), new Uint8Array(12)), keys, box('ilst', item(1, 'iPhone 15'), item(2, '2026-11-27T21:40:05-0600')))));
const v = await readMp4(R(mp4));
t('phone video: creation date with offset, 90 s, location, model, is video', v.kind === 'video' && v.start === Date.UTC(2026, 10, 28, 3, 40, 5) && v.duration === 90 && Math.abs(v.geo.lat - 38.6554) < 1e-6 && v.model === 'iPhone 15', J(v));
// a photo: JPEG + EXIF (big-endian TIFF), DateTimeOriginal + offset, GPS
const exifTiff = (() => {
  const b = new Uint8Array(400), dv = new DataView(b.buffer); b.set(enc.encode('MM'), 0); dv.setUint16(2, 42); dv.setUint32(4, 8);
  const entry = (o, tag, type, cnt, val) => { dv.setUint16(o, tag); dv.setUint16(o + 2, type); dv.setUint32(o + 4, cnt); dv.setUint32(o + 8, val); };
  dv.setUint16(8, 4); entry(10, 0x010f, 2, 6, 200); entry(22, 0x0110, 2, 10, 210); entry(34, 0x8769, 4, 1, 100); entry(46, 0x8825, 4, 1, 140); b.set(enc.encode('Apple\0'), 200); b.set(enc.encode('iPhone 15\0'), 210);
  dv.setUint16(100, 2); entry(102, 0x9003, 2, 20, 230); entry(114, 0x9011, 2, 7, 260); b.set(enc.encode('2026:11:27 21:10:00\0'), 230); b.set(enc.encode('-06:00\0'), 260);
  dv.setUint16(140, 4); entry(142, 1, 2, 2, 0x4e000000); entry(154, 2, 5, 3, 300); entry(166, 3, 2, 2, 0x57000000); entry(178, 4, 5, 3, 330);
  [[38, 1], [39, 1], [1944, 100]].forEach(([n, d], k) => { dv.setUint32(300 + k * 8, n); dv.setUint32(304 + k * 8, d); }); [[90, 1], [18, 1], [1656, 100]].forEach(([n, d], k) => { dv.setUint32(330 + k * 8, n); dv.setUint32(334 + k * 8, d); });
  return b;
})();
const app1 = cat(Uint8Array.of(0xff, 0xe1), (n => Uint8Array.of(n >> 8, n & 255))(exifTiff.length + 8), enc.encode('Exif\0\0'), exifTiff);
const jpg = cat(Uint8Array.of(0xff, 0xd8), app1, Uint8Array.of(0xff, 0xda, 0, 2));
const ph = await readJpeg(R(jpg));
t('photo: EXIF date with offset, camera, GPS (N/W)', ph.start === Date.UTC(2026, 10, 28, 3, 10) && ph.device === 'Apple iPhone 15' && Math.abs(ph.geo.lat - 38.6554) < 1e-4 && Math.abs(ph.geo.lon + 90.3046) < 1e-4, J(ph));
const jr = await locationRanges('x.jpg', R(jpg)), jpg0 = zeroRanges(jpg, jr), ph0 = await readJpeg(R(jpg0));
t('photo: blanking its location ranges removes the GPS and keeps the date and camera', jr.length >= 3 && ph0.geo === null && ph0.start === ph.start && ph0.device === ph.device, J({ jr, ph0 }));
// the same location in the photo's XMP block is blanked too (attributes and elements), and the date and camera stay
const xmpText = '<x:xmpmeta><rdf:Description exif:GPSLatitude="38,39.32N" exif:GPSLongitude="90,18.27W" xmp:CreatorTool="cam"><exif:GPSAltitude>150/1</exif:GPSAltitude></rdf:Description></x:xmpmeta>';
const xmpSeg = cat(Uint8Array.of(0xff, 0xe1), (n => Uint8Array.of(n >> 8, n & 255))(2 + 29 + xmpText.length), enc.encode('http://ns.adobe.com/xap/1.0/\0' + xmpText));
const jpgX = cat(Uint8Array.of(0xff, 0xd8), app1, xmpSeg, Uint8Array.of(0xff, 0xda, 0, 2)), xr = await locationRanges('x.jpg', R(jpgX)), xz = new TextDecoder('latin1').decode(zeroRanges(jpgX, xr));
t('photo: location in XMP is blanked with the EXIF GPS, other XMP stays', !/38,39|90,18|150\/1/.test(xz) && xz.includes('xmp:CreatorTool="cam"') && xr.length >= jr.length + 3, J(xr));
const mr = await locationRanges('x.mov', R(mp4)), v0 = await readMp4(R(zeroRanges(mp4, mr)));
t('video: blanking its location ranges removes the location and keeps the time and model', mr.length === 1 && v0.geo === null && v0.start === v.start && v0.model === 'iPhone 15', J({ mr, v0 }));
t('ISO 6709 and timestamps', iso6709('+38.6554-090.3046+150.000/').lon === -90.3046 && parseStamp('2026:11:27', '21:10:00', '+01:00') === Date.UTC(2026, 10, 27, 20, 10));

// ---- in the library: filesets are found while scanning, tracks get titles/order/album from the setlist (tags win)
globalThis.requestAnimationFrame = f => setTimeout(f, 0);
const { Library } = await import('../src/lib/library.js');
const files = {
  '/L/ph2000-04-20.aud.flac16/ph2000-04-20.txt': lma,
  '/L/ph2000-04-20.aud.flac16/ph2000-04-20.ffp.txt': 'ph2000-04-20d1t01.flac:0123456789abcdef0123456789abcdef\n',
  '/L/ph2000-04-20.sbd.flac16/info.txt': 'Phish\n2000-04-20\nThe Warfield\n\nSource: SBD > DAT\n',
  '/L/Wilco - 2026-11-27 - The Pageant/bootleg.json': P.sidecarText(P.emptySidecar({ id: 'show-wilco', narrative: [{ text: 'Great night' }] })),
  '/L/Wilco - 2026-11-27 - The Pageant/notes.txt': seed,
};
const src2 = (p, size = 1000) => ({ kind: 'tauri', name: p.split('/').pop(), path: p, size, mtime: 1, url: () => 'x', reader: () => ({ size: 0, read: async () => new Uint8Array(0) }), text: async () => files[p] ?? '' });
const L = new Library(); L.nativeReader = null; L._tagsOf = async src => (src.name.startsWith('01 ') ? { title: 'Tagged Title' } : {});      // one file has a real tag title
L.add([...Object.keys(files), ...['d1t01', 'd1t02', 'd1t03', 'd2t01', 'd2t02'].map(x => `/L/ph2000-04-20.aud.flac16/ph2000-04-20${x}.flac`), '/L/ph2000-04-20.sbd.flac16/ph2000-04-20d1t01.flac',
  '/L/Wilco - 2026-11-27 - The Pageant/01 Via Chicago.flac', '/L/Wilco - 2026-11-27 - The Pageant/02 track.flac', '/L/Wilco - 2026-11-27 - The Pageant/photos/IMG_1.jpg', '/L/Albums/Some Album/01 Song.flac', '/L/Albums/Some Album/cover.jpg'].map(x => src2(x)), 'music');
await new Promise(r => setTimeout(r, 400));
const tr = n => L.tracks.find(x => x.src.name === n);
t('filesets found: two Phish sources, the Wilco folder; the ordinary album is not one', L.filesets.size === 3 && !L.filesets.has('/L/Albums/Some Album'), J([...L.filesets.keys()]));
t('bare etree file names get setlist titles, the LMA album, year, disc/track', tr('ph2000-04-20d2t01.flac').title === 'Down With Disease' && tr('ph2000-04-20d2t01.flac').album === '2000-04-20 - The Warfield' && tr('ph2000-04-20d2t01.flac').artist === 'Phish' && tr('ph2000-04-20d2t01.flac').disc === 2 && tr('ph2000-04-20d2t01.flac').year === '2000', J(tr('ph2000-04-20d2t01.flac'), ['title', 'album', 'artist', 'disc', 'track', 'year']));
t('a real tag title wins over the setlist', tr('01 Via Chicago.flac').title === 'Tagged Title' && tr('02 track.flac').title === 'Impossible Germany', J([tr('01 Via Chicago.flac').title, tr('02 track.flac').title]));
const S = L.shows;
t('shows: Phish with two sources (aud, sbd), Wilco with its sidecar id; newest first', S.length === 2 && S[0].id === 'show-wilco' && S[1].sources.length === 2 && S[1].sources.map(x => x.tag).sort().join() === 'aud,sbd', J(S.map(x => [x.id, x.date, x.sources.map(y => y.tag)])));
t('checksums and photos are attached to their fileset', L.filesets.get('/L/ph2000-04-20.aud.flac16').sums['ph2000-04-20d1t01.flac'] === '0123456789abcdef0123456789abcdef' && L.filesets.get('/L/Wilco - 2026-11-27 - The Pageant').images.length === 1);
L.removeMissing('/L', new Set(Object.keys(files).filter(x => !x.includes('Wilco')).concat(L.tracks.filter(x => !x.src.path.includes('Wilco')).map(x => x.src.path))), 'music'); await new Promise(r => setTimeout(r, 200));
t('a fileset that is gone from disk goes away', !L.filesets.has('/L/Wilco - 2026-11-27 - The Pageant') && L.shows.length === 1);

// ---- rewriting an info file must not lose what was in it
{
  const bare = { artist: 'A', date: '2026-01-02', venue: 'V', city: 'C', source: 'sbd', setlist: ['Song A', 'Why Don\'t You?', '25 or 6 to 4', 'Mics: Off'].map(title => ({ title, setLabel: '', disc: 0 })), checksums: { ffp: {}, md5: { 'd1t01.flac': 'a'.repeat(32) } }, notes: 'a note', runtime: '41:00' };
  const back = P.parseInfo(P.writeInfo(bare));
  t('a setlist without set headers survives writing and reading', back.setlist.map(x => x.title).join('|') === 'Song A|Why Don\'t You?|25 or 6 to 4|Mics: Off' && back.source === 'sbd', JSON.stringify([back.setlist.map(x => x.title), back.source]));
  t('md5 lines and a runtime survive a rewrite', back.checksums.md5['d1t01.flac'] === 'a'.repeat(32) && back.runtime === '41:00', JSON.stringify([back.checksums, back.runtime]));
  const sums = { ...bare, checksums: { ffp: { 'd1t01.flac': 'b'.repeat(32) }, md5: bare.checksums.md5 } }; const twice = P.parseInfo(P.writeInfo(P.parseInfo(P.writeInfo(sums))));
  t('checksum headings do not pile up in the notes', twice.notes === 'a note', JSON.stringify(twice.notes));
  const old = [{ title: 'One', code: 'd1t01', disc: 1, track: 1, note: '*' }, { title: 'Why Not?', code: 'd1t02', disc: 1, track: 2, note: '' }];
  const same = P.parseSetText(P.setlistText(old), old);
  t('editing without changes keeps every song, its code and its footnote mark', same.map(x => x.title + x.note + x.code).join('|') === 'One*d1t01|Why Not?d1t02', JSON.stringify(same));
  const typed = P.parseSetText('Set 1:\nWhy Don\'t You?\n99 Luftballons\n* with a guest\nEncore:\nBye.');
  t('every typed line is a song, whatever it looks like', typed.map(x => x.title).join('|') === 'Why Don\'t You?|99 Luftballons|Bye.' && typed.every(x => !x.track), JSON.stringify(typed.map(x => [x.title, x.track])));
  const pasted = ['01 - Scarlet Begonias >\n02 - Fire on the Mountain', '01 Scarlet Begonias >\n02 Fire on the Mountain', '01- Scarlet Begonias >\n02- Fire on the Mountain', '1 Scarlet Begonias >\n2 Fire on the Mountain', 'Set 1:\n1. Scarlet Begonias >\n2. Fire on the Mountain'].map(x => P.parseSetText(x));
  t('numbers pasted as track numbers are not part of the title', pasted.every(l => l.map(x => `${x.track} ${x.title}`).join('|') === '1 Scarlet Begonias|2 Fire on the Mountain'), JSON.stringify(pasted.map(l => l.map(x => [x.track, x.title]))));
  t('a lone number at the start of a title stays', P.parseSetText('25 or 6 to 4\nSaturday in the Park')[0].title === '25 or 6 to 4');
  const ms = new Date(2026, 10, 27, 23, 40).getTime(); const st = P.localStamp(ms, '2026-11-27');
  t('a start keeps the local date and its offset', st.startsWith('2026-11-27T23:40:00') && Date.parse(st) === ms && P.localStamp(ms, '2026-11-26') === '2026-11-26', st);
  const u = P.uniqueNames(); t('names are given once', [u('x.aud.wav'), u('x.aud.wav'), u('p/IMG.jpg', true), u('p/IMG.jpg', true)].join() === 'x.aud.wav,x.aud.wav.2,p/IMG.jpg,p/IMG-2.jpg');
}
// ---- damaged media files: no hang, no blanking beyond the location, and "couldn't read" is not "nothing there"
{
  const M = await import('../src/lib/perf-media.js'), s = x => Buffer.from(x, 'latin1');
  const box = (type, body, claim) => { const h = Buffer.alloc(8); h.writeUInt32BE(claim ?? body.length + 8); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
  const reader = b => ({ size: b.length, read: async (o, l) => new Uint8Array(b.subarray(o, o + l)) });
  const keys = box('keys', Buffer.from([0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]));
  const mp4 = Buffer.concat([box('ftyp', s('qt  \0\0\0\0')), box('moov', keys)]);
  const t0 = Date.now(); await M.readMedia('a.mov', reader(mp4)); t('a damaged keys box does not loop', Date.now() - t0 < 2000);
  const xyz = Buffer.concat([box('ftyp', s('qt  \0\0\0\0')), box('moov', box('udta', box('©xyz', s('\0\x12\0\0+40.7-074.0/'), 0x7fffffff))), box('mdat', Buffer.alloc(64, 7))]);
  const r = await M.locationRanges('a.mov', reader(xyz)); t('a location box that claims too much is cut at the file', r.length === 1 && r[0][0] + r[0][1] <= xyz.length, JSON.stringify(r));
  const tiff = Buffer.alloc(64); tiff.write('II*\0', 'latin1'); tiff.writeUInt32LE(8, 4); tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x8825, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(26, 18); tiff.writeUInt16LE(1, 26); tiff.writeUInt16LE(2, 28); tiff.writeUInt16LE(5, 30); tiff.writeUInt32LE(0x0fffffff, 32); tiff.writeUInt32LE(44, 36);
  const app1 = Buffer.concat([s('Exif\0\0'), tiff]), jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, app1.length + 2]), app1, Buffer.alloc(100, 9)]);
  const g = await M.locationRanges('a.jpg', reader(jpg)); t('a GPS value that claims too much never reaches the picture', g.length === 2 && g.every(([o, n]) => o + n <= 6 + app1.length), JSON.stringify(g));
  let threw = false; await M.locationRanges('a.jpg', { size: 100, read: async () => { throw new Error('gone'); } }).catch(() => { threw = true; }); t('a file that cannot be read is an error, not "no location"', threw);
}
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0);
