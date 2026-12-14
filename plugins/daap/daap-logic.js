// iTunes shared library source (DAAP; docs/plugins/SHARES.md): the library source contract (src/lib/sources/plugin.js)
// over the Digital Audio Access Protocol that iTunes used for "Share my library on my local network". Read-only: a DAAP
// share lists, plays and has playlists; nothing can be changed on it. `net` is a fetch (api.net.fetch: no CORS limits on
// the desktop). No DOM here.
//
// What old iTunes checks (4.2 to 6.x): every request carries Client-DAAP-Validation, a hash of the request's path. The
// algorithm was worked out by David Hammerton for libopendaap (2004) and is kept in GNOME's libdmapsharing; this is our
// own implementation of it (no code copied). iTunes 7.0 and later changed the check (a certificate exchange no one has
// published), so they answer 403 to anything that isn't iTunes: those shares can't be read. Third-party DAAP servers
// (OwnTone/forked-daapd, Firefly, a NAS "iTunes server") don't check at all.
//
// The password, when a share has one, is sent with every login (HTTP Basic), so it is kept, in the system keychain.

// ── MD5, and the variant iTunes 4.5+ uses (one round constant differs: K[27] = 0x445a14ed) ──────────────────────────
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
const K45 = K.map((v, i) => (i === 27 ? 0x445a14ed : v));
export function md5(bytes, apple = false) {
  const k = apple ? K45 : K, n = bytes.length, words = (((n + 8) >>> 6) + 1) * 16, m = new Uint32Array(words);
  for (let i = 0; i < n; i++) m[i >> 2] |= bytes[i] << ((i & 3) * 8);
  m[n >> 2] |= 0x80 << ((n & 3) * 8); m[words - 2] = (n * 8) >>> 0; m[words - 1] = Math.floor(n / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < words; o += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      const r = i >> 4; let f, g;
      if (r === 0) { f = (b & c) | (~b & d); g = i; } else if (r === 1) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (r === 2) { f = b ^ c ^ d; g = (3 * i + 5) & 15; } else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const x = (a + f + k[i] + m[o + g]) | 0, s = S[r * 4 + (i & 3)], t = d; d = c; c = b; b = (b + ((x << s) | (x >>> (32 - s)))) | 0; a = t;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16); [a0, b0, c0, d0].forEach((v, j) => { for (let i = 0; i < 4; i++) out[j * 4 + i] = (v >>> (8 * i)) & 255; });
  return out;
}
const utf8 = s => new TextEncoder().encode(s);
const HEX = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('').toUpperCase();

// ── Client-DAAP-Validation ────────────────────────────────────────────────────────────────────────────────────────
// Each of 256 seeds is the MD5 of eight strings, each picked by one bit of its index; iTunes 4.2 (protocol 2) and
// 4.5+ (protocol 3) use different string pairs and the 4.5 seeds use the variant MD5.
const SEEDS2 = [['Accept-Language', 'user-agent', 0x80], ['max-age', 'Authorization', 0x40], ['Client-DAAP-Version', 'Accept-Encoding', 0x20], ['daap.protocolversion', 'daap.songartist', 0x10],
  ['daap.songcomposer', 'daap.songdatemodified', 0x08], ['daap.songdiscnumber', 'daap.songdisabled', 0x04], ['playlist-item-spec', 'revision-number', 0x02], ['session-id', 'content-codes', 0x01]];
const SEEDS3 = [['eqwsdxcqwesdc', 'op[;lm,piojkmn', 0x40], ['876trfvb 34rtgbvc', '=-0ol.,m3ewrdfv', 0x20], ['87654323e4rgbv ', '1535753690868867974342659792', 0x10], ['Song Name', 'DAAP-CLIENT-ID:', 0x08],
  ['111222333444555', '4089961010', 0x04], ['playlist-item-spec', 'revision-number', 0x02], ['session-id', 'content-codes', 0x01], ['IUYHGFDCXWEDFGHN', 'iuytgfdxwerfghjm', 0x80]];
