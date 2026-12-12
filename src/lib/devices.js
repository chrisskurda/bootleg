// Portable players and SD cards: what goes on a card, and what comes back from it. No UI and no Tauri here, so it is
// tested in Node; the card itself is only ever touched by the Rust side (src-tauri/src/devices.rs → vendor/bootleg-sync).
//
// A card's selection lives in its own .bootleg/device.toml (so it travels with the card): `playlists` (names) and
// `select` ({ min_rating, starred, recent_days, most_played }). Stem sets go as their mix + metadata unless `stems` is on.
import { historyEntry, playerOfFile } from './play-history.js';
import { LOVED_TAG, shownTags, keepLove } from './love-merge.js';
import { addedWithin, mostPlayed, serverOfKey } from './play-stats.js';

const META_FILES = ['manifest.json', 'clips.json', 'provenance.json', 'musicset.json'];
const ext = p => { const m = /\.([^./]+)$/.exec(p || ''); return m ? m[1].toLowerCase() : ''; };
const base = p => (p || '').split('/').pop();
const dir = p => (p || '').split('/').slice(0, -1).join('/');
const pad = n => String(n).padStart(2, '0');
const clean = s => String(s || '').trim();

/** Where a track goes under the card's managed folder: `Artist/Album/01 Title.ext` (disc > 1: `2-01 Title`). */
export function relFor(t, local = '') {
  const p = t.src?.path || '', x = ext(local || p) || ext(t.src?.name);
  const artist = clean(t.albumArtist) || clean(t.artist), album = clean(t.album), title = clean(t.title);
  if (!artist && !album) return 'Unsorted/' + (t.src?.kind === 'remote' ? `${clean(title) || 'track'}.${x}` : base(p));
  const n = t.track ? (t.disc > 1 ? `${t.disc}-` : '') + pad(t.track) + ' ' : '';
  return `${artist || 'Unknown artist'}/${album || 'Unknown album'}/${n}${title || base(p).replace(/\.[^.]+$/, '')}.${x}`;
}

/**
 * Library items → files for `device_plan`: [{ track, path, rel }], plus what can't go and why, plus `remote`: server
 * files that need a local copy first ([{ track, src, title }]). `localOf(src)` → a local copy's path (the offline store)
 * or null. `keyOf` is the app's track key (notes-ui.js trackKey). The first file of each item carries the item's own
 * key, so playlists and the player's plays and ratings point at it.
 */
// `coverOf(track)`: the path of an album's cover image beside a local track (cover.jpg, folder.png …), or null. It goes
// into the album's folder on the device once (players show covers kept beside the files, as well as embedded ones).
// `coverSrcOf(track)`: for a server track, a source for its album's cover as the server serves it (getCoverArt: the
// server's own default art when the album has none), which is fetched like the track and kept beside it as cover.jpg.
export function filesFor(tracks, { keyOf, stems = false, localOf = () => null, coverOf = () => null, coverSrcOf = () => null }) {
  const files = [], skipped = [], remote = [], seen = new Set();
  // device folders' cover files already on the way: a server may give every track of an album its own cover id, and one
  // album's tracks may come from several source folders, but each device folder takes one cover of a name
  const covers = new Set();
  const newCover = to => { const k = to.toLowerCase(); if (covers.has(k)) return false; covers.add(k); return true; };
  const add = (track, path, rel) => { if (!seen.has(track)) { seen.add(track); files.push({ track, path, rel }); } };
  // a remote file goes in when it has a local copy; otherwise it is listed to fetch
  const want = (owner, k, src, rel, title) => {
    if (src.kind !== 'remote') return add(k, src.path, rel);
    const p = localOf(src); if (p) return add(k, p, rel);
    if (!remote.some(r => r.src.path === src.path)) remote.push({ track: owner, src, title });
  };
  for (const t of tracks) {
    const key = keyOf(t);
    if (t.kind === 'render') {
      if (t.pkgSrc) { skipped.push({ track: key, title: t.title, why: 'stem packages (.bstem / .bsong) are not synced yet' }); continue; }
      const folder = `Stem sets/${clean(t.artist) ? clean(t.artist) + ' - ' : ''}${clean(t.title) || base(t.dir)}`;
      if (!t.mix?.path) { skipped.push({ track: key, title: t.title, why: 'no mix file (render one, or turn on stems for this device)' }); if (!stems) continue; }
      else want(key, key, t.mix, `${folder}/mix.${ext(t.mix.name || t.mix.path)}`, t.title);
      if (t.mix?.kind === 'remote' || t.manifestSrc?.kind === 'remote') {         // a stem server song: its files are separate items
        for (const [src, name] of [[t.manifestSrc, 'manifest.json'], [t.clipsSrc, 'clips.json'], [t.coverSrc, base(t.coverSrc?.name || t.coverSrc?.path || '')]]) if (src) want(key, `${key}|${name}`, src, `${folder}/${name}`, t.title);
      } else {
        const metaDir = t.manifestSrc?.path ? dir(t.manifestSrc.path) : t.dir;
        for (const f of META_FILES) if (t.manifestSrc?.path && dir(t.manifestSrc.path) === metaDir) add(`${key}|${f}`, `${metaDir}/${f}`, `${folder}/${f}`);
        if (t.coverSrc?.path) add(`${key}|cover`, t.coverSrc.path, `${folder}/${base(t.coverSrc.path)}`);
      }
      if (stems) for (const s of t.stems || []) if (s.src?.path) want(key, `${key}|stem:${s.name}`, s.src, `${folder}/stems/${base(s.src.name || s.src.path)}`, t.title);
      continue;
    }
    if (!t.src?.path) { skipped.push({ track: key, title: t.title, why: 'not a file' }); continue; }
    if (t.src.kind === 'remote') {
      const p = localOf(t.src), rel = relFor(t, p || '');
      if (p) add(key, p, rel); else remote.push({ track: key, src: t.src, title: t.title });
      const cs = coverSrcOf(t), to = `${dir(rel)}/cover.jpg`;
      // (keyed by the device folder: one server cover shared by two folders goes into both, and is fetched once)
      if (cs && newCover(to)) want(key, `cover:${dir(rel)}`, cs, to, t.title);
      continue;
    }
    const rel = relFor(t);
    add(key, t.src.path, rel);
    const c = coverOf(t);
    if (c && newCover(`${dir(rel)}/${base(c)}`)) add(`cover:${dir(c)}`, c, `${dir(rel)}/${base(c)}`);
  }
  return { files, skipped, remote };
}

