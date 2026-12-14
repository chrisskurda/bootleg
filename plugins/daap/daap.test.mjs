// iTunes shared library (DAAP): the hash against the published value, the DMAP codec, and the whole source against a
// mock share that checks the validation the way iTunes 4.5–6.x do (tests/mock-daap.mjs). With BOOTLEG_DAAP_URL (and
// BOOTLEG_DAAP_PASS for a share with a password) it also reads a real share: server info, login, the music, playlists.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { md5, validation, decode, encode, get, listing, typesFrom, baseOf, itemFrom, daap } from './daap-logic.js';
import { startMockDaap } from '../../tests/mock-daap.mjs';

let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('ok', name); };
const net = (url, init = {}) => fetch(url, { headers: init.headers });

await t('MD5 matches the standard one, and the iTunes 4.5 variant differs only where it should', () => {
  for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'ü'.repeat(300)]) assert.equal(Buffer.from(md5(new TextEncoder().encode(s))).toString('hex'), crypto.createHash('md5').update(s).digest('hex'), `length ${s.length}`);
  assert.notEqual(Buffer.from(md5(new TextEncoder().encode('abc'), true)).toString('hex'), crypto.createHash('md5').update('abc').digest('hex'));
});

await t('the validation hash: the published test value, protocol 2 vs 3, and the request id', () => {
  assert.equal(validation(3, 'test://foo', 2, 0), '798A9D80B6F08E339603BE83E0FEAD03', 'libdmapsharing’s check value for (3, "test://foo", 2, 0)');
  assert.match(validation(2, '/server-info'), /^[0-9A-F]{32}$/);
  assert.notEqual(validation(2, '/login'), validation(3, '/login'), 'iTunes 4.2 and 4.5 hash differently');
  assert.notEqual(validation(3, '/login', 2, 1), validation(3, '/login', 2, 2), 'protocol 3 folds in the request id');
  assert.equal(validation(2, '/login', 2, 1), validation(2, '/login', 2, 2), 'protocol 2 ignores it');
});

await t('DMAP: round trip of nested containers, numbers, strings, versions and 64-bit ids', () => {
  const tree = [['msrv', [['mstt', 200], ['apro', [3, 0]], ['minm', 'Chris’s Music'], ['mslr', 1]]], ['mlcl', [['mlit', [['miid', 4000000000], ['mper', 'a1b2c3d4e5f60718'], ['astn', 7], ['asur', 80]]]]]];
  const back = decode(encode(tree));
  assert.deepEqual(back, tree);
  assert.equal(get(get(back, 'msrv'), 'minm'), 'Chris’s Music');
  assert.equal(listing(back).length, 1);
  assert.throws(() => decode(Uint8Array.from([0x6d, 0x73, 0x72, 0x76, 0, 0, 0, 9, 1])), /runs past/);
});

await t('a server’s content codes teach the decoder new types', () => {
  const code = s => ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0;
  const t = typesFrom([['mccr', [['mstt', 200], ['mdcl', [['mcnm', code('aeXX')], ['mcna', 'com.example.thing'], ['mcty', 9]]]]]]);
  assert.equal(t.aeXX, 9); assert.equal(t.minm, 9, 'the built-in ones stay');
});

await t('addresses: a bare host gets port 3689; daap:// and full URLs work', () => {
  assert.equal(baseOf('192.168.1.20'), 'http://192.168.1.20:3689');
  assert.equal(baseOf('oldmac.local:3690'), 'http://oldmac.local:3690');
  assert.equal(baseOf('daap://oldmac.local/'), 'http://oldmac.local:3689');
  assert.equal(baseOf(''), '');
});

await t('items: protected purchases and videos are left out; ids prefer the persistent id', () => {
  const m = (fmt, extra = []) => [['miid', 5], ['mper', '00000000000000ff'], ['minm', 'X'], ['asfm', fmt], ['astm', 61500], ['asur', 60], ...extra];
  assert.deepEqual(itemFrom(m('m4p')), { skip: 'protected' });
  assert.deepEqual(itemFrom(m('mov')), { skip: 'video' });
  assert.deepEqual(itemFrom(m('m4a', [['aeHV', 1]])), { skip: 'video' });
  const it = itemFrom(m('m4a')); assert.equal(it.id, 'p00000000000000ff'); assert.equal(it.iid, 5); assert.equal(it.duration, 61.5); assert.equal(it.rating, 3); assert.equal(it.suffix, 'm4a');
  assert.equal(itemFrom([['miid', 9], ['mper', '0000000000000000'], ['minm', 'Y']]).id, 'i9', 'no persistent id: the item id');
});

const audio = n => Buffer.from(Array.from({ length: n }, (_, i) => i & 255));
const tracks = [
  { iid: 11, per: 'a1b2c3d4e5f60001', title: 'Low Pressure', artist: 'The Isobars', album: 'Forecast', track: 1, ms: 61000, format: 'mp3', rating: 80, data: audio(5000) },
  { iid: 12, per: 'a1b2c3d4e5f60002', title: 'High Front', artist: 'The Isobars', album: 'Forecast', track: 2, ms: 59000, format: 'm4a', data: audio(4000) },
  { iid: 13, per: 'a1b2c3d4e5f60003', title: 'Bought Song', format: 'm4p', data: audio(10) },
  { iid: 14, per: 'a1b2c3d4e5f60004', title: 'A Video', format: 'm4v', data: audio(10) },
];
const playlists = [{ id: 5, name: 'Rainy Day', items: [12, 11, 13] }];