const seeds = new Map();
const seed = (v3, i) => { const key = `${v3 ? 3 : 2}:${i}`; if (!seeds.has(key)) seeds.set(key, HEX(md5(utf8((v3 ? SEEDS3 : SEEDS2).map(([on, off, bit]) => (i & bit ? on : off)).join('')), v3))); return seeds.get(key); };
const SALT = 'Copyright 2003 Apple Computer, Inc.';
/** The validation hash for a request `path` (with its query), for a server of protocol `major` (3 = iTunes 4.5+). */
export function validation(major, path, select = 2, requestId = 0) {
  const v3 = major === 3;
  return HEX(md5(utf8(path + SALT + seed(v3, select) + (v3 && requestId ? String(requestId) : '')), v3));
}

// ── DMAP: tagged binary (4-letter code, 4-byte big-endian length, payload) ────────────────────────────────────────────
// Types (as /content-codes gives them): 1 byte, 2 ubyte, 3 short, 4 ushort, 5 int, 6 uint, 7 long, 8 ulong, 9 string,
// 10 date, 11 version, 12 container. The codes bootleg reads; a server's own /content-codes adds the rest.
export const TYPES = {
  msrv: 12, mstt: 5, msts: 9, mpro: 11, apro: 11, minm: 9, mslr: 1, mstm: 5, msal: 1, msau: 1, msup: 1, mspi: 1, msex: 1, msbr: 1, msqy: 1, msix: 1, msrs: 1, msdc: 5,
  mlog: 12, mlid: 5, mupd: 12, musr: 5, avdb: 12, adbs: 12, aply: 12, apso: 12, mlcl: 12, mlit: 12, muty: 1, mtco: 5, mrco: 5, miid: 5, mper: 8, mimc: 5, mctc: 5, mikd: 1, mcti: 5, mpco: 5,
  mccr: 12, mdcl: 12, mcnm: 5, mcna: 9, mcty: 3, mcon: 12, mudl: 12,
  asal: 9, asar: 9, asaa: 9, asgn: 9, ascm: 9, ascp: 9, asfm: 9, asdt: 9, asul: 9, astm: 5, astn: 3, astc: 3, asdn: 3, asdc: 3, asyr: 3, assz: 5, asbr: 3, assr: 5, asur: 1, asdm: 10, asda: 10, asco: 1, asdb: 1, asbt: 3, abpl: 1,
  aeSP: 1, aeHV: 1, aeMK: 5, aePS: 1,
};
const WIDTH = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 8, 8: 8, 10: 4, 11: 4 };
/** Decodes DMAP bytes into `[[code, value], …]`: containers nest, numbers are numbers (8-byte ones a hex string), versions `[major, minor]`. */
export function decode(bytes, types = TYPES, from = 0, to = bytes.length) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [], dec = new TextDecoder();
  let p = from;
  while (p + 8 <= to) {
    const code = String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]), len = v.getUint32(p + 4), s = p + 8, e = s + len;
    if (e > to) throw new Error(`DMAP: “${code}” runs past its container`);
    const t = types[code] ?? guess(len);
    let val;
    if (t === 12) val = decode(bytes, types, s, e);
    else if (t === 9) val = dec.decode(bytes.subarray(s, e));
    else if (t === 11 && len === 4) val = [v.getUint16(s), v.getUint8(s + 2)];
    else if (len === 1) val = t === 1 ? v.getInt8(s) : v.getUint8(s);
    else if (len === 2) val = t === 3 ? v.getInt16(s) : v.getUint16(s);
    else if (len === 4) val = v.getUint32(s);
    else if (len === 8) val = HEX(bytes.subarray(s, e)).toLowerCase();
    else val = bytes.slice(s, e);
    out.push([code, val]); p = e;
  }
  return out;
}
const guess = len => (len === 1 ? 2 : len === 2 ? 4 : len === 4 ? 6 : len === 8 ? 8 : 0);
/** Encodes `[[code, value], …]` (the mock server and the tests use it). */
export function encode(nodes, types = TYPES) {
  const parts = [];
  for (const [code, val] of nodes) {
    const t = types[code] ?? (Array.isArray(val) ? 12 : typeof val === 'string' ? 9 : 5);
    let body;
    if (t === 12) body = encode(val, types);
    else if (t === 9) body = utf8(String(val));
    else if (t === 11) { body = new Uint8Array(4); body[0] = val[0] >> 8; body[1] = val[0] & 255; body[2] = val[1] || 0; }
    else if (WIDTH[t] === 8) { const h = typeof val === 'string' ? val.padStart(16, '0') : BigInt(val).toString(16).padStart(16, '0'); body = Uint8Array.from(h.match(/../g), x => parseInt(x, 16)); }
    else { const w = WIDTH[t] || 4; body = new Uint8Array(w); let x = Number(val) >>> 0; if (w === 1) x &= 255; for (let i = w - 1; i >= 0; i--) { body[i] = x & 255; x = Math.floor(x / 256); } }
    const head = new Uint8Array(8); for (let i = 0; i < 4; i++) head[i] = code.charCodeAt(i); new DataView(head.buffer).setUint32(4, body.length); parts.push(head, body);
  }
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0)); let p = 0; for (const b of parts) { out.set(b, p); p += b.length; } return out;
}
export const get = (list, code) => list?.find(([c]) => c === code)?.[1];
export const listing = (root, code = 'mlcl') => (get(root, code) || []).filter(([c]) => c === 'mlit').map(([, v]) => v);
/** A server's /content-codes answer as a types table (merged over the built-in one). */
export function typesFrom(root) {
  const t = { ...TYPES };
  for (const [c, d] of get(root, 'mccr') || []) if (c === 'mdcl') { const n = get(d, 'mcnm'), ty = get(d, 'mcty'); if (typeof n === 'number' && ty) t[String.fromCharCode(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255)] = ty; }
  return t;
}

