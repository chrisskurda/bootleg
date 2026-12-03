// Loopback-free checks of the smaller web modules: MD5, rating sync, add-on start/stop order, casting while skipping,
// offline sync requests that arrive mid-run, and server scans that fail half way.
import crypto from 'node:crypto';
import { md5 } from '../src/lib/sources/md5.js';
import { coverKey } from '../src/lib/cover-key.js';
import { rangeReader } from '../src/lib/source.js';
import { RemoteAnnotations } from '../src/lib/sources/annotations.js';
import { NotesStore, MemoryBackend } from '../src/lib/notes.js';
import { Extensions } from '../src/lib/extensions.js';
import { Outputs } from '../src/lib/outputs/manager.js';
import { registerOutput } from '../src/lib/outputs/plugin.js';
import { subsonic } from '../src/lib/sources/subsonic.js';
import { stemserver } from '../src/lib/sources/stemserver.js';
import { initOffline } from '../src/lib/offline-ui.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));

// ---- MD5 against Node's, around every padding boundary
const sizes = [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 70001];
t('md5 matches at every length', sizes.every(n => { const u = crypto.randomBytes(n + 3).subarray(3); return md5(new Uint8Array(u)) === crypto.createHash('md5').update(u).digest('hex'); }) && md5('abc') === '900150983cd24fb0d6963f7d28e17f72');

// ---- cover ids: the same strings as `cover_key` in src-tauri/src/tags.rs
const picture = Uint8Array.from({ length: 5000 }, (_, i) => (i * 31 + (i >> 8) + 7) & 255), changed = picture.slice(); changed[4999] ^= 1;
t('cover ids match the desktop reader\'s', coverKey(picture) === '5000:ha6df03fd' && coverKey(picture.subarray(0, 100)) === '100:hdb23aea1', coverKey(picture));
t('pictures with the same length and start get different ids', coverKey(picture) !== coverKey(changed));

// ---- ranged file reads
{
  const real = globalThis.fetch, body = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]); let status = 404;
  globalThis.fetch = async () => new Response(status === 404 ? 'not found' : body, { status });
  const reader = rangeReader('asset://x', body.length), refused = await reader.read(0, 4).then(() => false, () => true);
  t('an error page is not read as the file', refused);
  status = 200; t('a server that ignores the range still gives the asked bytes', (await reader.read(2, 3)).join() === '2,3,4');
  // as the desktop's file protocol does: a long range comes back in capped pieces
  let asked = 0; globalThis.fetch = async (u, o) => { asked++; const [from, to] = o.headers.Range.slice(6).split('-').map(Number); return new Response(body.slice(from, Math.min(to + 1, from + 3)), { status: 206 }); };
  t('a capped range answer is read to the end', (await reader.read(0, 8)).join() === '0,1,2,3,4,5,6,7' && asked === 3, String(asked));
  globalThis.fetch = real;
}

// ---- rating sync saves its memory once per run, not once per track
{
  const kvm = new Map(); let saves = 0; const kv = { get: (k, d) => (kvm.has(k) ? JSON.parse(kvm.get(k)) : d), set: (k, v) => { saves++; kvm.set(k, JSON.stringify(v)); } };
  const ra = new RemoteAnnotations({ notes: new NotesStore(new MemoryBackend()), kv, getPlugin: () => plugin, sessionOf: () => 1 }), plugin = { id: 'p', setRating: async () => {}, setStarred: async () => {} };
  const tracks = Array.from({ length: 50 }, (_, i) => ({ key: `file:p:c/${i}#`, item: { id: String(i), rating: i % 2 ? 4 : 0 } }));
  await ra.pull(plugin, 'c', 1, tracks); t('the first sync saves the memory once', saves === 1 && Object.keys(kv.get('remoteSeen.c', {})).length === 25, String(saves));
  saves = 0; await ra.pull(plugin, 'c', 1, tracks); t('a sync with nothing new saves nothing', saves === 0, String(saves));
}

// ---- add-ons: turned off while still starting means off; two starts are one
{
  globalThis.__ext = { on: 0, off: 0, gate: null };
  const entry = 'data:text/javascript,export async function activate(){ await globalThis.__ext.gate; globalThis.__ext.on++; return { stop(){ globalThis.__ext.off++; } }; }';
  const mem = {}, x = new Extensions({ store: { get: (k, d) => mem[k] ?? d, set: (k, v) => { mem[k] = v; } }, api: () => ({}) }); x.list = [{ id: 'e', entry, spec: '1.0' }];
  let open; globalThis.__ext.gate = new Promise(r => { open = r; });
  const a = x.setEnabled('e', true), b = x.start('e'), c = x.setEnabled('e', false); open(); await Promise.all([a, b, c]);
  t('turned off while starting: it ends up off, and was started once', !x.running.has('e') && globalThis.__ext.on === 1 && globalThis.__ext.off === 1, JSON.stringify(globalThis.__ext));
}

// ---- casting: skipping on while the first address is still being worked out sends only the newer track
{
  const sent = []; registerOutput({ id: 'fake', name: 'f', discover: async () => [], play: async (d, m) => sent.push(m.title), pause: async () => {}, resume: async () => {}, stop: async () => {}, seek: async () => {}, volume: async () => {} });
  const player = Object.assign(new EventTarget(), { item: { id: 1, title: 'one' }, playing: true, setLocalOutput() {}, pos: () => 0, dur: () => 1 });
  let slow; const out = new Outputs(player, { resolveUrl: item => (item.id === 1 ? new Promise(r => { slow = () => r({ url: 'a' }); }) : Promise.resolve({ url: 'b' })) });
  const sel = out.select({ plugin: 'fake', id: 'd' }); await tick(); player.item = { id: 2, title: 'two' }; player.dispatchEvent(new Event('change')); await tick(); slow(); await sel;
  t('the older track is not sent after the newer one', sent.join() === 'two', sent.join());
}

