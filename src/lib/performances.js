// Performances (docs/PERFORMANCES.md): live and studio recordings kept the way the live-recording community keeps them.
// An etree *fileset* is one folder per source of a show (abbr + yyyy-mm-dd + tags, tracks d1t01…, an info .txt, ffp/md5
// checksums); bootleg's own additions go in a `bootleg.json` sidecar beside them. This module is pure (no DOM, no I/O):
// names, the info file (tolerant read, faithful write), checksum files, setlists (etree text and MusicBrainz syntax),
// Live Music Archive fields and checks, and grouping filesets into shows and loose captures into proposed shows.

const pad2 = n => String(n).padStart(2, '0');
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
export const SIDECAR = 'bootleg.json';
export const SIDECAR_FORMAT = 'bootleg-performance', SIDECAR_VERSION = 1;
export const KINDS = ['live', 'studio', 'rehearsal', 'session'];
export const SOURCE_TAGS = ['aud', 'sbd', 'mtx', 'fm', 'prefm', 'dsbd', 'ultramatrix', 'video', 'unknown'];
export const LOSSLESS_RE = /\.(flac|shn|wav|aif|aiff|m4a)$/i;     // .m4a only when ALAC: see isLossless
export const LMA_AUDIO_RE = /\.(flac|shn|m4a)$/i;

