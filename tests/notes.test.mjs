import { NotesStore, MemoryBackend, toM3U, parseM3U, matchEntries } from '../src/lib/notes.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const a = new NotesStore(), k = 'local:vinyl-side-a';
await a.setRating(k, 4.3); t('rating clamps to half stars', (await a.get(k)).rating === 4.5);
await a.setProvenance(k, { kind: 'vinyl-rip', date: '2026-03-02', device: 'Technics SL-1200 → Audient iD14', note: 'cleaned stylus first' }); await a.setTags(k, ['rip', ' rip', 'favorites']);
await a.addNote(k, { text: 'crackle here', at: 61.5 }); const n2 = await a.addNote(k, { text: 'whole album story', }); await a.addNote(k, { text: 'solo', at: 10, to: 40 });
t('timeline is ordered and excludes whole-recording notes', (await a.timeline(k)).map(n => n.at).join() === '10,61.5');
t('find by text across notes and provenance', (await a.find({ text: 'technics' })).length === 1 && (await a.find({ minRating: 5 })).length === 0 && (await a.find({ tag: 'rip' })).length === 1);
await a.patchProvenance(k, { venue: 'Basement' }); t('patching provenance keeps the other fields', (await a.get(k)).provenance.device.startsWith('Technics') && (await a.get(k)).provenance.venue === 'Basement');
const doc = JSON.parse(JSON.stringify(await a.export())), b = new NotesStore(); const r1 = await b.import(doc); t('export → import into an empty store', r1.added === 1 && (await b.get(k)).notes.length === 3);
await b.addNote(k, { text: 'from the other device', at: 99 }); await a.import(await b.export()); t('merge unions notes from both sides without duplicates', (await a.get(k)).notes.length === 4 && (await a.import(await b.export()), (await a.get(k)).notes.length === 4));
let threw = false; try { await a.import({ format: 'x' }); } catch { threw = true; } t('rejects foreign files', threw);
const tracks = [{ title: 'Café', artist: 'The Quarterlies', album: 'Funk', duration: 4, src: { name: '01 Café.flac' } }, { title: 'Low Pressure', artist: 'The Isobars', src: { name: 'x.m4a' } }];
const m3u = toM3U('Mix', tracks.map(x => ({ ...x, path: '/music/' + x.src.name })), { relativeTo: '/music' }), p = parseM3U(m3u);
t('M3U round trip keeps name, artist/title, order', p.name === 'Mix' && p.items.length === 2 && p.items[0].artist === 'The Quarterlies' && p.items[0].title === 'Café' && p.items[0].path === '01 Café.flac');
t('entries resolve by file name, then artist+title, then title', matchEntries(parseM3U('#EXTINF:1,The Isobars - Low Pressure\nelsewhere/zzz.mp3\n01 Café.flac\n').items, tracks).map(m => m.track?.title).join() === 'Low Pressure,Café');
const pl = await a.savePlaylist({ name: 'Road', items: ['local:1', 'local:2'] }); t('playlists persist and export with the notes file', (await a.playlists()).length === 1 && (await a.export()).playlists[0].id === pl.id);
{ // rekey: a file whose tags bootleg wrote (new size) keeps its notes, ratings and playlist places; two records merge
  const r = new NotesStore(new MemoryBackend()); await r.setRating('file:/m/a.flac#100', 4); await r.addNote('file:/m/a.flac#100', { text: 'old note' });
  await r.addNote('file:/m/a.flac#120', { text: 'new note' }); await r.savePlaylist({ name: 'P', items: ['file:/m/a.flac#100', 'x'] });
  const n = await r.rekey({ 'file:/m/a.flac#100': 'file:/m/a.flac#120' }), got = await r.get('file:/m/a.flac#120');
  t('rekey moves a record, merging with one already at the new key (notes from both kept)', n === 1 && got.rating === 4 && got.notes.length === 2 && got.key === 'file:/m/a.flac#120' && (await r.get('file:/m/a.flac#100')).notes.length === 0);
  t('rekey moves playlist entries too', (await r.playlists())[0].items.join() === 'file:/m/a.flac#120,x');
  await r.setEdits('file:/m/a.flac#120', { title: 'T', year: 1999 }); await r.setEdits('file:/m/a.flac#120', { year: null });
  t('tag edits: set, drop one field', JSON.stringify((await r.get('file:/m/a.flac#120')).edits) === '{"title":"T"}' && (await r.allEdits()).size === 1);
}

