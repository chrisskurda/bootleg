// The Shows page (docs/PERFORMANCES.md): live and studio recordings kept as etree filesets, found by the library
// (lib.shows). A list of shows; for the chosen one its sources, setlist (play from any song), the story, photos and video,
// place and links, checksum checks. Edit writes the info .txt and bootleg.json back into the folder; Share prepares
// what the Live Music Archive / Taper's Section, MusicBrainz and setlist.fm want; Import turns a recorder's card or a
// phone's files into new filesets. Formats and rules are in performances.js; file metadata in perf-media.js.
import { rangeReader } from './source.js';
import { writeInfo, parseInfo, emptySidecar, sidecarText, shareable, setlistText, toMbSetlist, fromMbSetlist, lmaFields, lmaCheck, tapersSectionFields, exportPlan, ffpText, flacAudioMd5, compareSums, fmtTime, abbrFor, etreeSetName, etreeTrackName, etreeBase, groupCaptures, sourceLine, lineageLine, describe, KINDS, SOURCE_TAGS, SIDECAR, parseTrackName, isShared, setShared, recordingShared, packMedia, parseSetText, localStamp, uniqueNames } from './performances.js';
import { readMedia, kindOf, locationRanges } from './perf-media.js';
import { md5 } from './sources/md5.js';

