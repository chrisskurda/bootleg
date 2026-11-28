// Device playlists (src/lib/device-playlists.js): merging, the store round trip, renames, and finding music to add.
import assert from 'node:assert/strict';
import { ALL, forDevice, mergeKeys, addTo, ensure, rename, findMusic } from '../src/lib/device-playlists.js';

let failed = 0;
const test = async (name, f) => { try { await f(); console.log('PASS ', name); } catch (e) { failed++; console.log('FAIL ', name, '\n', e); } };

function memStore() {
  const m = new Map();
  return { async playlists() { return [...m.values()]; }, async savePlaylist(p) { const q = { ...p, updated: Date.now() }; m.set(p.id, q); return q; } };
}

await test('merging keeps order and skips keys already there', () => {
  assert.deepEqual(mergeKeys(['a', 'b'], ['b', 'c', 'c', '', 'd']), { items: ['a', 'b', 'c', 'd'], added: 2 });
});

await test('adding makes the playlist once, then only adds what is new', async () => {
  const s = memStore(), t = forDevice({ id: 'pod-1', name: 'Razr' });
  assert.equal(t.name, 'On Razr');
  assert.equal((await addTo(s, t, ['x', 'y'])).added, 2);
  assert.equal((await addTo(s, t, ['y', 'z'])).added, 1);
  assert.deepEqual((await s.playlists())[0].items, ['x', 'y', 'z']);
  assert.equal((await addTo(s, ALL, [])).playlist.name, 'All devices');
});

await test('ensure keeps a playlist the user renamed', async () => {
  const s = memStore();
  await s.savePlaylist({ id: ALL.id, name: 'Everywhere', items: ['k'] });
  assert.equal(await ensure(s, ALL), 'Everywhere');
  assert.deepEqual((await s.playlists())[0].items, ['k']);
});

await test('a device rename renames its playlist and says what to swap', async () => {
  const s = memStore(), dev = { id: 'pod-1', name: 'Razr' };
  await ensure(s, forDevice(dev));
  assert.deepEqual(await rename(s, dev, 'Flip'), { from: 'On Razr', to: 'On Flip' });
  assert.equal(await rename(s, dev, 'Flip'), null);
});

await test('finding artists, albums and tracks', () => {
  const tracks = [
    { title: 'Tech Noir', artist: 'GUNSHIP', album: 'GUNSHIP' },
    { title: 'Art3mis & Parzival', artist: 'GUNSHIP', album: 'Dark All Day' },
    { title: 'Dark All Day', artist: 'GUNSHIP', album: 'Dark All Day' },
    { title: 'Café', artist: 'Someone Else', albumArtist: 'Various', album: 'Mix' },
  ];
  const r = findMusic(tracks, 'gunship');
  assert.deepEqual(r.artists.map(a => [a.name, a.tracks.length]), [['GUNSHIP', 3]]);
  assert.deepEqual(r.albums.map(a => a.name), ['GUNSHIP', 'Dark All Day']);      // "gunship dark" style matches too
  assert.deepEqual(findMusic(tracks, 'dark all').albums.map(a => a.tracks.length), [2]);
  assert.deepEqual(findMusic(tracks, 'cafe').tracks.map(t => t.title), ['Café']);
  assert.deepEqual(findMusic(tracks, 'someone').artists.map(a => a.name), ['Someone Else']);
  assert.deepEqual(findMusic(tracks, '  '), { artists: [], albums: [], tracks: [] });
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all device playlist tests pass');