// ------------------------------------------------------------------ dates and names
// yyyy-mm-dd (also yyyy.mm.dd and etree's two-digit years: gd77-05-08). Two-digit years: 00–30 → 20xx, else 19xx.
export function normDate(y, m, d) {
  let yy = +y; if (String(y).length === 2) yy += yy <= 30 ? 2000 : 1900;
  const mm = +m, dd = +d; if (!(mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 && yy >= 1900 && yy <= 2100)) return '';
  return `${yy}-${pad2(mm)}-${pad2(dd)}`;
}
export function findDate(s) {
  s = String(s || '');
  let m = /(?:^|[^\d])(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/.exec(s); if (m) return normDate(m[1], m[2], m[3]);
  m = /(?:^|[a-z_\s-])(\d{2})-(\d{2})-(\d{2})(?!\d)/i.exec(s); if (m) return normDate(m[1], m[2], m[3]);
  m = /(?:^|[^\d])(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?!\d)/.exec(s); if (m) return normDate(m[3], m[1], m[2]);      // US m/d/yy, common in hand-written info files
  return '';
}
// A set folder: `ph2000-04-20.aud.flac16`, `gd77-05-08.sbd.hicks.4982.sbeok.shnf`, or plain `Artist - 2000-04-20 - Venue, City`.
export function parseSetName(name) {
  name = String(name || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  let m = /^([a-z][a-z0-9]*?)((?:19|20)\d{2}|\d{2})-(\d{2})-(\d{2})(.*)$/i.exec(name);
  if (m && normDate(m[2], m[3], m[4])) {
    const tags = m[5].split(/[.\s_]+/).map(x => x.toLowerCase()).filter(Boolean);
    return { style: 'etree', abbr: m[1].toLowerCase(), date: normDate(m[2], m[3], m[4]), tags, source: tags.find(t => SOURCE_TAGS.includes(t === 'matrix' ? 'mtx' : t)) ?.replace('matrix', 'mtx') || '', format: tags.find(t => /^(flac(16|24)?|shnf?|alac|wav)$/.test(t)) || '' };
  }
  const date = findDate(name); if (!date) return null;
  const parts = name.split(/\s+[-–—]\s+|\s*\|\s*/).map(clean).filter(Boolean), di = parts.findIndex(p => findDate(p));
  const artist = di > 0 ? parts.slice(0, di).join(' - ') : '', rest = parts.slice(di + 1).join(' - '), [venue, ...city] = rest.split(/,\s*/);
  return { style: 'plain', abbr: '', date, artist, venue: venue || '', city: city.join(', '), tags: [], source: '', format: '' };
}
// A track file: `ph2000-04-20d1t01.flac`, `d2t05.flac`, `gd77-05-08s1t03.shn`, `t07.flac`, `01 Title.flac`, `1-03 Title.flac`
export function parseTrackName(file) {
  const base = String(file || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  let m = /(?:^|[^a-z])(?:[a-z][a-z0-9]*?(?:\d{4}|\d{2})-\d{2}-\d{2})?(?:d(\d{1,2}))?(?:s(\d))?t(\d{1,3})(?![0-9])(.*)$/i.exec(base);
  if (m && (m[1] || m[2] || /t\d/i.test(base))) return { disc: +m[1] || 0, set: +m[2] || 0, track: +m[3], title: clean(m[4].replace(/^[\s._-]+/, '')), etree: true };
  m = /^(?:(\d{1,2})-)?(\d{1,3})[\s._-]+(.+)$/.exec(base); if (m) return { disc: +m[1] || 0, set: 0, track: +m[2], title: clean(m[3]), etree: false };
  return null;
}
// a title that is only a file name ("ph2000-04-20d1t01") says nothing: the setlist may name it
export const isBareTrackName = t => /^([a-z][a-z0-9]*?(\d{4}|\d{2})-\d{2}-\d{2})?(d\d{1,2})?(s\d)?t\d{1,3}$/i.test(String(t || '').trim());
// etree file names: abbr + date + d<disc> + t<track, two digits>
export const etreeBase = (abbr, date) => `${abbr || 'xx'}${date || '0000-00-00'}`;
export const etreeTrackName = (abbr, date, disc, track, ext) => `${etreeBase(abbr, date)}d${disc || 1}t${pad2(track)}${ext.startsWith('.') ? ext : '.' + ext}`;
export const etreeSetName = (abbr, date, tags = []) => [etreeBase(abbr, date), ...tags.filter(Boolean)].join('.');
// A band abbreviation when etree's list doesn't give one: initials of a multi-word name, else the first three letters.
export function abbrFor(artist) {
  const w = String(artist || '').toLowerCase().replace(/^the\s+/, '').normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  if (!w.length) return 'xx'; if (w.length === 1) return w[0].slice(0, 3); return w.map(x => x[0]).join('').slice(0, 6);
}
// aud / sbd / mtx from the folder tags, else from the source text
export function sourceTagOf(set = {}, info = {}) {
  if (set.source) return set.source;
  const s = `${info.source || ''} ${info.lineage || ''}`.toLowerCase();
  if (/\bmatrix\b|\bmtx\b/.test(s)) return 'mtx'; if (/\bpre-?fm\b/.test(s)) return 'prefm'; if (/\bfm\b|broadcast/.test(s)) return 'fm';
  if (/\bsbd\b|soundboard|board feed|console/.test(s)) return 'sbd'; if (/\baud\b|\bmics?\b|schoeps|neumann|akg|dpa|audio-technica|zoom|tascam|sony pcm|core sound|church audio/.test(s)) return 'aud';
  return '';
}

// ------------------------------------------------------------------ the info file
const FIELDS = [
  ['artist', /^(artist|band|performer)s?$/], ['date', /^(date|show date)$/], ['venue', /^(venue|location|place)$/], ['city', /^(city|city\/state|where)$/],
  ['source', /^(source|src|s|equipment|mics?|recording equipment|rig)$/], ['lineage', /^(lineage|lin|l|transfer chain|conversion|chain)$/],
  ['taper', /^(taper|taped by|recorded by|recordist|recording by|tapers?)$/], ['transfer', /^(transfer|transferred by|transfer by|transferrer|transferer|seeded by|seeder|edited by|mastered by)$/],
  ['notes', /^(notes?|comments?|info)$/], ['runtime', /^(runtime|total time|length|time)$/], ['generation', /^(generation|gen)$/],
];
const fieldOf = label => { const l = label.toLowerCase().replace(/[.]/g, '').trim(); const f = FIELDS.find(([, re]) => re.test(l)); return f ? f[0] : null; };
const TIME_RE = /\s*[[({]?\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\])}]?\s*$/;
const SEGUE_RE = /\s*(-+>|>|→)\s*$/;
const HEADER_RE = /^\s*(?:[-=*~#]+\s*)?(disc|cd|set|encore|e|soundcheck|sound check|bonus|filler)\s*([ivx]+|\d+)?\s*[:.)-]?\s*(?:[-=*~]+)?\s*$/i;
const ITEM_RE = /^\s*(?:(d\d{1,2})?(s\d)?(t\d{1,3})|(\d{1,2})[-.](\d{1,3})|(\d{1,3}))\s*(?:[.):\]-]\s*|\s+)(.+?)\s*$/i;
export const toSecs = t => { if (!t) return 0; const p = String(t).split(':').map(Number); return p.reduce((a, b) => a * 60 + b, 0); };
export const fmtTime = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return h ? `${h}:${pad2(m)}:${pad2(x)}` : `${m}:${pad2(x)}`; };
const INLINE_HEADER_RE = /^\s*(set|disc|cd|encore|e)\s*([ivx]+|\d+)?\s*:\s*(.+)$/i;
const FOOTNOTE_RE = /^[*%#^@$+~]+\s/;
const SUMS_HEADER_RE = /^(ffp|md5)(\s*checksums?)?\s*:$/i;
const romanNum = r => { const v = { i: 1, v: 5, x: 10 }; let n = 0; const s = r.toLowerCase(); for (let i = 0; i < s.length; i++) { const a = v[s[i]], b = v[s[i + 1]] || 0; n += a < b ? -a : a; } return n; };

function setItem(code, title, disc, set, setLabel) {
  let t = clean(title), time = 0, segue = false, note = '';
  const tm = TIME_RE.exec(t); if (tm) { time = toSecs(tm[1]); t = t.slice(0, tm.index).trim(); }
  const sg = SEGUE_RE.exec(t); if (sg) { segue = true; t = t.slice(0, sg.index).trim(); }
  const fn = /\s*([*%#^@$+~]+)$/.exec(t); if (fn) { note = fn[1]; t = t.slice(0, fn.index).trim(); }
  t = t.replace(/^[-–—:.\s]+/, '');
  return { code: code || '', disc, set, setLabel, title: t || '?', time, segue, note };
}
// Tolerant: info files are hand-written. Field names vary, setlists come as d1t01 / 01. / 1) / plain lines under "Set 1:".
export function parseInfo(text) {
  const raw = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = raw.split('\n'), out = { artist: '', date: '', venue: '', city: '', source: '', lineage: '', taper: '', transfer: '', runtime: '', generation: '', notes: '', setlist: [], checksums: { ffp: {}, md5: {} }, extra: [] };
  let disc = 0, set = 0, setLabel = '', field = null, i = 0, head = [], inSetlist = false, noteLines = [];
  // ---- the header: the first lines before any field or setlist (artist, date, venue, city — in that usual order)
  for (; i < lines.length; i++) {
    const l = lines[i].trim(); if (!l) { if (head.length) { i++; break; } continue; }
    if (/^[^:]{1,30}:\s*\S/.test(l) && fieldOf(l.split(':')[0])) break;
    if (HEADER_RE.test(l) || ITEM_RE.test(l) && !findDate(l)) break;
    head.push(l); if (head.length >= 6) { i++; break; }
  }
  for (const l of head) {
    if (!out.artist && findDate(l) && /\s[-–—|]\s/.test(l)) {      // "Artist - 11/27/2026 - Venue, City, ST" on one line
      const parts = l.split(/\s+[-–—|]\s+/).map(clean), di = parts.findIndex(x => findDate(x) && x.replace(/[\d\s./-]/g, '').length < 4);
      if (di >= 0) { out.date = findDate(parts[di]); out.artist = parts.slice(0, di).join(' - '); const rest = parts.slice(di + 1).join(' - '); if (rest) { const [v, ...c] = rest.split(/,\s*/); out.venue = v; out.city = c.join(', '); } continue; }
    }
    if (!out.date && findDate(l) && l.replace(/[\d\s./-]/g, '').length < 12) { out.date = findDate(l); const rest = clean(l.replace(/\(?\b\d{1,4}[-./]\d{1,2}[-./]\d{1,4}\b\)?/, '').replace(/^[-–,\s]+|[-–,\s]+$/g, '')); if (rest && !out.artist) out.artist = rest; continue; }
    if (!out.artist) { const d = findDate(l); if (d && !out.date) { out.date = d; } out.artist = clean(l.replace(/\b\d{4}[-./]\d{1,2}[-./]\d{1,2}\b/, '').replace(/\s[-–]\s*$/, '')); continue; }
    if (!out.venue) { out.venue = l; continue; }
    if (!out.city) { out.city = l; continue; }
    out.extra.push(l);
  }
  // a venue line that is really "Venue, City, ST"
  if (out.venue && !out.city && /,\s*[A-Za-z .]+,\s*[A-Z]{2}\b|,\s*[A-Z]{2}$/.test(out.venue)) { const [v, ...c] = out.venue.split(/,\s*/); out.venue = v; out.city = c.join(', '); }
  const addField = (f, v) => { if (f === 'date') { out.date ||= findDate(v); return; } if (f === 'notes') { if (v) noteLines.push(v); return; } out[f] = out[f] ? out[f] + '\n' + v : v; };
  for (; i < lines.length; i++) {
    const rawLine = lines[i], l = rawLine.trim();
    if (!l) { if (field && field !== 'notes') field = null; continue; }
    if (SUMS_HEADER_RE.test(l)) { field = null; continue; }      // a checksum list's heading, not part of the notes above it
    // checksums pasted into the info file
    let m = /^(.+\.(?:flac|shn|wav|m4a)):([0-9a-f]{32})$/i.exec(l); if (m) { out.checksums.ffp[m[1].trim()] = m[2].toLowerCase(); continue; }
    m = /^([0-9a-f]{32})\s+\*?(.+\.(?:flac|shn|wav|m4a|txt|ffp))$/i.exec(l); if (m) { out.checksums.md5[m[2].trim()] = m[1].toLowerCase(); continue; }
    // "Label: value"
    m = /^([A-Za-z][A-Za-z ./]{0,28}?)\s*[:=]\s*(.*)$/.exec(l);
    const f = m && fieldOf(m[1]);
    if (f && !(f === 'source' && m[1].trim().length === 1 && !m[2])) {          // "S:" shorthand needs a value
      // "Set 1: song, song > song" inline setlists are not fields
      field = f; addField(f, clean(m[2])); inSetlist = false; continue;
    }
    // a set / disc / encore header
    const hm = HEADER_RE.exec(l) || INLINE_HEADER_RE.exec(l);
    if (hm) {
      const k = hm[1].toLowerCase(), n = hm[2] ? (/^\d+$/.test(hm[2]) ? +hm[2] : romanNum(hm[2])) : 0;
      if (k === 'disc' || k === 'cd') { disc = n || disc + 1; } else if (k === 'set') { set = n || set + 1; setLabel = `Set ${set}`; } else if (k === 'encore' || k === 'e') { setLabel = n > 1 ? `Encore ${n}` : 'Encore'; set = set + (set ? 0.5 : 1); } else setLabel = hm[1].replace(/^\w/, c => c.toUpperCase());
      field = null; inSetlist = true;
      if (hm[3]) for (const part of hm[3].split(/,\s*|\s+(?=-*>)/)) {      // "Set 2: a > b, c": "> b" means a segued into b
        const s = part.replace(/^-*>\s*/, ''); if (/^-*>/.test(part) && out.setlist.length) out.setlist[out.setlist.length - 1].segue = true; if (!s.trim()) continue;
        out.setlist.push(setItem('', s, disc, Math.floor(set), setLabel));
      }
      continue;
    }
    // a numbered setlist line
    const im = ITEM_RE.exec(l);
    if (im && !(field && /^\s/.test(rawLine) && !inSetlist)) {
      let code = '', d = disc, tr = 0;
      if (im[3]) { code = (im[1] || '') + (im[2] || '') + im[3]; d = im[1] ? +im[1].slice(1) : disc; tr = +im[3].slice(1); }
      else if (im[4]) { d = +im[4]; tr = +im[5]; } else tr = +im[6];
      if (tr > 0 && tr < 300) { const it = setItem(code, im[7], d, Math.floor(set), setLabel); it.track = tr; out.setlist.push(it); field = null; inSetlist = true; continue; }
    }
    // a field's continuation line (source and lineage often span lines)
    if (field) { addField(field, l); continue; }
    // footnotes ("* with a tease of …") are notes
    if (FOOTNOTE_RE.test(l)) { noteLines.push(l); continue; }
    // plain song lines right under a set header
    if (inSetlist && !/[.!?]$/.test(l) && l.length < 80) { out.setlist.push(setItem('', l, disc, Math.floor(set), setLabel)); continue; }
    noteLines.push(l);
  }
  out.notes = noteLines.join('\n');
  for (const k of ['source', 'lineage', 'taper', 'transfer']) out[k] = out[k].trim();
  out.setlist.forEach((s, n) => { s.pos = n + 1; });
  return out;
}
// The setlist as typed in the editor: "Set 1:" headers and one song per line. Every other line is a song, even one that in
// an info file would read as prose ("Why Don't You?") or as a numbered line ("25 or 6 to 4"). `old`: the setlist being
// edited; what the text doesn't show (codes, disc, footnote marks, MusicBrainz works) is carried over from it.
export function parseSetText(text, old = []) {
  const body = /^\s*(set|disc|cd|encore|e)\b/im.test(text) || /^\s*(d\d+)?t\d+|^\s*\d+[.)]/im.test(text) ? text : 'Set 1:\n' + text;
  const numbered = /^((d\d{1,2})?(s\d)?t\d{1,3}|\d{1,3}\s*[.):\]]|\d{1,3}\s*-\s+|0\d{1,2}[\s-]|\d{1,2}[-.]\d{1,3}\s)/i, MARK = 299;      // MARK: a number we add to a bare line and take off again
  const raw = body.split(/\r?\n/).map(x => x.trim()), plain = l => !l || HEADER_RE.test(l) || INLINE_HEADER_RE.test(l) || FOOTNOTE_RE.test(l);
  const songs = raw.filter(l => !plain(l)), counted = songs.length > 1 && songs.every((l, i) => new RegExp(`^${i + 1}\\s`).test(l));      // "1 Intro", "2 …": a count, not titles
  const lines = raw.map(l => plain(l) || counted || numbered.test(l) ? l : `${MARK}. ${l}`);
  const list = parseInfo('X\n2000-01-01\n\n' + lines.join('\n')).setlist;
  for (const e of list) if (e.track === MARK && !e.code) delete e.track;
  if (list.length === old.length) list.forEach((e, i) => { const o = old[i]; e.code = o.code; e.disc = o.disc; e.track = o.track; if (o.title === e.title) { e.note ||= o.note || ''; if (o.work) e.work = o.work; } });
  else list.forEach(e => { const o = old.find(x => x.title === e.title && x.work); if (o) e.work = o.work; });
  return list;
}
const songCode = s => s.code || (s.track ? `d${s.disc || 1}t${pad2(s.track)}` : '');
const songLine = s => `${s.title || '?'}${s.note || ''}${s.segue ? ' >' : ''}${s.time ? ` [${fmtTime(s.time)}]` : ''}`;
// would this line, without a number, be read back as a song (given that a set or disc header stands above it)?
function readsAsSong(l) {
  if (/[.!?]$/.test(l) || l.length >= 80 || ITEM_RE.test(l) || HEADER_RE.test(l) || INLINE_HEADER_RE.test(l) || FOOTNOTE_RE.test(l)) return false;
  const m = /^([A-Za-z][A-Za-z ./]{0,28}?)\s*[:=]/.exec(l); return !(m && fieldOf(m[1]));
}
// Setlist entries as they will be written: if any bare line would be lost on reading it back (no header above it, or a title
// that looks like something else), the entries without a code are numbered in order within their disc.
function writable(list) {
  const multi = new Set(list.map(s => s.disc || 1)).size > 1; let headed = multi;
  const lost = list.some(s => { headed ||= !!s.setLabel && HEADER_RE.test(`${s.setLabel}:`); return !songCode(s) && !(headed && readsAsSong(songLine(s).trim())); });
  if (!lost) return list;
  const at = new Map();
  return list.map(s => { const d = s.disc || 1, n = s.track || (at.get(d) || 0) + 1; at.set(d, n); return songCode(s) ? s : { ...s, track: n }; });
}
// Writes an info file in the usual order. Keeps what bootleg didn't understand (`extra`) at the end.
export function writeInfo(p) {
  const L = [], put = (label, v) => { if (!clean(v)) return; const [first, ...more] = String(v).split('\n'); L.push(`${label}: ${first.trim()}`); for (const x of more) if (x.trim()) L.push(`  ${x.trim()}`); };
  for (const v of [p.artist, p.date, p.venue, p.city]) if (clean(v)) L.push(clean(v));
  L.push(''); put('Source', p.source); put('Lineage', p.lineage); put('Taper', p.taper); put('Transfer', p.transfer); put('Generation', p.generation); if (L[L.length - 1] !== '') L.push('');
  const list = writable(p.setlist || []), discs = new Set(list.map(s => s.disc || 1)).size; let d = null, lab = null, total = 0;
  for (const s of list) {
    if (discs > 1 && (s.disc || 1) !== d) { if (d !== null) L.push(''); d = s.disc || 1; L.push(`Disc ${d}`); lab = null; }
    if ((s.setLabel || '') !== (lab || '') && s.setLabel) { L.push(`${s.setLabel}:`); } lab = s.setLabel || '';
    const code = songCode(s);
    L.push(`${code ? code + ' - ' : ''}${songLine(s)}`); total += s.time || 0;
  }
  if (total) L.push('', `Total time: ${fmtTime(total)}`); else if (clean(p.runtime)) { L.push(''); put('Runtime', p.runtime); }
  if (clean(p.notes)) L.push('', 'Notes:', ...String(p.notes).split('\n').map(x => x.trimEnd()));
  if (p.extra?.length) L.push('', ...p.extra);
  const ffp = Object.entries(p.checksums?.ffp || {}); if (ffp.length) L.push('', 'ffp:', ...ffp.map(([n, h]) => `${n}:${h}`));
  const md5s = Object.entries(p.checksums?.md5 || {}); if (md5s.length) L.push('', 'md5:', ...md5s.map(([n, h]) => `${h} *${n}`));
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
// Setlist entries from a setlist and the fileset's tracks: by etree code, else by disc/track number, else in order.
export function matchSetlist(setlist, files) {
  const tracks = files.map(f => ({ f, n: parseTrackName(f.name || f) })).filter(x => x.n).sort((a, b) => (a.n.disc || 1) - (b.n.disc || 1) || a.n.track - b.n.track);
  const byCode = new Map(tracks.map(x => [`d${x.n.disc || 1}t${x.n.track}`, x.f])), out = new Map();
  const numbered = setlist.filter(s => s.track), useCodes = numbered.length && numbered.every(s => byCode.has(`d${s.disc || 1}t${s.track}`));
  if (useCodes) { for (const s of setlist) if (s.track && byCode.has(`d${s.disc || 1}t${s.track}`)) out.set(byCode.get(`d${s.disc || 1}t${s.track}`), s); return out; }
  setlist.forEach((s, i) => { if (tracks[i]) out.set(tracks[i].f, s); });
  return out;
}

// ------------------------------------------------------------------ checksums
// .ffp / ffp.txt: `name:md5` (FLAC's audio MD5) · .md5: `md5 *name` or `md5  name` · .st5: shntool's audio MD5, md5 layout
export function parseChecksums(text, kind = '') {
  const map = {}; let type = kind;
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const l = raw.trim(); if (!l || l.startsWith(';') || l.startsWith('#')) continue;
    let m = /^(.+?):([0-9a-f]{32})$/i.exec(l); if (m) { map[m[1].trim()] = m[2].toLowerCase(); type ||= 'ffp'; continue; }
    m = /^([0-9a-f]{32})\s+\*?(.+)$/i.exec(l); if (m) { map[m[2].trim()] = m[1].toLowerCase(); type ||= 'md5'; }
  }
  return { kind: type || 'md5', sums: map };
}
export const checksumKind = name => /ffp/i.test(name) ? 'ffp' : /\.st5$/i.test(name) ? 'st5' : /\.md5$/i.test(name) ? 'md5' : '';
export const ffpText = entries => entries.map(([n, h]) => `${n}:${h}`).join('\n') + '\n';
export const md5Text = entries => entries.map(([n, h]) => `${h} *${n}`).join('\n') + '\n';
// FLAC STREAMINFO holds the MD5 of the decoded audio (what ffp lists): bytes 26–41 of the file. null when not a FLAC or unset.
export async function flacAudioMd5(reader) {
  const b = await reader.read(0, 42); if (b.length < 42 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'fLaC' || (b[4] & 0x7f) !== 0) return null;
  const hex = Array.from(b.subarray(26, 42), x => x.toString(16).padStart(2, '0')).join(''); return /^0+$/.test(hex) ? null : hex;
}
// Compare what a fileset's checksum files say with what was computed: { ok, bad, missing, unchecked }
export function compareSums(expected, actual) {
  const r = { ok: [], bad: [], missing: [], unchecked: [] };
  for (const [name, want] of Object.entries(expected)) { const got = actual[name]; if (got === undefined) r.missing.push(name); else if (got === null) r.unchecked.push(name); else (got === want ? r.ok : r.bad).push(name); }
  return r;
}

// ------------------------------------------------------------------ MusicBrainz setlist syntax
// `@ artist`, `* song`, `# comment`, links `[MBID|name]`; [ ] & escaped as entities (musicbrainz.org/doc/Event/Setlist)
const mbEsc = s => String(s).replace(/&/g, '&amp;').replace(/\[/g, '&lsqb;').replace(/\]/g, '&rsqb;');
const mbUnesc = s => String(s).replace(/&lsqb;|&#91;/g, '[').replace(/&rsqb;|&#93;/g, ']').replace(/&amp;|&#38;/g, '&');
export function toMbSetlist({ performers = [], setlist = [] }) {
  const L = performers.map(p => `@ ${p.musicbrainz ? `[${p.musicbrainz}|${mbEsc(p.name)}]` : mbEsc(p.name)}`); let lab = null;
  for (const s of setlist) { if ((s.setLabel || '') !== (lab ?? '') && s.setLabel) L.push(`# ${s.setLabel}`); lab = s.setLabel || ''; L.push(`* ${s.work ? `[${s.work}|${mbEsc(s.title)}]` : mbEsc(s.title)}`); }
  return L.join('\n');
}
export function fromMbSetlist(text) {
  const performers = [], setlist = []; let setLabel = '', set = 0;
  const link = v => { const m = /^\[([0-9a-f-]{36})\|(.*)\]$/i.exec(v.trim()); return m ? { id: m[1], name: mbUnesc(m[2]) } : { id: '', name: mbUnesc(v.trim()) }; };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const l = raw.trim(); if (!l) continue; const k = l[0], v = l.slice(1).trim();
    if (k === '@') { const x = link(v); performers.push({ name: x.name, musicbrainz: x.id }); }
    else if (k === '#') { setLabel = v; if (/^set\b/i.test(v)) set = +(/\d+/.exec(v)?.[0]) || set + 1; else if (/encore/i.test(v)) set = set || 1; }
    else if (k === '*') { const x = link(v); setlist.push({ code: '', disc: 0, set, setLabel, title: x.name, work: x.id, time: 0, segue: false, note: '' }); }
  }
  setlist.forEach((s, n) => { s.pos = n + 1; });
  return { performers, setlist };
}

// ------------------------------------------------------------------ the sidecar
export function emptySidecar(seed = {}) {
  return { format: SIDECAR_FORMAT, version: SIDECAR_VERSION, id: seed.id || uid(), kind: 'live', event: {}, place: {}, start: '', end: '', performers: [], source: {}, lineage: [], align: null, setlist: [], narrative: [], media: [], rights: {}, share: { location: false, recording: true }, ...seed };
}
export function readSidecar(text) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  if (!j || j.format !== SIDECAR_FORMAT) return null;
  const s = emptySidecar(j); if (!KINDS.includes(s.kind)) s.kind = 'live';
  for (const k of ['performers', 'lineage', 'setlist', 'narrative', 'media']) if (!Array.isArray(s[k])) s[k] = [];
  for (const k of ['event', 'place', 'source', 'rights', 'share']) if (!s[k] || typeof s[k] !== 'object') s[k] = {};
  return s;
}
// key order kept stable so the file diffs cleanly
export const sidecarText = s => JSON.stringify({ format: SIDECAR_FORMAT, version: SIDECAR_VERSION, ...s }, null, 2) + '\n';
// Personal or shareable, per item (docs/PERFORMANCES.md, *Privacy*). Media (photos, video), story entries and the
// recording itself each carry their own mark. Media start personal; the recording and story entries start shareable
// (a story entry is personal when marked `private`).
// Media are listed in the sidecar by file (relative to the fileset's folder); a file without an entry is personal.
export const mediaEntry = (s, file) => (s?.media || []).find(m => m.file === file) || null;
export const isShared = (s, file) => mediaEntry(s, file)?.share === true;
export function setShared(s, file, kind, on) {
  const m = mediaEntry(s, file); if (m) m.share = !!on; else (s.media ||= []).push({ file, kind, share: !!on });
  return s;
}
export const recordingShared = s => s?.share?.recording !== false;
// What leaves the computer (exports, shares): only shareable media and story; no coordinates (place, photos) unless switched on
export function shareable(s) {
  const o = JSON.parse(JSON.stringify(s || {})), loc = !!o.share?.location;
  if (!loc && o.place) delete o.place.geo;
  o.media = (o.media || []).filter(m => m.share === true).map(m => { if (!loc) delete m.geo; return m; });
  o.narrative = (o.narrative || []).filter(n => !n.private);
  return o;
}
function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