await t('connect, scan and playlists against a share that checks every request (iTunes 4.5+)', async () => {
  const m = await startMockDaap({ name: 'Old Mac', tracks, playlists }); const src = daap(net);
  try {
    const { config, title } = await src.connect({ host: m.url.replace('http://', '') });
    assert.equal(title, 'Old Mac'); assert.equal(config.major, 3); assert.equal(config.password, '');
    const ses = src.session(config), pages = []; for await (const p of src.scan(ses)) pages.push(p);
    const items = pages.flatMap(p => p.items);
    assert.deepEqual(items.map(i => i.title), ['Low Pressure', 'High Front']);
    assert.equal(items[0].rating, 4); assert.equal(items[0].duration, 61); assert.equal(items[1].suffix, 'm4a');
    assert.match(pages.at(-1).progress, /1 protected purchases, 1 videos skipped/);
    const pl = await src.playlists(ses); assert.deepEqual(pl, [{ id: '5', name: 'Rainy Day', owner: 'Old Mac', items: [items[1].id, items[0].id] }], 'the protected song is not in the copy');
    const runs = []; for (const l of m.log) { if (l.path === '/server-info') runs.push([]); runs.at(-1)?.push(+l.id || 0); }
    assert.ok(runs.length >= 1 && runs.every(r => r.every((x, i) => i === 0 || x > r[i - 1])), 'request ids go up within a session');
    // play: the proxy gets the song's URL and that request's own validation headers
    let asked = null; const viaProxy = daap(net, { proxy: async (url, headers) => { asked = { url, headers }; return 'http://127.0.0.1:1/p/tok'; } });
    const s2 = viaProxy.session(config); assert.equal(await viaProxy.mediaUrl(s2, items[0]), 'http://127.0.0.1:1/p/tok');
    assert.match(asked.url, /\/databases\/1\/items\/11\.mp3\?session-id=\d+$/);
    const r = await fetch(asked.url, { headers: { ...asked.headers, Range: 'bytes=100-199' } }); assert.equal(r.status, 206, 'the share accepts the headers handed to the proxy');
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())].slice(0, 3), [100, 101, 102]);
    // the blob fallback fetches with the headers too
    const f = await src.fetch(ses, src.streamUrl(ses, items[1])); assert.equal(f.status, 200); assert.equal((await f.arrayBuffer()).byteLength, 4000);
  } finally { await m.close(); }
});

await t('a forgotten session logs in again by itself', async () => {
  const m = await startMockDaap({ tracks, playlists }); const src = daap(net);
  try {
    const { config } = await src.connect({ host: m.url }); const ses = src.session(config);
    for await (const _ of src.scan(ses)); const first = ses.sid;
    m.forget();
    const pl = await src.playlists(ses); assert.equal(pl.length, 1); assert.notEqual(ses.sid, first, 'a new session');
  } finally { await m.close(); }
});

await t('iTunes 4.2 (protocol 2) shares: the older hash', async () => {
  const m = await startMockDaap({ apro: [2, 0], tracks: tracks.slice(0, 1) }); const src = daap(net);
  try { const { config } = await src.connect({ host: m.url }); assert.equal(config.major, 2); const ses = src.session(config); const all = []; for await (const p of src.scan(ses)) all.push(...p.items); assert.equal(all.length, 1); }
  finally { await m.close(); }
});

await t('passwords: asked for, wrong, right', async () => {
  const m = await startMockDaap({ password: 'sésame', tracks: tracks.slice(0, 1) }); const src = daap(net);
  try {
    await assert.rejects(src.connect({ host: m.url }), /asks for a password/);
    await assert.rejects(src.connect({ host: m.url, password: 'nope' }), /did not accept that password/);
    const { config } = await src.connect({ host: m.url, password: 'sésame' }); assert.equal(config.password, 'sésame');
    assert.deepEqual(src.secrets, ['password'], 'the password goes to the keychain, not the saved settings');
  } finally { await m.close(); }
});

await t('a share that refuses everyone but iTunes (7.0+) says why; something that isn’t DAAP says so', async () => {
  const src = daap(async () => ({ ok: false, status: 403, arrayBuffer: async () => new ArrayBuffer(0) }));
  await assert.rejects(src.connect({ host: 'newmac.local' }), /iTunes 7 and later only let iTunes/);
  const html = daap(async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('<html>hi</html>').buffer }));
  await assert.rejects(html.connect({ host: 'router.local' }), /not DAAP|does not look like/);
});

await t('discover lists shares found on this network', async () => {
  const src = daap(net, { browse: async type => (type === '_daap._tcp' ? [{ name: 'Old Mac', host: 'oldmac.local', addrs: ['192.168.1.20'], port: 3689, txt: { Password: 'true', 'Machine Name': 'Old Mac' } }] : []) });
  assert.deepEqual(await src.discover(), [{ label: 'Old Mac (password)', detail: '192.168.1.20', values: { host: '192.168.1.20:3689' } }]);
  assert.deepEqual(await daap(net).discover(), [], 'no browsing in the web build');
});

if (process.env.BOOTLEG_DAAP_URL) {
  await t('a real share: login, music, playlists (BOOTLEG_DAAP_URL)', async () => {
    const src = daap(net), { config, title } = await src.connect({ host: process.env.BOOTLEG_DAAP_URL, password: process.env.BOOTLEG_DAAP_PASS || '' });
    const ses = src.session(config), all = []; for await (const p of src.scan(ses)) all.push(...p.items);
    const pl = await src.playlists(ses).catch(e => e.message);
    console.log(`  ${title}: protocol ${config.major}, ${all.length} tracks, playlists: ${Array.isArray(pl) ? pl.length : pl}`);
    assert.ok(all.length > 0); await src.logout(ses);
  });
}
console.log(`daap: ${n} passed`);
