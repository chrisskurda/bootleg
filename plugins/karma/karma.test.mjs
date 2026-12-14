// Rio Karma source: the Karma's file details → tracks and playlists, and the source against a mocked `api.native`
// (the protocol itself is tested in Rust against the simulated Karma: plugins/karma/native/tests/karma.rs).
import assert from 'node:assert/strict';
import { records, str, unescape, playlistFids, itemFrom, playlistsFrom, karma, fromB64 } from './karma-logic.js';

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const enc = new TextEncoder();
// the Karma's escaping (as pearl.rs `escape`): \\, \n, \xHH for other control bytes; everything else raw
const escape = b => { const o = []; for (const c of b) { if (c === 92) o.push(92, 92); else if (c === 10) o.push(92, 110); else if (c >= 32) o.push(c); else o.push(...enc.encode('\\x' + c.toString(16).toUpperCase().padStart(2, '0'))); } return Uint8Array.from(o); };
const pl = fids => { const b = new Uint8Array(4 + fids.length * 8), v = new DataView(b.buffer); v.setUint32(0, 767, true); fids.forEach((f, i) => { v.setUint32(4 + i * 8, f, true); v.setUint32(8 + i * 8, 1, true); }); return escape(b); };
const file = props => [...Object.entries(props).flatMap(([k, v]) => [...enc.encode(k + '='), ...(v instanceof Uint8Array ? v : enc.encode(String(v))), 10]), 10];
// fid 266 makes the playlist bytes hold a \n (0x0A) and fid 0x91 a byte over 0x7F: both must survive
const DETAILS = Uint8Array.from([
  ...file({ fid: 272, type: 'tune', title: 'Low Pressure', artist: 'The Isobars', source: 'Forecast', genre: 'Ambient', year: 2004, tracknr: 1, codec: 'flac', duration: 61500, length: 300001, play_count: 12, play_last: 1100000000, fid_generation: 3 }),
  ...file({ fid: 266, type: 'tune', title: 'Ünïcode Söng', artist: 'unTagged', source: '[karmalib 0.4]', codec: 'mp3', bitrate: 'vs192', length: 1000 }),
  ...file({ fid: 0x91, type: 'tune', title: 'Ogg', codec: 'vorbis', bitrate: 'fs128', length: 2000 }),
  ...file({ fid: 320, type: 'taxi', title: 'notes.txt', codec: 'taxi', length: 5 }),
  ...file({ fid: 304, type: 'playlist', title: 'Commute', playlist: pl([266, 272, 0x91, 9999]) }),
]);
const b64 = b => Buffer.from(b).toString('base64');

await t('details: one record per file, values as bytes, untagged fields empty', () => {
  const recs = records(DETAILS);
  assert.equal(recs.length, 5);
  assert.equal(str(recs[0], 'title'), 'Low Pressure'); assert.equal(str(recs[1], 'title'), 'Ünïcode Söng');
  assert.equal(str(recs[1], 'artist'), '', '"unTagged" from Linux upload tools is no artist'); assert.equal(str(recs[1], 'source'), '');
});

await t('tunes become items; playlists and data files do not', () => {
  const items = records(DETAILS).map(itemFrom).filter(Boolean);
  assert.deepEqual(items.map(i => i.title), ['Low Pressure', 'Ünïcode Söng', 'Ogg']);
  const [a, b, c] = items;
  assert.deepEqual({ id: a.id, fid: a.fid, album: a.album, track: a.track, year: a.year, duration: a.duration, size: a.size, suffix: a.suffix, playCount: a.playCount, lastPlayed: a.lastPlayed, changed: a.changed },
    { id: '272', fid: 272, album: 'Forecast', track: 1, year: 2004, duration: 61.5, size: 300001, suffix: 'flac', playCount: 12, lastPlayed: 1100000000000, changed: 3 });
  assert.equal(b.bitrate, 192); assert.equal(b.suffix, 'mp3'); assert.equal(b.duration, undefined, 'no duration given: unknown, not zero');
  assert.equal(c.suffix, 'ogg'); assert.equal(c.bitrate, 128); assert.equal(c.codec, 'vorbis');
});