// ------------------------------------------------------------------ a show: one or more filesets (sources)
// fileset: { dir, name, set (parseSetName), info (parseInfo or null), side (sidecar or null), files: [{ name, path, ... }] }
export function describe(fs) {
  const s = fs.side || {}, i = fs.info || {}, n = fs.set || {};
  return {
    artist: s.performers?.[0]?.name || i.artist || n.artist || '', date: (s.start || '').slice(0, 10) || i.date || n.date || '',
    venue: s.place?.name || i.venue || n.venue || '', city: s.place?.city || i.city || n.city || '', abbr: n.abbr || '',
    source: sourceTagOf(n, i) || s.source?.tag || '', kind: s.kind || 'live',
  };
}
const normKey = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
export function groupShows(filesets) {
  const shows = new Map();
  for (const fs of filesets) {
    const d = describe(fs); if (!d.date) continue;
    const who = normKey(d.artist) || d.abbr || '?', key = fs.side?.event?.musicbrainz || `${who}|${d.date}`;
    let show = shows.get(key) || [...shows.values()].find(x => x.date === d.date && (x.abbrs.has(d.abbr) && d.abbr || normKey(x.artist) === who));
    if (!show) { show = { key, id: fs.side?.id || key, date: d.date, artist: d.artist, venue: d.venue, city: d.city, kind: d.kind, abbrs: new Set(), sources: [] }; shows.set(key, show); }
    if (d.abbr) show.abbrs.add(d.abbr); show.artist ||= d.artist; show.venue ||= d.venue; show.city ||= d.city; if (fs.side?.id) show.id = fs.side.id;
    show.sources.push({ ...fs, tag: d.source });
  }
  // sources in folder order, not discovery order: file systems list folders in different orders (APFS sorted, ext4 not),
  // and the Shows page opens on the first source
  for (const show of shows.values()) show.sources.sort((a, b) => String(a.dir || '').localeCompare(String(b.dir || '')));
  return [...shows.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.artist.localeCompare(b.artist));
}

