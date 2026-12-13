// Annotations: ratings, free-form notes, timeline notes, provenance ("how did I get this recording").
// Source-agnostic: records key off a track key (`sourceKind:id`, plus an optional content fingerprint so
// notes survive file moves and re-imports from other sources). Backends: memory (tests) or IndexedDB.
// Everything round-trips through plain JSON ("bootleg-notes" v1) so a big library can be exported/imported/merged.
// `plays` (added 2026-12-03, an additive v1 field): play counts collected per source, ahead of play counts becoming a
// feature (docs/PLAN.md, "Roadmap: play counts"). One entry per source, e.g. { source: 'ipod:<database id>', label,
// count, skips, lastPlayed, lastSkipped, added, collected, timeZone } (times in ms; `timeZone` is the zone a device's
// wall-clock times were read in). Collecting from a source again replaces its entry, so nothing is counted twice.
// `resume` (added 2026-12-11, additive v1): the place kept in a long recording, { at (seconds; 0 = cleared), dur, ts (ms), player }.
// The newer `ts` wins whichever record is newer; setting it never moves `updated`.
// Cue points (added 2026-12-12, additive v1; docs/plugins/DECKS.md): timeline notes of kind `cue` with a `slot` (1–3) set by
// the CD deck's cue keys: `at` is the start cue and `to`, if set, the stop cue. Merged like any note (by id); the deck uses the
// newest note of each slot.

import { withLove, mergeLove, LOVED_TAG } from './love-merge.js';
import { newerResume } from './resume.js';

export const PROVENANCE_KINDS = ['vinyl-rip', 'cd-rip', 'mix-cd-rip', 'live-recording', 'digital-purchase', 'streaming', 'studio-recording', 'mixdown', 'demo', 'rehearsal', 'stem-render', 'other'];
export const NOTES_FORMAT = 'bootleg-notes', NOTES_VERSION = 1;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export class MemoryBackend { constructor() { this.m = new Map(); } async get(k) { return this.m.get(k); } async put(k, v) { this.m.set(k, v); } async del(k) { this.m.delete(k); } async all() { return [...this.m.entries()].map(([key, value]) => ({ key, value })); } }
export class IdbBackend {
  constructor(name = 'bootleg-notes') { this.p = new Promise((ok, no) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); }
  async _s(mode) { return (await this.p).transaction('kv', mode).objectStore('kv'); }
  _r(req) { return new Promise((ok, no) => { req.onsuccess = () => ok(req.result); req.onerror = () => no(req.error); }); }
  async get(k) { return this._r((await this._s('readonly')).get(k)); } async put(k, v) { return this._r((await this._s('readwrite')).put(v, k)); } async del(k) { return this._r((await this._s('readwrite')).delete(k)); }
  async all() { const s = await this._s('readonly'), keys = await this._r(s.getAllKeys()), vals = await this._r(s.getAll()); return keys.map((key, i) => ({ key, value: vals[i] })); }
}

// Two records of one recording become one: the newer side's value wins where it has one; tags, notes and tag edits are unioned.
const has = v => !(v == null || v === '' || v === 0 || (Array.isArray(v) && !v.length));
function mergeRecs(a, b) {
  const [old, nu] = (a.updated || 0) > (b.updated || 0) ? [b, a] : [a, b], out = { ...old };
  for (const [k, v] of Object.entries(nu)) if (has(v)) out[k] = v;
  const ids = new Set(nu.notes.map(x => x.id)); out.notes = [...nu.notes, ...old.notes.filter(x => !ids.has(x.id))];
  out.tags = [...new Set([...(old.tags || []), ...(nu.tags || [])])]; out.edits = old.edits || nu.edits ? { ...(old.edits || {}), ...(nu.edits || {}) } : null;
  out.plays = mergePlays(old.plays, nu.plays); const rs = newerResume(old.resume, nu.resume); if (rs) out.resume = rs; return mergeLove(out, old, nu);
}

