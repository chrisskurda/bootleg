// Rio Karma source (docs/plugins/SHARES.md): a docked Rio Karma's music as a library connection, over the native part
// (plugins/karma/native, `api.native`), which speaks the Karma's protocol. Read-only: nothing is ever written to the
// player (SAFE-BOOTLEG-018). No DOM here.
//
// What the Karma gives: every file's details as `key=value` lines with a blank line between files. Tunes carry title,
// artist, source (the album), genre, year, tracknr, duration (ms), length (bytes), codec (mp3, vorbis, flac, wave, wma),
// bitrate ("fs128" fixed, "vs192" variable), play_count and play_last (Unix seconds). Playlists are files of type
// "playlist" whose `playlist` value is binary (a 32-bit header, then pairs of fid and fid_generation), escaped.

const SUFFIX = { mp3: 'mp3', vorbis: 'ogg', flac: 'flac', wave: 'wav', wma: 'wma' };
const UNTAGGED = new Set(['unTagged', '[karmalib 0.4]']);      // what Linux upload tools put in empty fields
const PAGE = 500;

/** Decodes base64 (the native part sends the raw details that way). */
export const fromB64 = s => Uint8Array.from(atob(s || ''), c => c.charCodeAt(0));
/** The details → one object per file; values are bytes (a playlist is binary), turned to text by `str`. */
export function records(bytes) {
  const out = []; let rec = {}, start = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] !== 10) continue;
    const line = bytes.subarray(start, i); start = i + 1;
    if (!line.length) { if (Object.keys(rec).length) out.push(rec); rec = {}; continue; }
    const eq = line.indexOf(61); if (eq > 0) rec[new TextDecoder().decode(line.subarray(0, eq))] = line.subarray(eq + 1);
  }
  if (Object.keys(rec).length) out.push(rec);
  return out;
}
const dec = new TextDecoder();
export const str = (r, k) => { const v = r[k]; if (!v) return ''; const s = dec.decode(v).trim(); return UNTAGGED.has(s) ? '' : s; };
const num = (r, k) => { const n = parseInt(str(r, k), 10); return Number.isFinite(n) ? n : 0; };
/** The Karma's escaping: `\\`, `\n`, `\xHH`. */
export function unescape(v) {
  const out = []; const hex = c => parseInt(String.fromCharCode(c), 16) || 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] === 92 && i + 1 < v.length) { const n = v[i + 1]; if (n === 110) { out.push(10); i++; continue; } if (n === 92) { out.push(92); i++; continue; } if (n === 120 && i + 3 < v.length) { out.push(hex(v[i + 2]) * 16 + hex(v[i + 3])); i += 3; continue; } }
    out.push(v[i]);
  }
  return Uint8Array.from(out);
}
/** A playlist's fids, in order. */
export function playlistFids(bytes) {
  const b = unescape(bytes), v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
  for (let p = 4; p + 8 <= b.length; p += 8) out.push(v.getUint32(p, true));
  return out;
}
/** A tune → an Item (null for anything else: playlists, "taxi" data files). */
export function itemFrom(r) {
  if (str(r, 'type') !== 'tune') return null;
  const fid = num(r, 'fid'), codec = str(r, 'codec') || 'mp3', last = num(r, 'play_last');
  return { id: String(fid), fid, codec, title: str(r, 'title') || `Track ${fid / 16}`, artist: str(r, 'artist'), album: str(r, 'source'), genre: str(r, 'genre'), year: num(r, 'year') || '',
    track: num(r, 'tracknr'), duration: num(r, 'duration') ? num(r, 'duration') / 1000 : undefined, size: num(r, 'length'), suffix: SUFFIX[codec] || codec, bitrate: parseInt(str(r, 'bitrate').replace(/^[a-z]+/i, ''), 10) || 0,
    changed: num(r, 'fid_generation') || num(r, 'ctime') || 0, playCount: num(r, 'play_count'), ...(last ? { lastPlayed: last * 1000 } : {}) };
}
export function playlistsFrom(recs) {
  const tunes = new Set(recs.filter(r => str(r, 'type') === 'tune').map(r => num(r, 'fid')));
  return recs.filter(r => str(r, 'type') === 'playlist').map(r => ({ id: String(num(r, 'fid')), name: str(r, 'title') || 'Playlist', owner: 'Rio Karma', items: (r.playlist ? playlistFids(r.playlist) : []).filter(f => tunes.has(f)).map(String) }));
}