// ------------------------------------------------------------------ the Live Music Archive
const stripHtml = s => String(s || '').replace(/<[^>]*>/g, '');
export function setlistText(setlist) {
  const L = []; let lab = null;
  for (const s of setlist || []) { if ((s.setLabel || '') !== (lab ?? '') && s.setLabel) L.push(`${s.setLabel}:`); lab = s.setLabel || ''; L.push(`${s.title}${s.segue ? ' >' : ''}${s.time ? ` [${fmtTime(s.time)}]` : ''}`); }
  return L.join('\n');
}
// The uploader's fields (archive.org/cors/lmaupload): description = setlist; venue, setlist and source required ("unknown").
export function lmaFields({ artist, date, venue, city, abbr, tag, info = {}, setlist = [] }) {
  const unknown = v => clean(stripHtml(v)) ? stripHtml(v).trim() : 'unknown';
  return {
    identifier: etreeSetName(abbr || abbrFor(artist), date, [tag || 'unknown', 'flac16']).replace(/[^A-Za-z0-9._-]/g, ''),
    title: `${artist} Live at ${venue || 'unknown venue'} on ${date}`, creator: artist, date, venue: unknown(venue), coverage: clean(city),
    description: setlist.length ? setlistText(setlist) : 'unknown', source: unknown(info.source), lineage: unknown(info.lineage), taper: clean(info.taper), transferer: clean(info.transfer),
    notes: clean(info.notes) ? info.notes.trim() : '', mediatype: 'etree',
  };
}
// What would stop an LMA upload, and what is only worth a look
export function lmaCheck({ files = [], info = {}, venue, setlist = [], lmaCollection = null, commercial = false, personal = false }) {
  const stop = [], warn = [];
  if (personal) stop.push('This recording is marked personal: mark it shareable to share it.');
  const audio = files.filter(f => /\.(flac|shn|m4a|mp3|ogg|opus|aac|wav|aif|aiff)$/i.test(f.name));
  if (!audio.length) stop.push('No audio files.');
  const lossy = audio.filter(f => !LMA_AUDIO_RE.test(f.name) || f.lossy); if (lossy.length) stop.push(`${lossy.length} file(s) are not FLAC/SHN/ALAC (the LMA takes lossless only): ${lossy.slice(0, 3).map(f => f.name).join(', ')}`);
  if (audio.some(f => /\.(wav|aif|aiff)$/i.test(f.name))) warn.push('WAV/AIFF files: convert to FLAC first.');
  if (commercial) stop.push('Marked as commercially released: not for sharing.');
  if (lmaCollection === false) stop.push('The artist has no Live Music Archive collection: use the Taper’s Section instead.');
  if (!clean(venue)) warn.push('No venue: it will say "unknown".'); if (!setlist.length) warn.push('No setlist: it will say "unknown".'); if (!clean(info.source)) warn.push('No source: it will say "unknown".');
  if (/<[a-z]/i.test(`${info.source} ${info.lineage}`)) warn.push('HTML in source/lineage is removed.');
  return { stop, warn, ok: !stop.length };
}
// Taper's Section (artists without an LMA collection): a Community Audio item with the subject "taperssection"
export function tapersSectionFields(f) {
  return { title: f.title, creator: f.creator, date: f.date, subject: 'taperssection', mediatype: 'audio', description: [`${f.date} — ${f.venue}${f.coverage ? ', ' + f.coverage : ''}`, '', `Source: ${f.source}`, `Lineage: ${f.lineage}`, f.taper ? `Taper: ${f.taper}` : '', '', f.description, f.notes ? '\n' + f.notes : ''].filter(x => x !== '').join('\n') };
}
// The renames an LMA-ready copy needs: tracks in setlist order → abbrYYYY-MM-DDd1t01.flac
export function exportPlan({ abbr, date, tag, files, setlistFor = () => null }) {
  const audio = files.filter(f => LMA_AUDIO_RE.test(f.name)).map(f => ({ f, n: parseTrackName(f.name) || { disc: 0, track: 0 } }));
  audio.sort((a, b) => (a.n.disc || 1) - (b.n.disc || 1) || a.n.track - b.n.track || a.f.name.localeCompare(b.f.name, undefined, { numeric: true }));
  const counters = new Map(), folder = etreeSetName(abbr, date, [tag || 'unknown', 'flac16']);
  const items = audio.map(({ f, n }) => { const disc = n.disc || 1, t = (counters.get(disc) || 0) + 1; counters.set(disc, t); return { from: f, to: etreeTrackName(abbr, date, disc, t, f.name.slice(f.name.lastIndexOf('.'))), disc, track: t, entry: setlistFor(f) }; });
  return { folder, items, info: `${etreeBase(abbr, date)}.txt`, ffp: `${etreeBase(abbr, date)}.ffp.txt`, md5: `${etreeBase(abbr, date)}.md5` };
}
// The shareable photos and video that go in the pack beside the audio: photos/<name>, video/<name>
// media: [{ file (relative), path (absolute), kind }] — only those marked shareable are taken
export function packMedia(side, media) {
  const used = new Set();
  return media.filter(m => isShared(side, m.file)).map(m => {
    let name = m.file.split('/').pop(); const dir = m.kind === 'video' ? 'video' : 'photos';
    for (let n = 2; used.has(`${dir}/${name}`); n++) name = name.replace(/(\.[^.]+)?$/, `-${n}$1`);
    used.add(`${dir}/${name}`); return { ...m, to: `${dir}/${name}` };
  });
}