// ── The source ────────────────────────────────────────────────────────────────────────────────────────────────────
export const PORT = 3689;
/** `host`, `host:port` or an http address → the share's base URL. */
export function baseOf(host) {
  let s = String(host || '').trim().replace(/\/+$/, ''); if (!s) return '';
  if (/^daap:\/\//i.test(s)) s = 'http://' + s.slice(7);
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const u = new URL(s); if (!u.port) u.port = String(PORT); return `${u.protocol}//${u.host}`;
}
// What iTunes shares that a web player can't play: purchases with FairPlay, and videos (iTunes 4.8+).
const PROTECTED = new Set(['m4p', 'm4b']), VIDEO = new Set(['m4v', 'mov', 'mp4', 'avi']);
const META = ['dmap.itemid', 'dmap.itemname', 'dmap.itemkind', 'dmap.persistentid', 'daap.songalbum', 'daap.songartist', 'daap.songalbumartist', 'daap.songgenre', 'daap.songyear',
  'daap.songtracknumber', 'daap.songdiscnumber', 'daap.songtime', 'daap.songsize', 'daap.songformat', 'daap.songbitrate', 'daap.songdatemodified', 'daap.songuserrating', 'daap.songcomposer', 'com.apple.itunes.has-video'].join(',');
const PAGE = 500;
const b64 = s => { const b = utf8(s); let bin = ''; for (const x of b) bin += String.fromCharCode(x); return btoa(bin); };

/** An Item from one `mlit` of a song listing (or null for what can't be played here). */
export function itemFrom(m) {
  const iid = get(m, 'miid'); if (iid == null) return null;
  const fmt = String(get(m, 'asfm') || 'mp3').toLowerCase();
  if (PROTECTED.has(fmt) || VIDEO.has(fmt) || get(m, 'aeHV') === 1) return { skip: PROTECTED.has(fmt) ? 'protected' : 'video' };
  const per = get(m, 'mper'), ur = get(m, 'asur');
  return { id: per && /[1-9a-f]/.test(per) ? 'p' + per : 'i' + iid, iid, title: get(m, 'minm') || 'Untitled', artist: get(m, 'asar') || '', albumArtist: get(m, 'asaa') || '', album: get(m, 'asal') || '',
    genre: get(m, 'asgn') || '', year: get(m, 'asyr') || '', track: get(m, 'astn') || 0, disc: get(m, 'asdn') || 0, duration: get(m, 'astm') ? get(m, 'astm') / 1000 : undefined,
    size: get(m, 'assz') || 0, suffix: fmt, bitrate: get(m, 'asbr') || 0, changed: get(m, 'asdm') || 0, ...(ur ? { rating: Math.round(ur / 20) } : {}) };
}

export function daap(net, { version = '0.1.0', proxy = null, browse = null } = {}) {
  const UA = `bootleg/${version}`;
  const session = config => ({ config, base: baseOf(config.host), major: config.major || 2, sid: 0, rev: 0, db: 0, req: 0, types: TYPES, ids: new Map(), logging: null });

  const headers = (ses, path) => {
    const id = ++ses.req, h = { Accept: '*/*', 'Client-DAAP-Version': '3.0', 'Client-DAAP-Access-Index': '2', 'Client-DAAP-Validation': validation(ses.major, path, 2, id), 'Client-DAAP-Request-ID': String(id), 'User-Agent': UA };
    if (ses.config.password) h.Authorization = 'Basic ' + b64('bootleg:' + ses.config.password);
    return h;
  };
  async function raw(ses, path, extra = {}) {
    let r; try { r = await net(ses.base + path, { headers: { ...headers(ses, path), ...extra } }); }
    catch (e) { throw new Error(`Could not reach the share (${e.message || e})`); }
    return r;
  }
  function refused(r, ses) {
    if (r.status === 401) return new Error(ses.config.password ? 'The share did not accept that password' : 'This share asks for a password');
    if (r.status === 403) return Object.assign(new Error('The share refused bootleg (403). iTunes 7 and later only let iTunes read their shares; iTunes 4.x–6.x and other DAAP servers work.'), { status: 403 });
    if (r.status === 503) return new Error('The share is busy or has too many listeners (503); try again later');
    return new Error(`The share answered ${r.status}`);
  }
  async function dmap(ses, path) {
    const r = await raw(ses, path); if (!r.ok) throw refused(r, ses);
    const b = new Uint8Array(await r.arrayBuffer()); let d;
    try { d = decode(b, ses.types); } catch { d = null; }
    if (!d?.length) throw new Error('The share’s answer was not DAAP');
    return d;
  }
  // Login: server-info (which protocol, so which hash), content codes, a session, the revision and the music database.
  async function login(ses) {
    const info = get(await dmap(ses, '/server-info'), 'msrv'); if (!info) throw new Error('That does not look like an iTunes share');
    ses.major = (get(info, 'apro') || [2, 0])[0]; ses.name = get(info, 'minm') || '';
    try { ses.types = typesFrom(await dmap(ses, '/content-codes')); } catch { ses.types = TYPES; }
    const lg = get(await dmap(ses, '/login'), 'mlog'); ses.sid = get(lg, 'mlid'); if (!ses.sid) throw new Error('The share did not open a session');
    ses.rev = get(get(await dmap(ses, `/update?session-id=${ses.sid}&revision-number=1`), 'mupd'), 'musr') || 1;
    const dbs = listing(get(await dmap(ses, `/databases?session-id=${ses.sid}&revision-number=${ses.rev}`), 'avdb'));
    ses.db = get(dbs[0], 'miid'); ses.items = get(dbs[0], 'mimc') || 0; if (!ses.db) throw new Error('The share has no library');
    return ses;
  }
  const ensure = ses => (ses.sid ? Promise.resolve(ses) : (ses.logging ||= login(ses).finally(() => { ses.logging = null; })));
  // A request inside the session; an expired session (iTunes drops idle ones) logs in once more.
  async function call(ses, build) {
    await ensure(ses);
    try { return await dmap(ses, build(ses)); }
    catch (e) { if (e.status !== 403 || !ses.sid) throw e; ses.sid = 0; await ensure(ses); return dmap(ses, build(ses)); }
  }
  const songPath = (ses, item) => `/databases/${ses.db}/items/${item.iid}.${item.suffix || 'mp3'}?session-id=${ses.sid}`;
  const fromUrl = url => { const m = /\/items\/(\d+)\.([a-z0-9]+)/i.exec(url || ''); return m ? { iid: +m[1], suffix: m[2] } : null; };

  return {
    id: 'daap', name: 'iTunes shared library (DAAP)', description: 'Music shared from iTunes 4.x–6.x on another computer ("Share my library on my local network"), or from a DAAP server such as OwnTone. Read-only.',
    fields: [
      { key: 'host', label: 'Share address', type: 'text', required: true, placeholder: '192.168.1.20 or name.local', hint: 'The computer sharing its library (port 3689 unless you give another). "Find on this network" lists the shares it can see.' },
      { key: 'password', label: 'Password', type: 'password', hint: 'Only if the share asks for one. iTunes sends it with every login, so it is kept, in the system keychain.' },
    ],
    secrets: ['password'], cors: false,
    async discover() {
      if (!browse) return [];
      return (await browse('_daap._tcp')).map(f => ({ label: f.name + (String(f.txt?.Password).toLowerCase() === 'true' ? ' (password)' : ''), detail: f.addrs?.[0] || f.host, values: { host: `${f.addrs?.[0] || f.host}:${f.port}` } }));
    },
    async connect(v) {
      const host = baseOf(v.host); if (!host) throw new Error('Give the share’s address');
      const ses = await login(session({ host, password: v.password || '' }));
      return { config: { host, password: v.password || '', major: ses.major, name: ses.name }, title: ses.name || new URL(host).hostname };
    },
    session,
    async *scan(ses, { signal } = {}) {
      const all = listing(get(await call(ses, s => `/databases/${s.db}/items?type=music&meta=${META}&session-id=${s.sid}&revision-number=${s.rev}`), 'adbs'));
      if (signal?.aborted) return;
      const skipped = { protected: 0, video: 0 }; let out = [];
      ses.ids = new Map();
      for (let i = 0; i < all.length; i++) {
        const it = itemFrom(all[i]); if (!it) continue; if (it.skip) { skipped[it.skip]++; continue; }
        ses.ids.set(it.iid, it.id); out.push(it);
        if (out.length === PAGE) { yield { items: out, progress: `Reading the share… ${i + 1} of ${all.length}` }; out = []; if (signal?.aborted) return; }
      }
      const note = [skipped.protected && `${skipped.protected} protected purchases`, skipped.video && `${skipped.video} videos`].filter(Boolean).join(', ');
      yield { items: out, progress: `${all.length} on the share` + (note ? ` (${note} skipped: they can't play here)` : '') };
    },
    streamUrl: (ses, item) => ses.base + songPath(ses, item),
    // What the player loads: through the loopback proxy, which sends this request's validation headers (desktop).
    async mediaUrl(ses, item) { await ensure(ses); const path = songPath(ses, item), url = ses.base + path; return proxy ? proxy(url, headers(ses, path)) : url; },
    async fetch(ses, url, init = {}) {
      await ensure(ses); const it = fromUrl(url); const path = it ? songPath(ses, it) : url.replace(ses.base, '');
      return net(ses.base + path, { ...init, headers: { ...(init.headers || {}), ...headers(ses, path) } });
    },
    async playlists(ses) {
      const lists = listing(get(await call(ses, s => `/databases/${s.db}/containers?meta=dmap.itemid,dmap.itemname,dmap.persistentid,daap.baseplaylist,com.apple.itunes.smart-playlist&session-id=${s.sid}&revision-number=${s.rev}`), 'aply'));
      if (!ses.ids.size) for (const m of listing(get(await call(ses, s => `/databases/${s.db}/items?type=music&meta=dmap.itemid,dmap.persistentid,daap.songformat&session-id=${s.sid}&revision-number=${s.rev}`), 'adbs'))) { const it = itemFrom(m); if (it && !it.skip) ses.ids.set(it.iid, it.id); }
      const out = [];
      for (const p of lists) {
        if (get(p, 'abpl') === 1) continue;        // the whole library, not a playlist
        const id = get(p, 'miid'), rows = listing(get(await call(ses, s => `/databases/${s.db}/containers/${id}/items?meta=dmap.itemid,dmap.containeritemid&session-id=${s.sid}&revision-number=${s.rev}`), 'apso'));
        out.push({ id: String(id), name: get(p, 'minm') || 'Playlist', owner: ses.config.name || '', items: rows.map(r => ses.ids.get(get(r, 'miid'))).filter(Boolean) });
      }
      return out;
    },
    async logout(ses) { if (!ses.sid) return; try { await raw(ses, `/logout?session-id=${ses.sid}`); } catch { /* gone anyway */ } ses.sid = 0; },
    _test: { headers, login, songPath },
  };
}