// ---- server scans: a dropped connection fails the scan (the library stays); an album the server says is gone is skipped
{
  let mode = 'gone'; globalThis.window = {}; const realFetch = globalThis.fetch;
  const json = o => new Response(JSON.stringify(o)), sr = o => json({ 'subsonic-response': { status: 'ok', ...o } });
  globalThis.fetch = async u => {
    if (u.includes('getAlbumList2')) return sr({ albumList2: { album: [{ id: 'a1' }, { id: 'a2' }] } });
    if (u.includes('getAlbum.view')) { if (u.includes('id=a2')) { if (mode === 'drop') throw new TypeError('network'); return json({ 'subsonic-response': { status: 'failed', error: { code: 70, message: 'not found' } } }); } return sr({ album: { song: [{ id: 's1', title: 'S' }] } }); }
    if (u.includes('api/v1/renders/')) { if (mode === 'drop') throw new TypeError('network'); return new Response('{"error":"no"}', { status: 404 }); }
    return json([{ dir: 'r1' }]);
  };
  const scan = async (p, ses) => { const out = []; for await (const page of p.scan(ses)) out.push(...page.items); return out; };
  const ses = subsonic.session({ url: 'http://127.0.0.1:9', username: 'u', token: 't', salt: 's' });
  t('an album the server no longer has is skipped', (await scan(subsonic, ses)).length === 1);
  mode = 'drop'; let threw = false; await scan(subsonic, ses).catch(() => { threw = true; }); t('a connection that drops mid-scan fails the scan', threw);
  const v1 = stemserver.session({ url: 'http://127.0.0.1:9', api: 1 }); threw = false; await scan(stemserver, v1).catch(() => { threw = true; }); mode = 'gone';
  t('…for an old stem server too, which still skips a render it cannot describe', threw && (await scan(stemserver, v1)).length === 0);
  // one album the server cannot give (its own error, a garbled answer): the rest is read, and nothing may be removed
  const partialOf = async () => { const { scanConnection } = await import('../src/lib/sources/remote.js'); return scanConnection({ ...subsonic, streamUrl: () => '' }, ses, 'c'); };
  const mockFetch = globalThis.fetch;
  for (const [what, answer] of [['a server error', () => new Response('x', { status: 500 })], ['a garbled answer', () => new Response('NaN')]]) {
    globalThis.fetch = async u => u.includes('id=a2') ? answer() : mockFetch(u);
    const got = await partialOf().catch(e => e.message);
    t(`${what} on one album makes the scan partial, not failed`, got.length === 1 && got.partial === true, String(got.length ?? got));
  }
  globalThis.fetch = mockFetch; mode = 'gone'; t('a scan with only vanished albums is complete', !(await partialOf()).partial);
  const { indexAfterScan } = await import('../src/lib/sources/remote.js');
  const kept = await indexAfterScan({ indexes: async () => [{ root: 'r', entries: [{ path: 'r/old' }] }] }, 'r', Object.assign([], { partial: true }));
  t('a partial scan keeps the earlier index entries', kept.length === 1 && kept[0].path === 'r/old');
  globalThis.fetch = realFetch; delete globalThis.window;
}

// ---- offline: a rule added while a sync is downloading is applied when that run ends
{
  const calls = []; let finish; const info = { entries: [], used: 0, free: 0, dir: '' };
  globalThis.window = { __TAURI__: { core: { Channel: class {}, convertFileSrc: p => p, invoke: async c => { calls.push(c); if (c === 'offline_fetch') return new Promise(r => { finish = () => r([]); }); return info; } } } };
  const src = n => ({ kind: 'tauri', path: '/n/' + n, size: 1 }), tracks = ['a', 'b'].map(n => ({ id: n, kind: 'track', title: n, src: src(n) }));
  const mem = { offline: { on: true, rules: [{ type: 'track', key: '/n/a' }] } }, realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...a) => (ms >= 20000 ? 0 : realTimeout(f, ms >= 1000 ? 5 : ms, ...a));      // no start-up sync; "soon" is soon
  const off = initOffline({ h: () => ({}), lib: { tracks, renders: [], albums: () => [] }, notes: { playlists: async () => [], export: async () => ({ tracks: [] }) }, keyOf: x => x.src.path, toast: () => {}, plural: n => String(n), store: { get: (k, d) => mem[k] ?? d, set: (k, v) => { mem[k] = v; } }, getPlugin: () => null, sessionOf: () => null });
  const run = off.sync({ quiet: true }); await tick(); off.toggle({ type: 'track', key: '/n/b' }); await tick(20); finish(); await run; await tick(40);
  t('the later rule is fetched by a second run', calls.filter(c => c === 'offline_fetch').length === 2, calls.join()); finish(); await tick();
  globalThis.setTimeout = realTimeout; delete globalThis.window;
}
console.log(bad ? `\n${bad} FAILED` : '\nall web media tests pass'); process.exit(bad ? 1 : 0);