export function karma(native, { media = null, fetch: get = (u, i) => fetch(u, i) } = {}) {
  const args = ses => ({ host: ses.config.host, password: ses.config.password || '' });
  async function load(ses) { const r = await native.invoke('details', args(ses)); ses.recs = records(fromB64(r.details)); ses.generation = /device_generation=(\d+)/.exec(dec.decode(fromB64(r.settings)))?.[1] || ''; return ses.recs; }
  const fromUrl = url => { const m = /^karma:\/\/[^/]+\/(\d+)\.\w+\?size=(\d+)&codec=(\w+)/.exec(url || ''); return m ? { fid: +m[1], size: +m[2], codec: m[3] } : null; };
  // what the player loads: the native part registers the file as a media stream (spec §5.3), served on loopback with Range
  async function mediaUrl(ses, item) {
    if (!media) throw new Error('Only the desktop app can play a Karma');
    return media(await native.invoke('open_stream', { ...args(ses), fid: item.fid, size: item.size, codec: item.codec }));
  }
  return {
    id: 'karma', name: 'Rio Karma (network dock)', description: 'The music on a Rio Karma docked on this network (its Ethernet dock): browse, play, its playlists and play counts. Read-only: nothing is written to the Karma.',
    fields: [
      { key: 'host', label: 'Karma address', type: 'text', required: true, placeholder: '192.168.1.40', hint: 'Dock the Karma with its Ethernet cable plugged in. Its address is on the Karma under Settings → Network, or use "Find on this network".' },
      { key: 'password', label: 'Password', type: 'password', hint: 'Only if one was set in Rio Music Manager. The Karma asks for it at every connection, so it is kept, in the system keychain.' },
    ],
    secrets: ['password'], cors: false,
    async discover() { return (await native.invoke('discover', { secs: 3 })).map(f => ({ label: `Rio Karma at ${f.host}`, detail: f.server || '', values: { host: f.port === 8302 ? f.host : `${f.host}:${f.port}` } })); },
    async connect(v) {
      const host = String(v.host || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''); if (!host) throw new Error('Give the Karma’s address');
      const d = await native.invoke('device', { host, password: v.password || '' });
      return { config: { host, password: v.password || '', name: d.name || 'Rio Karma' }, title: d.name || 'Rio Karma' };
    },
    session: config => ({ config, recs: null }),
    async *scan(ses, { signal } = {}) {
      const recs = await load(ses); if (signal?.aborted) return;
      const items = recs.map(itemFrom).filter(Boolean);
      for (let i = 0; i < items.length; i += PAGE) { yield { items: items.slice(i, i + PAGE), progress: `Reading the Karma… ${Math.min(i + PAGE, items.length)} of ${items.length}` }; if (signal?.aborted) return; }
      if (!items.length) yield { items: [], progress: 'The Karma has no music' };
    },
    streamUrl: (ses, item) => `karma://${ses.config.host}/${item.fid}.${item.suffix}?size=${item.size}&codec=${item.codec}`,
    mediaUrl,
    async fetch(ses, url, init) { const it = fromUrl(url); if (!it) throw new Error('not a Karma file'); return get(await mediaUrl(ses, it), init); },
    async playlists(ses) { return playlistsFrom(ses.recs || await load(ses)); },
    async close(ses) { await native.invoke('close', { host: ses?.config?.host }).catch(() => {}); },
  };
}