// a store that hands out copies (as IndexedDB does): two writers must not undo each other
{ const copy = v => (v === undefined ? v : structuredClone(v)); class Copies extends MemoryBackend { async get(k) { const v = copy(await super.get(k)); await new Promise(r => setTimeout(r, 2)); return v; } async put(k, v) { return super.put(k, copy(v)); } }
  const s = new NotesStore(new Copies());
  await Promise.all([s.setRating('k', 4), s.setDefects('k', 'cd', [{ start: 1, end: 2 }])]);
  const r = await s.get('k'); t('a defect import and a rating at the same moment both stay', r.rating === 4 && r.defects.length === 1, JSON.stringify([r.rating, r.defects.length]));
  const doc = { format: 'bootleg-notes', version: 1, tracks: [{ key: 'k', updated: 0 }, { rating: 5 }, { key: 'n', notes: [{ id: '1' }, { id: '2', text: 'kept' }], tags: 'oops' }], playlists: [{ id: 'p', items: [] }, { name: 'no id', items: [] }, { id: 'q', name: 'Good', items: ['k'] }] };
  let res = null, err = ''; try { res = await s.import(doc); } catch (e) { err = e.message; }
  const n = await s.get('n'); t('a damaged notes file imports what is sound and nothing that would break a page', res?.merged === 1 && res.added === 1 && res.playlists === 1 && n.notes.length === 1 && Array.isArray(n.tags) && (await s.playlists()).map(p => p.name).join() === 'Good' && (await s.find({ text: 'kept' })).length === 1, err || JSON.stringify(res)); }
{ // plays: play counts collected per source (2026-12-03), ahead of play counts becoming a feature
  const s = new NotesStore(), k = 'file:/m/song.mp3#100';
  await s.setPlays(k, { source: 'ipod:1', label: 'iPod', count: 16, skips: 3, lastPlayed: 1251996121000, collected: 1000 });
  await s.setPlays(k, { source: 'rockbox:2', count: 2, collected: 1000 });
  await s.setPlays(k, { source: 'ipod:1', label: 'iPod', count: 17, collected: 2000 });
  const r = await s.get(k), ipod = r.plays.find(p => p.source === 'ipod:1');
  t('collecting from a source again replaces its entry and leaves the others', r.plays.length === 2 && ipod.count === 17 && ipod.skips === 0, JSON.stringify(r.plays));
  let threw = false; try { await s.setPlays(k, { count: 1 }); } catch { threw = true; } t('a play count without its source is refused', threw);
  const doc = JSON.parse(JSON.stringify(await s.export()));
  t('a record holding only play counts is exported', doc.tracks.length === 1 && doc.tracks[0].plays.length === 2);
  const other = new NotesStore();
  await other.setPlays(k, { source: 'ipod:1', count: 99, collected: 500 });
  await other.setPlays(k, { source: 'pod:3', count: 4, collected: 3000 });
  await other.import(doc);
  const merged = (await other.get(k)).plays, bySource = Object.fromEntries(merged.map(p => [p.source, p.count]));
  t('an import keeps every source, the newer collection of each winning', merged.length === 3 && bySource['ipod:1'] === 17 && bySource['pod:3'] === 4 && bySource['rockbox:2'] === 2, JSON.stringify(bySource));
  const damaged = { format: 'bootleg-notes', version: 1, tracks: [{ key: 'x', plays: [{ count: 5 }, { source: 'ipod:9', count: -3, lastPlayed: 'soon' }] }] };
  await other.import(damaged);
  const x = (await other.get('x')).plays;
  t('play counts from a file are cleaned: no source means dropped, bad numbers become 0 or null', x.length === 1 && x[0].count === 0 && x[0].lastPlayed === null, JSON.stringify(x));
}
console.log(bad ? `\n${bad} FAILED` : '\nall notes tests pass'); process.exit(bad ? 1 : 0);