const MB = 'https://musicbrainz.org/ws/2';
const RIGHTS = [['', 'Not checked'], ['trade-friendly', 'Trade-friendly (taping and trading allowed)'], ['lma', 'Has a Live Music Archive collection'], ['no-trading', 'No trading allowed'], ['commercial', 'Commercially released: never share']];
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function initShows({ h, $, lib, play, toast, TAURI, netFetch, openExternal, saveText, addFolder, version = () => '0' }) {
  const view = $('#view-shows'); let selKey = null, srcIdx = 0, checks = new Map();
  const listEl = h('div', { class: 'showlist' }), detailEl = h('div', { class: 'showdetail' });
  const bar = h('div', { class: 'toolbar' }, h('span', { class: 'muted small' }, 'Live and studio recordings, kept the way tapers keep them: one folder per source, an info .txt, checksums.'), h('span', { style: 'flex:1' }),
    h('button', { class: 'btn primary', onclick: () => importDialog(), title: 'Recordings, photos and video from a recorder’s card or a phone → new show folders' }, 'Import a show…'));
  const empty = h('div', { class: 'empty' }, h('b', {}, 'No shows yet.'), h('br'), 'A show is a folder of a live or studio recording, the way the taping community keeps them: named like ', h('code', {}, 'ph2000-04-20.aud.flac16'), ' or ', h('code', {}, 'Artist - 2026-11-27 - Venue'), ', with an info .txt (source, lineage, setlist) and ffp/md5 checksums. Add a folder that has them to your library, or import recordings with ', h('b', {}, 'Import a show…'), '.');
  view.append(bar, h('div', { class: 'split shows' }, listEl, detailEl), empty);
  const ua = () => ({ Accept: 'application/json', 'User-Agent': `bootleg/${version()} ( https://musicbrainz.org/doc/MusicBrainz_API )` });
  const write = async (path, text) => { if (TAURI) return TAURI.core.invoke('perf_write', { path, text }); await saveText(path.split('/').pop(), text, 'text/plain'); };
  const copyBtn = (text, label = 'Copy') => h('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Could not copy', true); } } }, label);
  const link = (url, label) => h('button', { class: 'link small', title: url, onclick: () => openExternal(url) }, label);

  // ---- the list
  const matches = (s, q) => !q || [s.artist, s.venue, s.city, s.date, ...s.sources.map(x => x.tag)].join(' ').toLowerCase().includes(q.toLowerCase());
  function render(q = '') {
    if (view.hidden) return;
    const shows = lib.shows.filter(s => matches(s, q)); empty.hidden = !!lib.shows.length; view.querySelector('.split').hidden = !lib.shows.length;
    if (!shows.some(s => s.key === selKey)) { selKey = shows[0]?.key || null; srcIdx = 0; }
    listEl.replaceChildren(...shows.map(s => h('div', { class: 'srow2' + (s.key === selKey ? ' sel' : ''), onclick: () => { selKey = s.key; srcIdx = 0; render(q); } },
      h('div', { class: 'sdate' }, s.date), h('div', { class: 'stext' }, h('div', { class: 'tt' }, s.artist || 'Unknown artist'), h('div', { class: 'muted small' }, [s.venue, s.city].filter(Boolean).join(', ') || '—'), h('div', {}, ...s.sources.map(x => h('span', { class: 'chip' }, x.tag || 'source')))))));
    paint(shows.find(s => s.key === selKey));
  }
  const count = () => lib.shows.length;

  // ---- one show
  const tracksOf = fs => fs.tracks.slice().sort((a, b) => (a.disc || 1) - (b.disc || 1) || (a.track || 0) - (b.track || 0) || a.src.name.localeCompare(b.src.name, undefined, { numeric: true }));
  const entryTrack = fs => { const m = new Map(); for (const t of fs.tracks) { const e = fs.match.get(t.src.path); if (e) m.set(e, t); } return m; };
  function paint(show) {
    if (!show) { detailEl.replaceChildren(); return; }
    const fs = show.sources[Math.min(srcIdx, show.sources.length - 1)], d = describe(fs), side = fs.side || {}, info = fs.info || {}, ts = tracksOf(fs), byEntry = entryTrack(fs);
    const setlist = fs.setlist?.length ? fs.setlist : show.sources.find(x => x.setlist?.length)?.setlist || [];
    const story = show.sources.flatMap(x => (x.side?.narrative || []).map(n => ({ n, fs: x }))).sort((a, b) => String(a.n.at || '').localeCompare(String(b.n.at || '')));
    const media = mediaOf(show), videos = media.filter(m => m.kind === 'video').map(m => m.v);
    const chk = checks.get(fs.dir);
    detailEl.replaceChildren(
      h('div', { class: 'showhead' },
        h('div', { class: 'big' }, show.artist || 'Unknown artist'),
        h('div', { class: 'muted' }, [show.date, show.venue, show.city].filter(Boolean).join(' · '), ' ', h('span', { class: 'chip' }, d.kind)),
        h('div', { class: 'acts' },
          h('button', { class: 'btn primary', disabled: !ts.length, onclick: () => play(ts, 0) }, '▶ Play the show'),
          h('button', { class: 'btn', onclick: () => editDialog(show, fs) }, 'Edit…'),
          h('button', { class: 'btn', onclick: () => shareDialog(show, fs) }, 'Share…'),
          h('button', { class: 'btn', onclick: () => mbDialog(show, fs) }, 'MusicBrainz…'),
          h('button', { class: 'btn', title: 'Check the files against the fileset’s ffp / md5 checksums', disabled: !Object.keys(fs.sums || {}).length, onclick: () => verify(fs).then(() => render($('#search')?.value || '')) }, 'Check files'))),
      show.sources.length > 1 ? h('div', { class: 'tabs' }, ...show.sources.map((x, i) => h('button', { class: 'btn small' + (x === fs ? ' on' : ''), onclick: () => { srcIdx = i; paint(show); } }, `${x.tag || 'source'} · ${x.name}`))) : '',
      h('section', { class: 'showsec' }, h('h4', {}, 'Source'), h('div', { class: 'muted small mono' }, fs.dir),
        h('div', { class: 'small' }, 'This recording: ', shareChip(recordingShared(side), on => saveSide(fs, { ...(fs.side || emptySidecar()), share: { ...(fs.side?.share || {}), recording: on } }).then(() => paint(show)), 'shareable: Share… can pack it', 'personal: Share… won’t pack it')),
        kv('Source', info.source || side.source?.devices?.join(', ')), kv('Lineage', info.lineage || (side.lineage?.length ? lineageLine(side.lineage) : '')), kv('Taper', info.taper), kv('Transfer', info.transfer),
        Object.keys(fs.sums || {}).length ? h('div', { class: 'small' }, `${fs.sumKind || 'md5'}: ${Object.keys(fs.sums).length} files`, chk ? h('span', { class: 'chip' + (chk.bad.length ? ' defchip' : '') }, chk.bad.length ? `${chk.bad.length} do not match` : `${chk.ok.length} match`) : '', chk?.unchecked.length ? h('span', { class: 'muted' }, ` · ${chk.unchecked.length} not checkable here`) : '', chk?.missing.length ? h('span', { class: 'muted' }, ` · ${chk.missing.length} missing`) : '') : h('div', { class: 'muted small' }, 'No checksum file.')),
      h('section', { class: 'showsec' }, h('h4', {}, 'Setlist'), setlist.length ? setRows(setlist, byEntry, ts) : ts.length ? h('div', {}, ...ts.map((t, i) => songRow(null, t, () => play(ts, i)))) : h('div', { class: 'muted' }, 'No setlist yet: Edit… or MusicBrainz…')),
      h('section', { class: 'showsec' }, h('h4', {}, 'The story'), ...story.map(({ n, fs: o }) => h('div', { class: 'storyline' }, n.at ? h('span', { class: 'chip time' }, String(n.at).replace('T', ' ').slice(0, 16)) : '', n.author ? h('b', {}, n.author + ': ') : '', n.text, ' ',
          shareChip(!n.private, on => { const sd = o.side; n.private = !on; if (!n.private) delete n.private; return saveSide(o, sd).then(() => paint(show)); }, 'shareable: goes in shares and packs', 'personal: only here'))),
        storyAdd(show, fs)),
      media.length ? h('section', { class: 'showsec' }, h('h4', {}, 'Photos and video'),
        h('div', { class: 'toolbar small' }, h('span', { class: 'muted' }, `${media.filter(m => isShared(m.fs.side, m.file)).length} of ${media.length} shareable. New ones start personal.`), h('span', { style: 'flex:1' }),
          h('button', { class: 'btn small', onclick: () => markAll(show, media, true) }, 'All shareable'), h('button', { class: 'btn small', onclick: () => markAll(show, media, false) }, 'All personal')),
        h('div', { class: 'photogrid' }, ...media.map(m => h('div', { class: 'phcell' },
          m.kind === 'photo' ? h('a', { class: 'ph', title: m.file, onclick: () => openExternal(m.src.url()) }, h('img', { src: m.src.url(), loading: 'lazy', alt: m.file })) : h('button', { class: 'btn vidcell', title: m.file, onclick: () => play(videos, videos.indexOf(m.v)) }, '▶ ', m.v.title || m.src.name),
          shareChip(isShared(m.fs.side, m.file), on => saveSide(m.fs, setShared(m.fs.side || emptySidecar(), m.file, m.kind, on)).then(() => paint(show)), 'shareable: goes in the pack', 'personal: stays here'))))) : '',
      h('section', { class: 'showsec' }, h('h4', {}, 'Place and links'),
        kv('Venue', show.venue), kv('City', show.city), side.place?.geo ? kv('Location', `${side.place.geo.lat.toFixed(5)}, ${side.place.geo.lon.toFixed(5)} (${side.share?.location ? 'shared' : 'private: left out of exports'})`) : '',
        h('div', { class: 'links' }, side.event?.musicbrainz ? link(`https://musicbrainz.org/event/${side.event.musicbrainz}`, 'MusicBrainz event') : '', side.place?.musicbrainz ? link(`https://musicbrainz.org/place/${side.place.musicbrainz}`, 'MusicBrainz place') : '',
          side.event?.setlistfm ? link(side.event.setlistfm, 'setlist.fm') : link(`https://www.setlist.fm/search?query=${encodeURIComponent(`${show.artist} ${show.date}`)}`, 'Find on setlist.fm'),
          side.event?.archive ? link(`https://archive.org/details/${side.event.archive}`, 'archive.org') : '', side.event?.etree ? link(`https://db.etree.org/shn/${side.event.etree}`, 'etree db') : ''),
        side.rights?.policy ? kv('Taping policy', RIGHTS.find(r => r[0] === side.rights.policy)?.[1] || side.rights.policy) : ''),
      info.notes ? h('section', { class: 'showsec' }, h('h4', {}, 'Notes (info file)'), h('div', { class: 'nfotext' }, info.notes)) : '');
  }
  // photos and video of a show, each with the fileset it lives in and its path inside that folder (how bootleg.json names it)
  const rel = (dir, p) => p.startsWith(dir + '/') ? p.slice(dir.length + 1) : p.split('/').pop();
  function mediaOf(show) {
    return show.sources.flatMap(x => [...x.images.map(src => ({ src, fs: x, file: rel(x.dir, src.path), kind: 'photo' })),
      ...lib.videos.filter(v => v.perf === x.dir).map(v => ({ src: v.src, v, fs: x, file: rel(x.dir, v.src.path), kind: 'video' }))]);
  }
  // personal / shareable, one click to switch
  const shareChip = (on, set, yes, no) => h('button', { class: 'chip sharechip' + (on ? ' on' : ''), title: on ? yes : no, onclick: async e => { e.stopPropagation(); e.target.disabled = true; try { await set(!on); } catch (err) { toast(String(err.message || err), true); e.target.disabled = false; } } }, on ? 'Shareable' : 'Personal');
  async function markAll(show, media, on) {
    const by = new Map(); for (const m of media) { const sd = by.get(m.fs) || by.set(m.fs, m.fs.side || emptySidecar()).get(m.fs); setShared(sd, m.file, m.kind, on); }
    try { for (const [fs, sd] of by) await saveSide(fs, sd); } catch (e) { toast(String(e.message || e), true); } paint(show);
  }
  const kv = (k, v) => v ? h('div', { class: 'kv' }, h('span', { class: 'muted' }, k), h('span', { class: 'pre' }, v)) : '';
  function setRows(setlist, byEntry, ts) {
    const rows = []; let lab = null;
    for (const e of setlist) { if ((e.setLabel || '') !== (lab ?? '') && e.setLabel) rows.push(h('div', { class: 'setlab' }, e.setLabel)); lab = e.setLabel || ''; const t = byEntry.get(e); rows.push(songRow(e, t, t ? () => play(ts, ts.indexOf(t)) : null)); }
    return h('div', {}, ...rows);
  }
  const songRow = (e, t, onplay) => h('div', { class: 'setrow' + (onplay ? '' : ' nofile') },
    h('button', { class: 'pl', disabled: !onplay, onclick: onplay || undefined, title: onplay ? 'Play from here' : 'No file for this song' }, onplay ? '▶' : '·'),
    h('span', { class: 'tt' }, e ? e.title : t.title, e?.segue ? ' >' : '', e?.note ? h('sup', {}, e.note) : ''), h('span', { class: 'tm' }, fmtTime(t?.duration || e?.time || 0)));

  function storyAdd(show, fs) {
    const ta = h('textarea', { rows: 2, placeholder: 'Add to the story: what happened, who you were with, what the sound was like…' }), priv = h('input', { type: 'checkbox' });
    return h('div', { class: 'storyadd' }, ta, h('label', { class: 'small muted' }, priv, ' only for me (left out of shares)'),
      h('button', { class: 'btn small', onclick: async () => { const text = ta.value.trim(); if (!text) return; const side = fs.side || emptySidecar(); side.narrative = [...(side.narrative || []), { at: new Date().toISOString(), text, ...(priv.checked ? { private: true } : {}) }]; await saveSide(fs, side); ta.value = ''; paint(show); } }, 'Add'));
  }

  // ---- saving back into the folder
  const infoPath = fs => `${fs.dir}/${fs.infoSrc?.name || (fs.set?.style === 'etree' ? `${etreeBase(fs.set.abbr, fs.set.date)}.txt` : 'info.txt')}`;
  // A file that is there but couldn't be read (a typo made by hand, a share that dropped) is never replaced with a new one:
  // everything in it would be lost.
  const guard = (fs, have, src, name) => { if (!src || have) return; fs.loaded = false; lib._perfSoon();      // read it again: the failure may have passed
    throw new Error(`${name} in this folder couldn’t be read, so bootleg won’t overwrite it. Fix or move the file, then try again.`);
  };
  async function saveSide(fs, side) { guard(fs, fs.side, fs.jsonSrc, SIDECAR); await write(`${fs.dir}/${SIDECAR}`, sidecarText(side)); fs.side = side; refresh(fs); }
  async function saveInfo(fs, info) { guard(fs, fs.info, fs.infoSrc, fs.infoSrc?.name); const text = writeInfo(info); await write(infoPath(fs), text); fs.info = parseInfo(text); refresh(fs); }
  function refresh(fs) { lib._matchFileset(fs); lib._memo = {}; lib._nfoSoon(); lib._changed(); }

  // ---- checksums: ffp/st5 = the FLAC's audio MD5 (STREAMINFO); md5 = the whole file (read here, files up to 400 MB)
  async function verify(fs) {
    const actual = {}, byName = new Map(fs.tracks.map(t => [t.src.name, t.src]));
    toast('Checking files…');
    for (const name of Object.keys(fs.sums)) {
      const src = byName.get(name.split(/[\\/]/).pop()); if (!src) continue;
      try {
        if (fs.sumKind === 'ffp' || fs.sumKind === 'st5') actual[name] = /\.flac$/i.test(name) ? await flacAudioMd5(src.reader()) : null;
        else if (src.size <= 400 * 2 ** 20) { const r = src.reader(); actual[name] = md5(await r.read(0, src.size)); } else actual[name] = null;
      } catch { actual[name] = null; }
    }
    const res = compareSums(fs.sums, actual); checks.set(fs.dir, res);
    toast(res.bad.length ? `${res.bad.length} file(s) do not match their checksums` : `${res.ok.length} file(s) match`, !!res.bad.length);
  }

  // ---- Edit: the info file's fields + bootleg's sidecar
  function dialog(title, body, actions, cls = '') {
    const dlg = h('dialog', { class: 'tagdlg wide ' + cls, 'aria-label': title }), close = () => { dlg.close(); dlg.remove(); };
    dlg.append(h('form', { method: 'dialog', onsubmit: e => e.preventDefault() }, h('h3', {}, title), body, h('div', { class: 'dlgacts' }, ...actions(close), h('button', { class: 'btn', type: 'button', onclick: close }, 'Close'))));
    dlg.addEventListener('cancel', () => dlg.remove()); document.body.append(dlg); dlg.showModal(); return { dlg, close };
  }
  const field = (label, el, hint = '') => h('label', { class: 'fld' }, h('span', {}, label), el, hint ? h('span', { class: 'muted small' }, hint) : '');
  const inp = (v, attrs = {}) => h('input', { value: v ?? '', ...attrs }), area = (v, rows = 3) => { const t = h('textarea', { rows }); t.value = v ?? ''; return t; };
  const sel = (opts, v) => { const s = h('select', {}, ...opts.map(([k, l]) => h('option', { value: k }, l))); s.value = v ?? ''; return s; };
  function editDialog(show, fs) {
    const i = fs.info || {}, s = fs.side || emptySidecar(), d = describe(fs);
    const F = { artist: inp(d.artist), date: inp(d.date, { placeholder: 'YYYY-MM-DD' }), venue: inp(d.venue), city: inp(d.city), kind: sel(KINDS.map(k => [k, k]), s.kind), tag: sel(SOURCE_TAGS.map(k => [k, k]), d.source || ''),
      source: area(i.source, 2), lineage: area(i.lineage, 2), taper: inp(i.taper), transfer: inp(i.transfer), setlist: area(setlistText(fs.setlist || []), 10), notes: area(i.notes, 3),
      lat: inp(s.place?.geo?.lat ?? '', { placeholder: 'latitude' }), lon: inp(s.place?.geo?.lon ?? '', { placeholder: 'longitude' }), shareLoc: h('input', { type: 'checkbox', checked: !!s.share?.location }),
      mb: inp(s.event?.musicbrainz, { placeholder: 'event MBID' }), sfm: inp(s.event?.setlistfm, { placeholder: 'https://www.setlist.fm/setlist/…' }), ia: inp(s.event?.archive, { placeholder: 'LMA identifier' }), etree: inp(s.event?.etree, { placeholder: 'shnid' }), rights: sel(RIGHTS, s.rights?.policy || '') };
    const body = h('div', { class: 'perfform' },
      h('div', { class: 'grid2' }, field('Artist', F.artist), field('Date', F.date), field('Venue', F.venue), field('City', F.city), field('Kind', F.kind), field('Source type', F.tag, 'aud = audience mics, sbd = soundboard, mtx = matrix')),
      field('Source', F.source, 'The recording chain, e.g. Schoeps MK4 > KC5 > CMC6 > MixPre-6 (24/48)'), field('Lineage', F.lineage, 'The transfer chain to FLAC, e.g. SD > Audacity (tracking) > FLAC 8'),
      h('div', { class: 'grid2' }, field('Taper', F.taper), field('Transfer', F.transfer)),
      field('Setlist', F.setlist, '"Set 1:" / "Encore:" headers, one song per line; end with " >" for a segue, "[5:12]" for a time'), field('Notes', F.notes, 'Flaws, splices, patches (not a repeat of the fields above)'),
      h('h4', {}, 'Kept in bootleg.json'),
      h('div', { class: 'grid2' }, field('Latitude', F.lat), field('Longitude', F.lon)), h('label', { class: 'small' }, F.shareLoc, ' Include the location when sharing (off: exports leave it out)'),
      h('div', { class: 'grid2' }, field('MusicBrainz event', F.mb), field('setlist.fm', F.sfm), field('archive.org (LMA)', F.ia), field('etree db', F.etree)), field('Taping policy', F.rights));
    dialog(`Edit: ${show.artist} ${show.date}`, body, close => [h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      try {
        const v = k => F[k].value.trim(), setlist = parseSetText(F.setlist.value, fs.setlist || []);
        await saveInfo(fs, { ...i, artist: v('artist'), date: v('date'), venue: v('venue'), city: v('city'), source: v('source'), lineage: v('lineage'), taper: v('taper'), transfer: v('transfer'), notes: F.notes.value.trim(), setlist, checksums: i.checksums || { ffp: {}, md5: {} }, extra: i.extra || [] });
        const lat = parseFloat(v('lat')), lon = parseFloat(v('lon')), side = { ...s, kind: F.kind.value, start: s.start && v('date') === d.date ? s.start : v('date'),      // a corrected date wins over the old start
          performers: s.performers?.[0]?.name === v('artist') ? s.performers : [{ name: v('artist') }], setlist: setlist.some(e => e.work) ? setlist : [],
          place: { ...s.place, name: v('venue'), city: v('city'), ...(Number.isFinite(lat) && Number.isFinite(lon) ? { geo: { lat, lon } } : { geo: undefined }) }, share: { ...s.share, location: F.shareLoc.checked },
          event: { ...s.event, musicbrainz: v('mb'), setlistfm: v('sfm'), archive: v('ia'), etree: v('etree') }, source: { ...s.source, tag: F.tag.value }, rights: { ...s.rights, policy: F.rights.value, checked: F.rights.value ? new Date().toISOString().slice(0, 10) : '' } };
        if (!side.place.geo) delete side.place.geo;
        await saveSide(fs, side); toast('Saved the info file and bootleg.json'); close();
      } catch (e) { toast(String(e.message || e), true); }
    } }, 'Save')]);
  }

  // ---- MusicBrainz: find the event, take its performers, place (with coordinates) and setlist
  async function mbGet(path) { const r = await netFetch(`${MB}/${path}${path.includes('?') ? '&' : '?'}fmt=json`, { headers: ua() }); if (!r.ok) throw new Error(`MusicBrainz: HTTP ${r.status}`); return r.json(); }
  function mbDialog(show, fs) {
    const status = h('div', { class: 'muted small', role: 'status' }, 'Searching MusicBrainz…'), list = h('div', { class: 'mblist' });
    const q = h('input', { value: `artist:"${show.artist}" AND begin:${show.date}` });
    const search = async () => {
      status.textContent = 'Searching MusicBrainz…'; list.replaceChildren();
      try {
        const res = await mbGet(`event?query=${encodeURIComponent(q.value)}&limit=10`), evs = res.events || [];
        status.textContent = evs.length ? 'Pick the event. Its performers, place and setlist fill in what this show lacks (your own setlist stays unless you choose MusicBrainz’s).' : 'No event found. You can add it on MusicBrainz (Share… has the setlist ready in its syntax).';
        list.replaceChildren(...evs.map(e => h('div', { class: 'srow2' }, h('div', { class: 'stext' }, h('div', { class: 'tt' }, e.name), h('div', { class: 'muted small' }, [e['life-span']?.begin, e.type, (e.relations || []).filter(r => r['target-type'] === 'place').map(r => r.place?.name).join(', ')].filter(Boolean).join(' · '))),
          h('button', { class: 'btn small', type: 'button', onclick: () => apply(e.id, false) }, 'Use'), h('button', { class: 'btn small', type: 'button', onclick: () => apply(e.id, true), title: 'Also replace this show’s setlist with MusicBrainz’s' }, 'Use, with its setlist'))));
      } catch (e) { status.textContent = String(e.message || e); }
    };
    const apply = async (id, takeSetlist) => {
      try {
        status.textContent = 'Reading the event…';
        const e = await mbGet(`event/${id}?inc=artist-rels+place-rels`), side = fs.side || emptySidecar();
        const perf = (e.relations || []).filter(r => r['target-type'] === 'artist').map(r => ({ name: r.artist.name, musicbrainz: r.artist.id, role: /support/.test(r.type) ? 'support' : 'main' }));
        const pr = (e.relations || []).find(r => r['target-type'] === 'place'); let place = side.place || {};
        if (pr) { await sleep(1100); const p = await mbGet(`place/${pr.place.id}?inc=area-rels`).catch(() => pr.place); const c = p.coordinates; place = { ...place, name: p.name, city: place.city || p.area?.name || '', musicbrainz: p.id, ...(c?.latitude != null && !place.geo ? { geo: { lat: +c.latitude, lon: +c.longitude } } : {}) }; }
        side.event = { ...side.event, musicbrainz: e.id }; if (perf.length) side.performers = perf; side.place = place;
        const mbSet = e.setlist ? fromMbSetlist(e.setlist) : null;
        if (mbSet?.setlist.length && (takeSetlist || !(fs.setlist || []).length)) { side.setlist = mbSet.setlist; if (fs.info || takeSetlist) await saveInfo(fs, { ...(fs.info || parseInfo('')), artist: fs.info?.artist || perf[0]?.name || show.artist, date: fs.info?.date || show.date, venue: fs.info?.venue || place.name || '', city: fs.info?.city || place.city || '', setlist: mbSet.setlist }); }
        else if (mbSet?.setlist.length) side.setlist = (fs.setlist || []).map(x => ({ ...x, work: x.work || mbSet.setlist.find(y => y.title.toLowerCase() === x.title.toLowerCase())?.work || '' }));
        await saveSide(fs, side); toast('Linked to MusicBrainz'); status.textContent = `Linked: ${e.name}${place.name ? ' at ' + place.name : ''}${mbSet ? ` · setlist of ${mbSet.setlist.length} songs (MusicBrainz setlist text; credit MusicBrainz when you share it)` : ''}`;
      } catch (err) { status.textContent = String(err.message || err); }
    };
    dialog('MusicBrainz event', h('div', {}, h('div', { class: 'toolbar' }, q, h('button', { class: 'btn', type: 'button', onclick: search }, 'Search')), status, list), () => [link('https://musicbrainz.org/event/create', 'Add an event on MusicBrainz')]);
    search();
  }

  // ---- Share: Live Music Archive / Taper's Section, MusicBrainz, setlist.fm (what leaves the computer is shareable())
  function shareDialog(show, fs) {
    const d = describe(fs), side = shareable(fs.side || emptySidecar()), info = fs.info || {}, setlist = fs.setlist || [], abbr = d.abbr || abbrFor(show.artist);
    const commercial = side.rights?.policy === 'commercial' || side.rights?.policy === 'no-trading';
    const media = mediaOf(show).filter(m => m.fs === fs), packed = packMedia(fs.side, media), loc = !!fs.side?.share?.location;
    const files = fs.tracks.map(t => ({ name: t.src.name })), f = lmaFields({ artist: show.artist, date: show.date, venue: show.venue, city: show.city, abbr, tag: d.source, info, setlist });
    let lmaColl = side.rights?.policy === 'lma' ? true : null;
    const out = h('div', {});
    const paintShare = () => {
      const ck = lmaCheck({ files, info, venue: show.venue, setlist, lmaCollection: lmaColl, commercial, personal: !recordingShared(fs.side) }), ts = tapersSectionFields(f);
      const tbl = obj => h('table', { class: 'kvt' }, ...Object.entries(obj).filter(([, v]) => v).map(([k, v]) => h('tr', {}, h('td', { class: 'muted' }, k), h('td', { class: 'pre' }, v), h('td', {}, copyBtn(v)))));
      out.replaceChildren(
        h('h4', {}, 'Live Music Archive'),
        commercial ? h('div', { class: 'warnbox' }, 'This show is marked as not for trading or commercially released, so bootleg won’t prepare it for sharing.') : '',
        ...ck.stop.map(x => h('div', { class: 'warnbox' }, x)), ...ck.warn.map(x => h('div', { class: 'muted small' }, '• ', x)),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', type: 'button', onclick: async () => { lmaColl = await lmaCollection(show.artist); paintShare(); } }, 'Check archive.org for the artist’s collection'),
          lmaColl === true ? h('span', { class: 'chip' }, 'LMA collection found') : lmaColl === false ? h('span', { class: 'chip defchip' }, 'no LMA collection') : '',
          link('https://archive.org/cors/lmaupload/lmaupload.html', 'LMA upload guide'), link('https://archive.org/details/etree', 'Live Music Archive')),
        lmaColl === false ? h('div', {}, h('div', { class: 'muted small' }, 'Taper’s Section: upload to Community Audio with these fields; the subject “taperssection” lets the admins move it in.'), tbl(ts), link('https://ia801607.us.archive.org/29/items/lmaupload/tsupload.pdf', 'Taper’s Section guide')) : h('div', {}, h('div', { class: 'muted small' }, 'The uploader’s fields (description = the setlist; unknowns say “unknown”):'), tbl(f)),
        h('div', { class: 'packsum small' }, h('b', {}, 'The pack: '), `the audio (FLAC/SHN/ALAC, etree names in setlist order), the info file, ffp checksums`,
          packed.length ? `, ${packed.filter(m => m.kind === 'photo').length} photo(s) and ${packed.filter(m => m.kind === 'video').length} video(s) you marked shareable` : ', no photos or video (none marked shareable)',
          `, and bootleg.json with only what is shareable. Location: ${loc ? 'included' : 'left out, and blanked inside the copied photos and video'}. Personal media and story entries stay here.`,
          packed.some(m => m.kind === 'video') ? h('div', { class: 'muted' }, 'Video isn’t for the LMA uploader (audio only): it’s for archive.org Community Video or trading.') : ''),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', type: 'button', disabled: !TAURI || commercial || !recordingShared(fs.side) || files.every(x => !/\.(flac|shn|m4a)$/i.test(x.name)), onclick: () => exportLma(show, fs, abbr, d.source, f, packed) }, 'Make the pack…')),
        h('h4', {}, 'MusicBrainz'),
        h('div', { class: 'muted small' }, 'The setlist in MusicBrainz’s syntax, for the event’s setlist field; link your recordings to the event with “recorded at”.'),
        h('pre', { class: 'mbset' }, toMbSetlist({ performers: side.performers?.length ? side.performers : [{ name: show.artist }], setlist })),
        h('div', { class: 'toolbar' }, copyBtn(toMbSetlist({ performers: side.performers?.length ? side.performers : [{ name: show.artist }], setlist }), 'Copy the setlist'), side.event?.musicbrainz ? link(`https://musicbrainz.org/event/${side.event.musicbrainz}/edit`, 'Edit the event') : link('https://musicbrainz.org/event/create', 'Add the event')),
        h('h4', {}, 'setlist.fm'),
        h('div', { class: 'muted small' }, 'setlist.fm has no way for apps to add setlists: copy it and add it there yourself.'),
        h('div', { class: 'toolbar' }, copyBtn(setlistText(setlist), 'Copy the setlist'), link(`https://www.setlist.fm/search?query=${encodeURIComponent(`${show.artist} ${show.date}`)}`, 'Open setlist.fm')),
        h('h4', {}, 'Trading sites'), h('div', { class: 'muted small' }, 'The upload-ready copy is a standard fileset: it can be shared on etree-style trackers and trading sites as it is.'));
    };
    paintShare(); dialog(`Share: ${show.artist} ${show.date}`, out, () => []);
  }
  async function lmaCollection(artist) {
    try {
      const q = `mediatype:collection AND collection:etree AND title:("${artist.replace(/"/g, '')}")`, r = await netFetch(`https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier&fl[]=title&rows=5&output=json`);
      const docs = (await r.json()).response?.docs || []; return docs.some(x => String(x.title).toLowerCase() === artist.toLowerCase()) || (docs.length ? true : false);
    } catch (e) { toast('archive.org: ' + (e.message || e), true); return null; }
  }
  async function exportLma(show, fs, abbr, tag, f, packed = []) {
    const dest = await TAURI.dialog.open({ directory: true, title: 'Where to put the upload-ready copy' }); if (!dest) return;
    await TAURI.core.invoke('allow_path', { path: dest });
    const byPath = new Map(fs.tracks.map(t => [t.src.path, t])), plan = exportPlan({ abbr, date: show.date, tag, files: fs.tracks.map(t => t.src), setlistFor: src => fs.match.get(src.path) || null });
    const root = `${dest}/${plan.folder}`, loc = !!fs.side?.share?.location, skipped = [];
    try {
      // location inside the files: blanked in the copies unless shared (JPEG GPS, MP4/MOV/M4A location); formats bootleg can't clean are left out
      const blank = async (name, src) => loc ? [] : locationRanges(name, src.reader());
      const items = [];
      for (const x of plan.items) items.push({ from: x.from.path, to: `${root}/${x.to}`, zero: /\.m4a$/i.test(x.to) ? await blank(x.to, x.from) : [] });
      for (const m of packed) {
        if (!loc && /\.(heic|heif|mkv|webm|png|webp)$/i.test(m.file)) { skipped.push(m.file); continue; }
        items.push({ from: m.src.path, to: `${root}/${m.to}`, zero: await blank(m.file, m.src) });
      }
      const ch = new TAURI.core.Channel(); ch.onmessage = p => { if (p.total) toast(`Copying ${p.done} of ${p.total}…`); };
      await TAURI.core.invoke('perf_copy', { items, onProgress: ch });
      const sums = []; for (const x of plan.items) if (/\.flac$/i.test(x.to)) { const m = await flacAudioMd5(x.from.reader()); if (m) sums.push([x.to, m]); }
      const setlist = plan.items.map(x => ({ ...(x.entry || { title: byPath.get(x.from.path)?.title || '?' }), code: `d${x.disc}t${String(x.track).padStart(2, '0')}`, disc: x.disc, track: x.track, time: byPath.get(x.from.path)?.duration || x.entry?.time || 0 }));
      const info = { ...(fs.info || {}), artist: show.artist, date: show.date, venue: show.venue, city: show.city, source: f.source, lineage: [f.lineage === 'unknown' ? '' : f.lineage, `bootleg ${version()} (etree names)`].filter(Boolean).join(' > '), setlist, checksums: { ffp: {}, md5: {} }, extra: [] };
      await write(`${root}/${plan.info}`, writeInfo(info)); if (sums.length) await write(`${root}/${plan.ffp}`, ffpText(sums));
      const side = shareable(fs.side || emptySidecar()), moved = new Map(packed.filter(m => !skipped.includes(m.file)).map(m => [m.file, m.to]));
      side.media = side.media.filter(m => moved.has(m.file)).map(m => ({ ...m, file: moved.get(m.file) })); await write(`${root}/${SIDECAR}`, sidecarText(side));
      toast(`Ready: ${plan.folder} (${items.length} files${sums.length ? ', ffp' : ''})${skipped.length ? ` · left out (location can't be removed from ${skipped.length} HEIC/PNG/WebP/MKV/WebM file(s): share the location or convert them)` : ''}`, !!skipped.length);
    } catch (e) { toast(String(e.message || e), true); }
  }

  // ---- Import: a recorder's card or a phone's files → new show folders (one per source), photos and video beside them
  async function importDialog() {
    if (!TAURI) { toast('Importing into folders needs the desktop app', true); return; }
    const picked = await TAURI.dialog.open({ multiple: true, title: 'Recordings, video and photos from the show (or cancel to pick a folder)', filters: [{ name: 'Recordings, video, photos', extensions: ['wav', 'bwf', 'flac', 'mp3', 'm4a', 'aac', 'ogg', 'mp4', 'm4v', 'mov', 'jpg', 'jpeg', 'png', 'heic'] }] });
    let srcs;
    if (picked?.length) { srcs = []; for (const p of picked) { await TAURI.core.invoke('allow_path', { path: p }); const st = await TAURI.fs.stat(p); srcs.push({ path: p.replace(/\\/g, '/'), name: p.split(/[\\/]/).pop(), size: st.size, mtime: st.mtime ? +new Date(st.mtime) : 0, reader: () => readerFor(p, st.size), url: () => TAURI.core.convertFileSrc(p) }); } }
    else { const dir = await TAURI.dialog.open({ directory: true, title: 'A folder of recordings, video and photos (a recorder’s card, a phone export)' }); if (!dir) return; await TAURI.core.invoke('allow_path', { path: dir }); const ents = await TAURI.core.invoke('scan_dir', { path: dir, onProgress: new TAURI.core.Channel() }); srcs = ents.map(e => ({ path: e.path.replace(/\\/g, '/'), name: e.path.split(/[\\/]/).pop(), size: e.size, mtime: e.mtime, reader: () => readerFor(e.path, e.size) })).filter(s => kindOf(s.name)); }
    if (!srcs.length) return;
    const status = h('div', { class: 'muted small', role: 'status' }), out = h('div', {});
    const { close } = dialog('Import a show', h('div', {}, status, out), () => []);
    const items = [];
    for (const [n, s] of srcs.entries()) { status.textContent = `Reading ${n + 1} of ${srcs.length}: ${s.name}`; const m = await readMedia(s.name, s.reader()); items.push({ ...s, kind: m?.kind === 'video' || kindOf(s.name) === 'video' ? 'video' : kindOf(s.name), start: m?.start ?? (s.mtime || null), end: m?.end ?? null, geo: m?.geo || null, device: m?.device || '', meta: m, timeFrom: m?.start != null ? 'file' : s.mtime ? 'modified time' : '' }); }
    const groups = groupCaptures(items);
    status.textContent = `${items.length} files → ${groups.length} show${groups.length === 1 ? '' : 's'} by time and place. Check each, then create its folders.`;
    out.replaceChildren(...groups.map(g => importGroup(g, close)));
  }
  const readerFor = (path, size) => rangeReader(TAURI.core.convertFileSrc(path), size);
  function importGroup(g, close) {
    const geo = g.geo, when = g.start != null ? new Date(g.start).toLocaleString() : 'no time found';
    const F = { artist: inp(''), date: inp(g.date, { placeholder: 'YYYY-MM-DD' }), venue: inp(''), city: inp(''), kind: sel(KINDS.map(k => [k, k]), 'live'), abbr: inp('', { placeholder: 'from the artist' }), story: area('', 2), shareMedia: h('input', { type: 'checkbox' }) };
    const tags = g.sources.map(s => sel(SOURCE_TAGS.map(k => [k, k]), s.kind === 'video' ? 'video' : 'aud'));
    const dest = { dir: '' }, destLbl = h('span', { class: 'muted small' }, 'not chosen');
    const box = h('div', { class: 'showsec' },
      h('h4', {}, `${when}${g.untimed ? '' : ` · ${g.items.length} files`}`),
      h('div', { class: 'muted small' }, g.sources.map(s => `${s.device || 'unknown device'}: ${s.files.length} ${s.kind}`).join(' · '), g.items.some(x => x.kind === 'photo') ? ` · ${g.items.filter(x => x.kind === 'photo').length} photos` : '', geo ? ` · located (${geo.lat.toFixed(4)}, ${geo.lon.toFixed(4)}; private)` : ''),
      h('div', { class: 'grid2' }, field('Artist', F.artist), field('Date', F.date), field('Venue', F.venue), field('City', F.city), field('Kind', F.kind), field('Band abbreviation', F.abbr, 'etree’s, if the artist has one')),
      ...g.sources.map((s, i) => field(`Source ${i + 1}: ${s.device || s.kind}`, tags[i], s.files.map(f => f.name).join(', '))),
      field('The story', F.story, 'Optional: goes into bootleg.json'),
      g.items.some(x => x.kind !== 'audio') ? h('label', { class: 'small' }, F.shareMedia, ' Mark these photos and video shareable (otherwise they start personal; you can switch each one later)') : '',
      h('div', { class: 'toolbar' }, h('button', { class: 'btn', type: 'button', onclick: async () => { const d = await TAURI.dialog.open({ directory: true, title: 'Where the show’s folders go (your live recordings folder)' }); if (!d) return; await TAURI.core.invoke('allow_path', { path: d }); dest.dir = d.replace(/\\/g, '/'); destLbl.textContent = dest.dir; } }, 'Choose where…'), destLbl,
        h('button', { class: 'btn primary', type: 'button', onclick: async e => { e.target.disabled = true; try { await createShow(g, F, tags, dest.dir); box.replaceChildren(h('div', {}, 'Created. It shows up here once the library has scanned it.')); } catch (err) { toast(String(err.message || err), true); e.target.disabled = false; } } }, 'Create the folders')));
    return box;
  }
  async function createShow(g, F, tags, destDir) {
    const v = k => F[k].value.trim(), artist = v('artist'), date = v('date'); if (!artist || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Artist and date (YYYY-MM-DD) first'); if (!destDir) throw new Error('Choose where the folders go');
    const abbr = (v('abbr') || abbrFor(artist)).toLowerCase().replace(/[^a-z0-9]/g, ''), photos = g.items.filter(x => x.kind === 'photo'), audio = g.sources.filter(s => s.kind === 'audio'), video = g.sources.filter(s => s.kind === 'video');
    const id = emptySidecar().id, made = [], folderName = uniqueNames();
    for (const [si, s] of g.sources.entries()) {
      if (s.kind === 'video' && audio.length) continue;      // video goes beside the first audio source
      const extOf = n => (n.split('.').pop() || 'wav').toLowerCase(), ext = extOf(s.files[0].name), fmt = { wav: 'wav', bwf: 'wav', flac: 'flac', mp3: 'mp3', m4a: 'm4a' }[ext] || ext, tag = tags[si].value;
      // two recorders of the same type (or two phones' IMG_0001) must not land on one name: the copy would stop half way
      const folder = `${destDir}/${folderName(etreeSetName(abbr, date, [tag, fmt]))}`, within = uniqueNames();
      const items = s.files.map((f, i) => ({ from: f.path, to: `${folder}/${s.kind === 'video' ? within(f.name, true) : etreeTrackName(abbr, date, 1, i + 1, '.' + extOf(f.name))}` }));
      const beside = made.length ? [] : [...photos.map(f => ({ f, file: `photos/${within('photos/' + f.name, true).slice(7)}`, kind: 'photo' })), ...video.flatMap(vs => vs.files.map(f => ({ f, file: `video/${within('video/' + f.name, true).slice(6)}`, kind: 'video' })))];
      const extras = beside.map(x => ({ from: x.f.path, to: `${folder}/${x.file}` }));
      await TAURI.core.invoke('perf_copy', { items: [...items, ...extras], onProgress: new TAURI.core.Channel() });
      const m0 = s.files[0].meta || {}, src = sourceLine({ device: s.device, rate: m0.rate, bits: m0.bits, format: m0.format });
      const setlist = s.kind === 'audio' ? s.files.map((f, i) => ({ code: `d1t${String(i + 1).padStart(2, '0')}`, disc: 1, track: i + 1, title: f.meta?.ixml?.take ? `Take ${f.meta.ixml.take}` : '?', time: f.meta?.duration || 0, segue: false, note: '' })) : [];
      await write(`${folder}/${etreeBase(abbr, date)}.txt`, writeInfo({ artist, date, venue: v('venue'), city: v('city'), source: src, lineage: lineageLine([{ tool: `bootleg ${version()}`, detail: 'import (copy, etree names)' }], s.kind === 'audio' ? `${fmt.toUpperCase()} from the recorder` : ''), setlist, notes: s.files.map(f => f.meta?.ixml?.note).filter(Boolean).join('\n') }));
      const side = emptySidecar({ id: made.length ? `${id}-${si}` : id, kind: F.kind.value, start: localStamp(s.files[0].start, date), end: g.end ? new Date(g.end).toISOString() : '',
        performers: [{ name: artist }], place: { name: v('venue'), city: v('city'), ...(g.geo ? { geo: g.geo } : {}) }, source: { tag, devices: [s.device].filter(Boolean) }, lineage: [{ step: 'import', tool: `bootleg ${version()}`, detail: 'copied, etree names' }],
        narrative: v('story') ? [{ at: new Date().toISOString(), text: v('story') }] : [], media: beside.map(({ f, file, kind }) => ({ file, kind, share: F.shareMedia.checked, taken: f.start ? new Date(f.start).toISOString() : '', ...(kind === 'photo' && f.geo ? { geo: f.geo } : {}), device: f.device })),
        recordings: s.files.map((f, i) => ({ file: items[i].to.split('/').pop(), start: f.start ? new Date(f.start).toISOString() : '', duration: f.meta?.duration || 0, device: f.device })) });
      await write(`${folder}/${SIDECAR}`, sidecarText(side)); made.push(folder);
    }
    toast(`Created ${made.length} folder${made.length === 1 ? '' : 's'}`); await addFolder(destDir);
  }

  return { render, count, paint: () => render($('#search')?.value || '') };
}