/**
 * The tracks a card should hold, in priority order: its playlists first (in the order chosen), then the smart
 * selection (`select.min_rating`, `select.starred`). Returns the tracks and the playlists to write on the card.
 * `playlists`: the app's saved playlists ({ name, items: track keys }); `byKey`: track key → library item;
 * `records`: notes records ({ key, rating, tags }).
 */
export function selectionFor(medium, { playlists, byKey, records = [], stats = new Map() }) {
  const out = [], have = new Set(), onCard = [], missing = [];
  const take = t => { if (t && !have.has(t.id)) { have.add(t.id); out.push(t); } };
  for (const name of medium.playlists || []) {
    const pl = playlists.find(p => p.name === name);
    if (!pl) { missing.push({ track: name, title: `Playlist “${name}”`, why: 'no playlist with this name any more (renamed or deleted?)' }); continue; }
    const items = [];
    for (const k of pl.items) {
      const key = typeof k === 'string' ? k : k?.key, t = byKey.get(key);
      if (t) items.push(t); else missing.push({ track: key, title: titleOfKey(key), why: `in “${name}” but not in the library that’s open (try All libraries)` });
    }
    items.forEach(take); onCard.push({ name, items });
  }
  const sel = medium.select || {}, min = +sel.min_rating || 0;
  if (min || sel.starred) {
    for (const r of records) {
      if ((min && r.rating >= min) || (sel.starred && (r.tags || []).includes('starred'))) take(byKey.get(r.key));
    }
  }
  if (+sel.recent_days) for (const key of addedWithin(stats, +sel.recent_days)) take(byKey.get(key));
  if (+sel.most_played) for (const t of mostPlayed(stats, Infinity).map(key => byKey.get(key)).filter(Boolean).slice(0, +sel.most_played)) take(t);
  return { tracks: out, playlists: onCard, missing };
}

/** Whether a card has anything chosen at all (playlists, a rating floor or starred). */
export const hasSelection = m => !!((m.playlists || []).length || +m.select?.min_rating || m.select?.starred || +m.select?.recent_days || +m.select?.most_played);