// A function giving each name once: a repeat gets "-2", "-3" … (before the extension with `file`; as an etree ".2" tag for folders)
export function uniqueNames() {
  const used = new Set();
  return (name, file = false) => {
    let out = name;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = file ? name.replace(/(\.[^./]+)?$/, `-${n}$1`) : `${name}.${n}`;
    used.add(out.toLowerCase()); return out;
  };
}
// A recording's start as the sidecar keeps it: local time with its offset, so the date in it is the date on the wall (in UTC
// an evening show in the Americas is already "tomorrow"). A start that falls on another day than the show's date (an encore
// after midnight, a wrong recorder clock) gives the show's date alone.
export function localStamp(ms, date) {
  if (!ms) return date;
  const d = new Date(ms), off = -d.getTimezoneOffset(), a = Math.abs(off); if (localDate(ms) !== date) return date;
  return `${date}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}${off < 0 ? '-' : '+'}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`;
}

// ------------------------------------------------------------------ loose captures → proposed shows
// item: { path, name, kind: 'audio'|'video'|'photo', start: ms|null, end: ms|null, geo: {lat, lon}|null, device: '' }
export function distanceM(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lon - a.lon);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h));
}
export function groupCaptures(items, { gapMs = 3 * 3600e3, farM = 2000 } = {}) {
  const timed = items.filter(x => x.start != null).sort((a, b) => a.start - b.start), groups = [];
  for (const it of timed) {
    const g = groups[groups.length - 1], last = g && g.items[g.items.length - 1], lastEnd = last && (last.end ?? last.start);
    const near = !g || !it.geo || !g.geo || distanceM(g.geo, it.geo) <= farM;
    if (g && it.start - lastEnd <= gapMs && near) { g.items.push(it); g.geo ||= it.geo || null; } else groups.push({ items: [it], geo: it.geo || null });
  }
  const loose = items.filter(x => x.start == null); if (loose.length) groups.push({ items: loose, geo: null, untimed: true });
  return groups.map(g => {
    const t0 = g.items.find(x => x.start != null)?.start, devices = [...new Set(g.items.filter(x => x.kind !== 'photo').map(x => x.device || '').filter(Boolean))];
    return { ...g, start: t0 ?? null, end: Math.max(...g.items.map(x => x.end ?? x.start ?? 0)) || null, date: t0 != null ? localDate(t0) : '', devices, sources: sourcesOf(g.items) };
  });
}
// one source per recording device; photos are media, not a source
function sourcesOf(items) { const m = new Map(); for (const it of items) if (it.kind !== 'photo') { const k = it.device || (it.kind === 'video' ? 'video' : 'recorder'); (m.get(k) || m.set(k, []).get(k)).push(it); } return [...m].map(([device, files]) => ({ device, kind: files.every(f => f.kind === 'video') ? 'video' : 'audio', files: files.sort((a, b) => (a.start ?? 0) - (b.start ?? 0)) })); }
const localDate = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate() )}`; };
// Wall-clock notes ("21:40 — …") onto a recording: seconds from its start, or null if outside it
export function atInRecording(noteMs, rec) { if (rec.start == null) return null; const s = (noteMs - rec.start) / 1000; return s >= 0 && (rec.end == null || noteMs <= rec.end) ? s : null; }
// A Source line from what the recorder says about itself
export function sourceLine({ device = '', mics = '', rate = 0, bits = 0, format = '' }) {
  const fmt = rate ? `${format || 'WAV'} ${bits || 16}/${Math.round(rate / 100) / 10}` : format;
  return [mics, device, fmt].filter(Boolean).join(' > ');
}
// bootleg's own steps, in the community's shorthand
export const lineageLine = (steps, origin = '') => [origin, ...steps.map(s => [s.tool, s.detail].filter(Boolean).join(' '))].filter(Boolean).join(' > ');
