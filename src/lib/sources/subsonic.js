// Subsonic / OpenSubsonic source plugin (Navidrome, Airsonic-Advanced, Gonic, Funkwhale's Subsonic API, …).
// This is the reference implementation of the source-plugin contract in ./plugin.js.
//   Auth: token auth (t = md5(password + salt), s = salt). Only the salt and token are stored — never the password.
//   Scan: walks albums (getAlbumList2, paged) and reads each album's songs (getAlbum) — works on every server.
//   Also: the user's playlists (getPlaylists/getPlaylist), and ratings and stars both ways (userRating/starred, setRating/star/unstar).
import { md5 } from './md5.js';
import { netFetch } from './net.js';

const API = '1.16.1', CLIENT = 'bootleg';
const base = u => u.trim().replace(/\/+$/, '').replace(/\/rest$/, '');
const auth = c => `u=${encodeURIComponent(c.username)}&t=${c.token}&s=${c.salt}&v=${API}&c=${CLIENT}&f=json`;
const url = (ses, method, params = {}) => `${ses.base}/rest/${method}.view?${auth(ses.config)}${Object.entries(params).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('')}`;
// `transient`: the failure says nothing about what was asked for (network, gateway, sign-in, a half-sent answer), so a
// scan must not take it to mean "this album is gone".
const transient = e => Object.assign(e, { transient: true });
async function call(ses, method, params) {
  let r; try { r = await netFetch(url(ses, method, params)); } catch (e) { throw transient(new Error(`Could not reach the server (${e.message || e}). In a browser the server must allow CORS; the desktop app has no such limit.`)); }
  if (!r.ok) { const e = Object.assign(new Error(`Server answered ${r.status}`), { gone: r.status === 404 }); throw [401, 408, 429, 502, 503, 504].includes(r.status) ? transient(e) : e; }
  const body = await r.json();
  const j = body['subsonic-response']; if (!j) throw new Error('That does not look like a Subsonic server');
  if (j.status !== 'ok') { const e = Object.assign(new Error(j.error?.message || 'Request failed'), { gone: j.error?.code === 70 }); throw [40, 41].includes(j.error?.code) ? transient(e) : e; } return j;
}
const session = config => ({ config, base: base(config.url) });
const item = s => ({ id: String(s.id), title: s.title || s.name || 'Untitled', artist: s.artist || '', album: s.album || '', albumArtist: s.albumArtist || s.displayAlbumArtist || '', year: s.year || '', track: s.track || 0, disc: s.discNumber || 0, genre: s.genre || (s.genres?.[0]?.name) || '', duration: s.duration || 0, size: s.size || 0, suffix: s.suffix || 'mp3', changed: s.created ? Date.parse(s.created) || 0 : 0, coverId: s.coverArt || s.albumId || '', bitrate: s.bitRate || 0, rating: s.userRating || 0, starred: !!s.starred, playCount: s.playCount || 0, lastPlayed: Date.parse(s.played) || 0, path: s.path || '' });      // path: real only if the server reports it (Navidrome: Report Real Path)

export const subsonic = {
  id: 'subsonic', name: 'Subsonic / OpenSubsonic', description: 'Navidrome, Airsonic, Gonic and other Subsonic-compatible servers.',
  fields: [
    { key: 'url', label: 'Server address', type: 'url', required: true, placeholder: 'https://music.example.com', hint: 'The address you open in a browser (without /rest).' },
    { key: 'username', label: 'Username', type: 'text', required: true },
    { key: 'password', label: 'Password', type: 'password', required: true, hint: 'Not stored: only a salted token is kept, in the system keychain.' },
  ],
  secrets: ['token'],       // kept in the system keychain, not with the library settings (src/lib/secrets.js)
  async connect(v) {
    const salt = [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join(''), config = { url: base(v.url), username: v.username.trim(), salt, token: md5(v.password + salt) };
    const ses = session(config), j = await call(ses, 'ping');   // wrong credentials / not a Subsonic server → throws with the server's message
    return { config, title: `${config.username}@${new URL(config.url).host}`, info: { server: j.type || 'subsonic', version: j.serverVersion || j.version } };
  },
  session,
  async *scan(ses, { signal } = {}) {
    const PAGE = 500; let offset = 0, done = 0, songs = 0;
    for (;;) {
      if (signal?.aborted) return; const albums = (await call(ses, 'getAlbumList2', { type: 'alphabeticalByName', size: PAGE, offset })).albumList2?.album || []; if (!albums.length) break;
      for (let i = 0; i < albums.length; i += 6) {                                   // 6 albums at a time
        // an album the server no longer has is gone; one it can't give for its own reasons makes the scan partial (nothing
        // is removed); a failure that says nothing about the album fails the scan
        let partial = false;
        const got = await Promise.all(albums.slice(i, i + 6).map(a => call(ses, 'getAlbum', { id: a.id }).then(r => r.album?.song || []).catch(e => { if (e.transient) throw e; partial ||= !e.gone; return []; })));
        const items = got.flat().map(item); done += Math.min(6, albums.length - i); songs += items.length; yield { items, partial, progress: `Reading server… ${(offset + done).toLocaleString()} albums, ${songs.toLocaleString()} tracks` };
      }
      offset += albums.length; if (albums.length < PAGE) break;
    }
  },
  async playlists(ses) {
    const list = (await call(ses, 'getPlaylists')).playlists?.playlist || [];
    const out = [];
    for (let i = 0; i < list.length; i += 6) out.push(...await Promise.all(list.slice(i, i + 6).map(async p => ({ id: String(p.id), name: p.name || 'Playlist', owner: p.owner || '', items: ((await call(ses, 'getPlaylist', { id: p.id })).playlist?.entry || []).map(e => String(e.id)) }))));      // 6 at a time, not one request per playlist at once
    return out;
  },
  setRating: (ses, id, stars) => call(ses, 'setRating', { id, rating: stars }),        // whole stars 1–5; 0 clears
  setStarred: (ses, id, on) => call(ses, on ? 'star' : 'unstar', { id }),
  reportPlay: (ses, id, at) => call(ses, 'scrobble', { id, time: at, submission: 'true' }),
  rescan: ses => call(ses, 'startScan'),                                              // after bootleg wrote tags into the server's files
  streamUrl: (ses, it) => url(ses, 'stream', { id: it.id, format: 'raw' }),
  // offline copies (src/lib/offline.js): the original file, or converted by the server (its transcoding settings decide
  // what it can do; a server that can't convert sends the original, which is then kept as that)
  offline: true,
  download: (ses, it, quality) => {
    const kbps = { high: 320, saver: 128 }[quality];
    if (!kbps || (String(it.suffix).toLowerCase() === 'mp3' && it.bitrate && it.bitrate <= kbps)) return { url: url(ses, 'download', { id: it.id }), ext: it.suffix || 'mp3', quality: 'original' };
    return { url: url(ses, 'stream', { id: it.id, format: 'mp3', maxBitRate: kbps }), ext: 'mp3', quality, bytes: (it.duration || 0) * kbps * 125 };
  },
  coverUrl: (ses, it, px = 512) => it.coverId ? url(ses, 'getCoverArt', { id: it.coverId, size: px }) : '',
  fetch: (ses, u, init) => netFetch(u, init),
};