// Play counts per source: an entry is only ever replaced by a newer collection from the same source.
const count = n => (Number.isFinite(+n) && +n > 0 ? Math.floor(+n) : 0);
const instant = t => (Number.isFinite(+t) && +t > 0 ? +t : null);
function cleanPlays(p) {
  return {
    source: p.source, label: typeof p.label === 'string' ? p.label : '', count: count(p.count), skips: count(p.skips),
    lastPlayed: instant(p.lastPlayed), lastSkipped: instant(p.lastSkipped), added: instant(p.added),
    collected: instant(p.collected) ?? Date.now(), timeZone: typeof p.timeZone === 'string' ? p.timeZone : '',
  };
}
function mergePlays(a, b) {
  const bySource = new Map();
  for (const p of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    if (typeof p?.source !== 'string') continue;
    const held = bySource.get(p.source);
    if (!held || (p.collected || 0) >= (held.collected || 0)) bySource.set(p.source, p);
  }
  return [...bySource.values()];
}

function importable(rec) {
  const r = { ...rec };
  if (Array.isArray(r.notes)) r.notes = r.notes.filter(n => typeof n?.text === 'string'); else delete r.notes;
  if (Array.isArray(r.tags)) r.tags = r.tags.filter(t => typeof t === 'string'); else delete r.tags;
  if (Array.isArray(r.plays)) r.plays = r.plays.filter(p => typeof p?.source === 'string').map(cleanPlays); else delete r.plays;
  return r;
}
const blank = key => ({ key, rating: 0, loved: false, lovedAt: 0, status: '', tags: [], notes: [], provenance: null, fingerprint: null, edits: null, defects: [], updated: 0 });
export class NotesStore extends EventTarget {
  constructor(backend = new MemoryBackend()) { super(); this.b = backend; }
  async get(key) { const held = await this.b.get('t:' + key); return held ? withLove(held) : blank(key); }
  // read-modify-write ops run one at a time, so two quick edits (e.g. a select then a text field) never overwrite each other
  _q = Promise.resolve(); _lock(fn) { const run = this._q.then(fn, fn); this._q = run.catch(() => {}); return run; }
  async _save(rec, { touch = true } = {}) { if (touch) rec.updated = Date.now(); await this.b.put('t:' + rec.key, rec); this.dispatchEvent(new CustomEvent('change', { detail: rec.key })); return rec; }
  async setRating(key, n) { const r = await this.get(key); r.rating = Math.max(0, Math.min(5, Math.round(n * 2) / 2)); return this._save(r); }   // half stars
  async setStatus(key, st) { const r = await this.get(key); r.status = st || ''; return this._save(r); }
  async setTags(key, tags) {
    const r = await this.get(key), next = [...new Set(tags.map(s => s.trim()).filter(Boolean))], tagged = next.includes(LOVED_TAG);
    if (tagged !== r.loved) Object.assign(r, { loved: tagged, lovedAt: Date.now() });      // an older player or a server says it with the tag
    r.tags = next; return this._save(r);
  }
  // A love, chosen at `at` (a device's choice carries its own time). It doesn't move `updated`, which decides ratings.
  async setLoved(key, loved, at = Date.now()) { const r = await this.get(key); return this._save(withLove({ ...r, loved: !!loved, lovedAt: at }), { touch: false }); }
  async _setProv(key, p) { const r = await this.get(key); r.provenance = p && { kind: PROVENANCE_KINDS.includes(p.kind) ? p.kind : 'other', date: p.date || '', device: p.device || '', venue: p.venue || '', source: p.source || '', note: p.note || '' }; return this._save(r); }
  async patchProvenance(key, patch) { const r = await this.get(key); return this._setProv(key, { ...(r.provenance || { kind: 'other' }), ...patch }); }
  setProvenance(key, p) { return this._setProv(key, p); }   // merges against what is stored, not a stale view
  // Tag edits shown in bootleg instead of the file's/server's tags ({ title, artist, … }). A field set to null drops that edit.
  async setEdits(key, patch) { const r = await this.get(key), e = { ...(r.edits || {}) }; for (const [k, v] of Object.entries(patch)) { if (v == null) delete e[k]; else e[k] = v; } r.edits = Object.keys(e).length ? e : null; r.editState = null; return this._save(r); }      // a changed edit needs approving again
  // Where an edit stands on the way to the file: approved (the scheduled writer may write it), written (in the file; for a server
  // track, waiting for the server to re-read it). Dropping all edits drops this too.
  async setEditState(key, patch) { const r = await this.get(key); r.editState = r.edits ? { ...(r.editState || {}), ...patch } : null; return this._save(r); }
  async allEdits() { return new Map((await this.b.all()).filter(x => x.key.startsWith('t:') && x.value.edits).map(x => [x.value.key, x.value.edits])); }
  // Defects (plugin spec 2.0 §6): stretches known to be damaged — { start, end, kind, confidence, detail }, in seconds.
  // Each plugin owns its own (`by`): setting replaces that plugin's list and leaves the others alone.
  async setDefects(key, by, list) { const r = await this.get(key); r.defects = [...(r.defects || []).filter(d => d.by !== by), ...(list || []).map(d => ({ start: +d.start || 0, end: +d.end || 0, kind: d.kind || 'uncertain', confidence: d.confidence ?? null, detail: d.detail || '', by }))]; return this._save(r); }
  // Play counts from one source ({ source, … }, see the header): replaces that source's entry, leaves the others.
  async setPlays(key, entry) {
    if (typeof entry?.source !== 'string' || !entry.source) throw new Error('a play count needs its source');
    const r = await this.get(key); r.plays = [...(r.plays || []).filter(p => p.source !== entry.source), cleanPlays(entry)];
    return this._save(r, { touch: false });      // listening is not an edit: `updated` decides whose rating is newer
  }
  // The same for many records at once (a server's counts after a scan): one change notice for the lot.
  async setPlaysMany(list) {
    for (const { key, entry } of list) {
      const r = await this.get(key); r.plays = [...(r.plays || []).filter(p => p.source !== entry.source), cleanPlays(entry)];
      await this.b.put('t:' + key, r);
    }
    this.dispatchEvent(new CustomEvent('change', { detail: '*' }));
  }
  // The place kept in a long recording (see the header). A write older than the one held is ignored. Not an edit: `updated` stays.
  async setResume(key, resume) {
    const r = await this.get(key), kept = newerResume(r.resume, { at: Math.max(0, Math.floor(+resume.at || 0)), dur: Math.max(0, Math.round(+resume.dur || 0)), ts: +resume.ts || Date.now(), player: String(resume.player || '') });
    if (kept === r.resume) return r;
    r.resume = kept; return this._save(r, { touch: false });
  }
  async setFingerprint(key, fp) { const r = await this.get(key); r.fingerprint = fp; return this._save(r); }
  // A note with `at` (seconds) lives on the timeline; with `to` it covers a range; without either it is a note on the whole recording.
  async addNote(key, { text, at = null, to = null, kind = 'note', slot = null }) { const r = await this.get(key), n = { id: uid(), text, at, to, kind, created: Date.now(), ...(slot != null ? { slot } : {}) }; r.notes.push(n); await this._save(r); return n; }
  async editNote(key, id, patch) { const r = await this.get(key), n = r.notes.find(x => x.id === id); if (n) Object.assign(n, patch, { id }); return this._save(r); }
  async removeNote(key, id) { const r = await this.get(key); r.notes = r.notes.filter(x => x.id !== id); return this._save(r); }
  async timeline(key) { return (await this.get(key)).notes.filter(n => n.at != null).sort((a, b) => a.at - b.at); }
  async allTags() { const c = new Map(); for (const { key, value } of await this.b.all()) if (key.startsWith('t:')) for (const g of value.tags || []) if (g !== LOVED_TAG) c.set(g, (c.get(g) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); }
  async find({ minRating = 0, tag, text, status, loved = false } = {}) { const q = text?.toLowerCase(); return (await this.b.all()).filter(x => x.key.startsWith('t:')).map(x => withLove(x.value)).filter(r => (!loved || r.loved) && r.rating >= minRating && (!tag || r.tags.includes(tag)) && (!status || r.status === status) && (!q || r.notes.some(n => n.text.toLowerCase().includes(q)) || (r.provenance && JSON.stringify(r.provenance).toLowerCase().includes(q)))); }

  async export() { const recs = (await this.b.all()).filter(x => x.key.startsWith('t:')).map(x => x.value).filter(r => r.rating || r.status || r.tags.length || r.notes.length || r.provenance || r.edits || r.defects?.length || r.plays?.length || r.lovedAt || r.resume); const pl = (await this.b.all()).filter(x => x.key.startsWith('p:')).map(x => x.value); return { format: NOTES_FORMAT, version: NOTES_VERSION, exported: new Date().toISOString(), tracks: recs, playlists: pl }; }
  // Merge: newer record wins per track; notes are unioned by id so two devices don't lose each other's work.
  async import(doc) {
    if (!doc || doc.format !== NOTES_FORMAT) throw new Error('not a bootleg notes file'); if (doc.version > NOTES_VERSION) throw new Error('notes file is from a newer bootleg');
    // The file comes from outside: an entry without its key is left out, and a list that isn't one counts as absent. A bad
    // record stored here would break the Notes and Playlists pages for good.
    const tracks = (doc.tracks || []).filter(r => typeof r?.key === 'string').map(importable), playlists = (doc.playlists || []).filter(p => typeof p?.id === 'string' && typeof p.name === 'string' && Array.isArray(p.items));
    let added = 0, merged = 0;
    for (const inc of tracks) { const cur = await this.b.get('t:' + inc.key); if (!cur) { await this.b.put('t:' + inc.key, withLove({ ...blank(inc.key), ...inc })); added++; continue; } const ids = new Set(cur.notes.map(n => n.id)), newer = inc.updated > cur.updated, out = newer ? { ...cur, ...inc } : cur; out.notes = [...cur.notes, ...(inc.notes || []).filter(n => !ids.has(n.id))]; out.tags = [...new Set([...cur.tags, ...(inc.tags || [])])]; out.plays = mergePlays(cur.plays, inc.plays); { const rs = newerResume(cur.resume, inc.resume); if (rs) out.resume = rs; } await this.b.put('t:' + inc.key, mergeLove(out, cur, inc)); merged++; }
    for (const p of playlists) await this.b.put('p:' + p.id, p);
    this.dispatchEvent(new CustomEvent('change', { detail: '*' })); return { added, merged, playlists: playlists.length };
  }

  // Moves records to new keys ({ old: new }): a file whose size changed (we wrote its tags), or a key format change. If both
  // exist they merge like an import (newer fields win, notes are unioned). Playlist entries follow.
  async rekey(moves) {
    const pairs = Object.entries(moves).filter(([a, b]) => a !== b); if (!pairs.length) return 0; let n = 0;
    await this._lock(async () => {
      for (const [from, to] of pairs) {
        const a = await this.b.get('t:' + from); if (!a) continue; const b = await this.b.get('t:' + to);
        const merged = b ? mergeRecs(a, b) : a;
        await this.b.put('t:' + to, { ...merged, key: to }); await this.b.del('t:' + from); n++;
      }
      const map = new Map(pairs);
      for (const { key, value } of await this.b.all()) if (key.startsWith('p:') && value.items.some(k => map.has(k))) await this.b.put(key, { ...value, items: value.items.map(k => map.get(k) || k) });
    });
    this.dispatchEvent(new CustomEvent('rekey', { detail: pairs }));      // the play history moves too, notes or not
    if (n) this.dispatchEvent(new CustomEvent('change', { detail: '*' })); return n;
  }

  // ---- playlists: entries are track keys + a human line so a list survives a missing library (resolved by key, then fingerprint, then "artist - title")
  async setPlaylistLoved(id, loved) { const p = await this.b.get('p:' + id); if (!p) return; await this.b.put('p:' + id, { ...p, loved: !!loved, lovedAt: Date.now() }); this.dispatchEvent(new CustomEvent('change', { detail: 'playlist' })); }
  async savePlaylist({ id = uid(), name, items, server }) { const held = await this.b.get('p:' + id), love = held?.lovedAt ? { loved: held.loved, lovedAt: held.lovedAt } : {}; const p = { id, name, items, updated: Date.now(), ...love, ...(server ? { server } : {}) }; await this.b.put('p:' + id, p); this.dispatchEvent(new CustomEvent('change', { detail: 'playlist' })); return p; }
  async playlists() { return (await this.b.all()).filter(x => x.key.startsWith('p:')).map(x => x.value).sort((a, b) => a.name.localeCompare(b.name)); }
  async deletePlaylist(id) { await this.b.del('p:' + id); this.dispatchEvent(new CustomEvent('change', { detail: 'playlist' })); }
}

for (const n of ['setLoved', 'setPlays', 'setPlaysMany', 'setResume', 'setEdits', 'setEditState', 'setRating', 'setStatus', 'setTags', 'setProvenance', 'patchProvenance', 'setDefects', 'setFingerprint', 'addNote', 'editNote', 'removeNote', 'import']) { const f = NotesStore.prototype[n]; NotesStore.prototype[n] = function (...a) { return this._lock(() => f.apply(this, a)); }; }

// ---- M3U / M3U8 (the interchange format every other player speaks)
export function toM3U(name, tracks, { relativeTo = '' } = {}) {
  const out = ['#EXTM3U', `#PLAYLIST:${name}`];
  for (const t of tracks) { out.push(`#EXTINF:${Math.round(t.duration || -1)},${[t.artist, t.title].filter(Boolean).join(' - ') || t.name || ''}`); if (t.artist) out.push(`#EXTART:${t.artist}`); if (t.album) out.push(`#EXTALB:${t.album}`); let p = t.path || t.url || t.name || ''; if (relativeTo && p.startsWith(relativeTo)) p = p.slice(relativeTo.length).replace(/^\/+/, ''); out.push(p); }
  return out.join('\n') + '\n';
}
export function parseM3U(text) {
  const items = []; let name = '', cur = {};
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) { const l = raw.trim(); if (!l) continue;
    if (l.startsWith('#PLAYLIST:')) name = l.slice(10); else if (l.startsWith('#EXTINF:')) { const m = /^#EXTINF:(-?\d+)\s*,?\s*(.*)$/.exec(l); if (m) { cur.duration = +m[1] > 0 ? +m[1] : 0; const parts = m[2].split(' - '); if (parts.length > 1) { cur.artist = parts.shift(); cur.title = parts.join(' - '); } else cur.title = m[2]; } }
    else if (l.startsWith('#EXTART:')) cur.artist = l.slice(8); else if (l.startsWith('#EXTALB:')) cur.album = l.slice(8); else if (l.startsWith('#')) continue;
    else { items.push({ ...cur, path: l }); cur = {}; } }
  return { name, items };
}
// Resolve imported entries against the library: exact path/name, then artist+title, then title.
export function matchEntries(items, tracks) {
  const norm = s => (s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), base = p => norm((p || '').split(/[\\/]/).pop().replace(/\.[a-z0-9]+$/i, ''));
  const byName = new Map(), byAT = new Map(), byT = new Map(); for (const t of tracks) { byName.set(base(t.src?.name || t.name), t); byAT.set(norm(t.artist) + '|' + norm(t.title), t); if (!byT.has(norm(t.title))) byT.set(norm(t.title), t); }
  return items.map(it => ({ item: it, track: byName.get(base(it.path)) || byAT.get(norm(it.artist) + '|' + norm(it.title)) || byT.get(norm(it.title)) || null }));
}