await t('playlists: escaped binary, in order, only tunes that exist', () => {
  assert.deepEqual([...unescape(enc.encode('a\\\\b\\nc\\x01\\x1F'))], [97, 92, 98, 10, 99, 1, 31]);
  assert.deepEqual(playlistFids(pl([266, 272])), [266, 272]);
  assert.deepEqual(playlistsFrom(records(DETAILS)), [{ id: '304', name: 'Commute', owner: 'Rio Karma', items: ['266', '272', '145'] }], 'the fid the Karma no longer has is dropped');
});

function nativeMock({ password = '' } = {}) {
  const calls = [];
  return { calls, invoke: async (cmd, a = {}) => {
    calls.push([cmd, a]);
    if (cmd === 'discover') return [{ host: '192.168.1.40', port: 8302, server: 'Rio Karma' }, { host: '10.0.0.9', port: 4444, server: '' }];
    if ((a.password || '') !== password) throw new Error('the Karma did not let bootleg read it: check the password (set in Rio Music Manager)');
    if (cmd === 'device') return { name: 'Rio Karma', version: '1.68', storages: 1, files: 4 };
    if (cmd === 'details') return { settings: b64(enc.encode('device_generation=7\n')), details: b64(DETAILS) };
    if (cmd === 'open_stream') return 'abc123';
    if (cmd === 'close') return null;
    throw new Error('unknown ' + cmd);
  } };
}

await t('connect, scan, playlists and play through the native part', async () => {
  const nat = nativeMock(), fetched = []; const src = karma(nat, { media: async id => `http://127.0.0.1:9/s/${id}`, fetch: async (u, i) => { fetched.push(u); return { ok: true, status: 206 }; } });
  const { config, title } = await src.connect({ host: ' karma://192.168.1.40/ ' });
  assert.equal(title, 'Rio Karma'); assert.deepEqual(config, { host: '192.168.1.40', password: '', name: 'Rio Karma' });
  const ses = src.session(config), pages = []; for await (const p of src.scan(ses)) pages.push(p);
  const items = pages.flatMap(p => p.items); assert.equal(items.length, 3); assert.equal(ses.generation, '7');
  assert.deepEqual((await src.playlists(ses))[0].items, ['266', '272', '145']);
  assert.equal(nat.calls.filter(c => c[0] === 'details').length, 1, 'playlists come from the details the scan read');
  assert.equal(await src.mediaUrl(ses, items[0]), 'http://127.0.0.1:9/s/abc123');
  assert.deepEqual(nat.calls.find(c => c[0] === 'open_stream')[1], { host: '192.168.1.40', password: '', fid: 272, size: 300001, codec: 'flac' });
  const u = src.streamUrl(ses, items[0]); assert.equal(u, 'karma://192.168.1.40/272.flac?size=300001&codec=flac');
  assert.equal((await src.fetch(ses, u, { headers: { Range: 'bytes=0-1' } })).status, 206); assert.deepEqual(fetched, ['http://127.0.0.1:9/s/abc123'], 'the blob fallback reads the same stream');
  assert.deepEqual(src.secrets, ['password']);
});

await t('a password: wrong is refused with the reason; right is kept for the keychain', async () => {
  const src = karma(nativeMock({ password: 'sesame' }));
  await assert.rejects(src.connect({ host: '192.168.1.40' }), /password/);
  const { config } = await src.connect({ host: '192.168.1.40', password: 'sesame' }); assert.equal(config.password, 'sesame');
});

await t('find on this network; the web build cannot play', async () => {
  const src = karma(nativeMock());
  assert.deepEqual(await src.discover(), [{ label: 'Rio Karma at 192.168.1.40', detail: 'Rio Karma', values: { host: '192.168.1.40' } }, { label: 'Rio Karma at 10.0.0.9', detail: '', values: { host: '10.0.0.9:4444' } }]);
  await assert.rejects(src.mediaUrl(src.session({ host: 'x' }), { fid: 16, size: 1, codec: 'mp3' }), /desktop app/);
  await assert.rejects(karma(nativeMock()).connect({ host: '' }), /address/);
});

await t('an empty Karma says so', async () => {
  const src = karma({ invoke: async cmd => (cmd === 'details' ? { settings: '', details: '' } : {}) }), pages = [];
  for await (const p of src.scan(src.session({ host: 'x' }))) pages.push(p);
  assert.deepEqual(pages, [{ items: [], progress: 'The Karma has no music' }]); assert.deepEqual([...fromB64('')], []);
});
console.log(`karma: ${n} passed`);