const titleOfKey = k => { const p = String(k || '').replace(/^(file|render):/, '').replace(/#\d+$/, ''); return p.split('/').filter(Boolean).pop() || String(k); };

/**
 * Merge a card's outbox (plays, ratings, notes, tags made on a player) into the notes store and the play history.
 * Ratings and tags apply only when newer than what bootleg has; notes are added once (same text at the same moment
 * is not added again). The caller removes the player's copy once this returns, so nothing may be dropped: plays and
 * skips go into `history` (known file or not), and what can't be applied is held there. A failed write throws.
 */
export async function mergeOutbox(store, files, { history, known = () => true }) {
  const r = { plays: 0, skips: 0, ratings: 0, notes: 0, tags: 0, playlists: 0, resumes: 0, unknown: 0, older: 0 };
  const events = files.flatMap(f => f.events.map(e => ({ e, player: playerOfFile(f.file) }))).sort((a, b) => a.e.ts - b.e.ts);
  for (const { e, player } of events) {
    // a playlist made on the player (bootleg-pod): saved under a stable id per name, so saving it again there updates it here
    if (e.type === 'playlist') {
      const name = clean(e.name), all = Array.isArray(e.tracks) ? e.tracks : null, tracks = (all || []).filter(k => typeof k === 'string' && known(k));
      if (name && all) { await store.savePlaylist({ id: 'player:' + name.toLowerCase(), name, items: tracks }); r.playlists++; }
      if (!name || !all || tracks.length < all.length) await history.hold([e], player);
      continue;
    }
    const key = e.track, isKnown = !!key && known(key);
    if (e.type === 'play' || e.type === 'skip') {
      // an entry that is not usable as history (no key, no time) is held as written
      if (historyEntry(e)) await history.record([e], player); else await history.hold([e], player);
      if (!isKnown) r.unknown++; else if (e.type === 'play') r.plays++; else r.skips++;
      continue;
    }
    // a player reporting to a server itself has now done so for an earlier play (device format §6)
    if (e.type === 'told' && serverOfKey(key) && e.of > 0) { await history.markReported({ event: `${e.of}|play|${key}`, source: serverOfKey(key), key, at: e.ts }); continue; }
    if (!isKnown) { await history.hold([e], player); r.unknown++; continue; }
    const rec = await store.get(key);
    switch (e.type) {
      case 'rating':
        if (e.ts > (rec.updated || 0)) { await store.setRating(key, +e.stars || 0); r.ratings++; } else r.older++;
        break;
      case 'tags':
        // `remove` takes tags off; older players only ever add
        if (Array.isArray(e.tags) || Array.isArray(e.remove)) {
          const add = e.tags || [], off = new Set(e.remove || []), love = add.includes(LOVED_TAG) ? true : off.has(LOVED_TAG) ? false : null;
          // a love travels as a tag (device format §6) but is a choice with a time: an older one doesn't undo a newer
          if (love !== null) { if (e.ts > (rec.lovedAt || 0)) await store.setLoved(key, love, e.ts); else r.older++; }
          if ([...add, ...off].some(x => x !== LOVED_TAG)) { const held = await store.get(key); await store.setTags(key, keepLove([...shownTags(held.tags).filter(x => !off.has(x)), ...shownTags(add)], held)); }
          r.tags++;
        }
        break;
      case 'note': {
        const at = e.at ?? null, to = e.to ?? null, text = clean(e.text);
        if (!text || rec.notes.some(n => n.text === text && (n.at ?? null) === at)) break;
        await store.addNote(key, { text, at, to }); r.notes++; break;
      }
      case 'resume': {
        // a place kept in a long recording on a player (device format §6): the newer one wins, here or there
        if (typeof e.at === 'number' && Number.isFinite(e.at) && e.at >= 0 && e.ts > 0) { const before = rec.resume?.ts || 0; await store.setResume(key, { at: +e.at, dur: +e.dur || 0, ts: e.ts, player }); if (e.ts > before) r.resumes++; else r.older++; }
        else await history.hold([e], player);
        break;
      }
      default: await history.hold([e], player); break;      // a newer event type
    }
  }
  return r;
}

/** bootleg-notes v1 for just the tracks on a card (for .bootleg/notes.json). */
export async function notesFor(store, keys) {
  const doc = await store.export(), want = new Set(keys);
  return { ...doc, tracks: doc.tracks.filter(t => want.has(t.key)), playlists: [] };
}

export function human(n) {
  if (n == null) return '?';
  return n >= 1e12 ? (n / 1e12).toFixed(2) + ' TB' : n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B';
}

export const MODES = {
  add: { label: 'Add', hint: 'Copies new music in; never deletes anything.' },
  mirror: { label: 'Mirror', hint: 'The device holds exactly the selection; bootleg removes its own files you dropped. All or nothing.' },
  fill: { label: 'Fill', hint: 'Fills the device up to the space you allow, in order; rotates what was there before.' },
};

// ---- server connections for a device (device format §5a, §5b)
/** A device can be sent connections when a player on it reported a network and a key (bootleg-pod 0.6+). */
export const canReceiveServers = m => (m.players || []).some(p => p.network && p.public_key);
/** What to send to device `m`: the connections chosen for it, and for each only the secret fields its source plugin
 *  declares (read by `secretOf`, the keychain), so nothing else from the keychain ever leaves this computer. */
export async function serversFor(m, all, secretOf) {
  const chosen = all.filter(c => (m.servers || []).includes(c.id));
  const secrets = {};
  for (const c of chosen) {
    if (!c.secrets?.length) continue;
    const s = await secretOf(c);
    if (s) secrets[c.id] = Object.fromEntries(c.secrets.filter(k => k in s).map(k => [k, s[k]]));
  }
  return { sources: chosen.map(c => ({ id: c.id, plugin: c.plugin, title: c.title, config: c.config, secrets: c.secrets || [] })), secrets };
}
