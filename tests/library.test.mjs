// Stem-set detection on the layouts real music folders use. A set must show up as ONE item, never as its parts.
import { Library } from '../src/lib/library.js';
globalThis.requestAnimationFrame = f => setTimeout(f, 0); globalThis.window = { VisStems: { roleOf: n => ({ kick: 'kick', snare: 'snare', hats: 'hats', bass: 'bass', lead: 'lead', pad: 'pad', arp: 'lead', vox: 'vocals', fx: 'fx', perc: 'perc', sub: 'bass', riser: 'fx', stab: 'other' }[String(n).toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]/g, '')] || 'other') } };
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const src = p => ({ kind: 'tauri', name: p.split('/').pop(), path: p, size: 1000, mtime: 1, url: () => 'x', reader: () => ({ size: 0, read: async () => new Uint8Array(0) }), text: async () => '{"name":"From Manifest","bpm":120,"seconds":30}' });
const mk = paths => { const l = new Library(); l.add(paths.map(src), 'music'); return l; };
const names = l => [...l.tracks.map(x => x.title), ...l.renders.map(x => '[' + x.title + ' ' + x.stems.length + ']')].sort();

// 1. the standard render: mix + manifest + clips + stems/
let l = mk(['/T/out_a/mix.flac', '/T/out_a/manifest.json', '/T/out_a/clips.json', '/T/out_a/provenance.json', ...['kick', 'snare', 'bass'].map(x => `/T/out_a/stems/${x}.flac`)]);
t('standard render (manifest + stems/ + mix): one item, mix and stems hidden', l.tracks.length === 0 && l.renders.length === 1 && l.renders[0].stems.length === 3 && l.renders[0].mix.name === 'mix.flac' && !!l.renders[0].clipsSrc);
// 2. stems/ with NO manifest, nested (the "gm" layout)
l = mk(['/T/out_ghost/ghost/gm/mix.wav', '/T/out_ghost/ghost/gm/stems/kick.wav', '/T/out_ghost/ghost/gm/stems/bass.wav', '/T/out_ghost/ghost/gm/stems/pad.wav', '/T/out_ghost/ghost/ghost.mid', '/T/out_ghost/ghost/midi/kick.mid']);
t('stems/ without a manifest still groups (nested "gm" layout), titled after the meaningful folder', l.tracks.length === 0 && l.renders.length === 1 && l.renders[0].title === 'ghost' && !!l.renders[0].mix, JSON.stringify(names(l)));
// 3. stems only, no mix
l = mk(['/T/genesis/slowmoon/stems/lead.wav', '/T/genesis/slowmoon/stems/kick.wav', '/T/genesis/slowmoon/stems/bass.wav', '/T/genesis/slowmoon/stems/hats.wav']);
t('stems with no mix at all are still one item', l.tracks.length === 0 && l.renders.length === 1 && !l.renders[0].mix);
// 4. loose stem set (a folder of stem-named files + musicset.json)
l = mk(['/T/musicsets/liquid/bed.flac', '/T/musicsets/liquid/pad.flac', '/T/musicsets/liquid/drums.flac', '/T/musicsets/liquid/lead.flac', '/T/musicsets/liquid/bass.flac', '/T/musicsets/liquid/musicset.json']);
t('a loose set of stem-named files is one item', l.tracks.length === 0 && l.renders.length === 1 && l.renders[0].stems.length === 5 && l.renders[0].loose === true, JSON.stringify(names(l)));
// 4b. a stem splitter's output (Demucs: drums / bass / other / vocals, the 6-stem model adds guitar / piano)
l = mk(['/T/separated/htdemucs/My Song/drums.wav', '/T/separated/htdemucs/My Song/bass.wav', '/T/separated/htdemucs/My Song/other.wav', '/T/separated/htdemucs/My Song/vocals.wav']);
t('a Demucs folder is one stem set', l.tracks.length === 0 && l.renders.length === 1 && l.renders[0].stems.length === 4 && l.renders[0].title === 'My Song', JSON.stringify(names(l)));
l = mk(['/T/separated/htdemucs_6s/Other Song/drums.wav', '/T/separated/htdemucs_6s/Other Song/bass.wav', '/T/separated/htdemucs_6s/Other Song/other.wav', '/T/separated/htdemucs_6s/Other Song/vocals.wav', '/T/separated/htdemucs_6s/Other Song/guitar.wav', '/T/separated/htdemucs_6s/Other Song/piano.wav']);
t('…and the 6-stem model too', l.renders.length === 1 && l.renders[0].stems.length === 6);
// 5. an ordinary album must NOT be mistaken for a stem set
l = mk(['/T/Album/01 Intro.flac', '/T/Album/02 Bass Is Back.flac', '/T/Album/03 Lead Me On.flac', '/T/Album/04 Pad Thai.flac', '/T/Album/05 Kick Rocks.flac']);
t('an ordinary album (stem words only inside longer titles) stays as tracks', l.renders.length === 0 && l.tracks.length === 5);
l = mk(['/T/Mixed/kick.flac', '/T/Mixed/bass.flac', '/T/Mixed/Song One.flac', '/T/Mixed/Song Two.flac', '/T/Mixed/Song Three.flac']);
t('…and a few stem-named files among real songs do not turn the folder into a stem set', l.renders.length === 0 && l.tracks.length === 5);
// 6. generic file names take the folder's name
l = mk(['/T/gostraight/gostraight_genesis/mix.wav', '/T/gostraight/gostraight_genesis/midi/kick.mid', '/T/Album/mix.flac']);
t('a lone "mix.wav" is titled after its folder', l.tracks.find(x => x.src.path.includes('gostraight')).title === 'gostraight_genesis' && l.tracks.find(x => x.src.path.includes('/Album/')).title === 'Album');
// 7. many sets, mixed with tracks, added in slices
const many = []; for (let i = 0; i < 40; i++) many.push(`/T/s${String(i).padStart(2, '0')}/mix.flac`, `/T/s${String(i).padStart(2, '0')}/manifest.json`, ...['kick', 'bass', 'pad'].map(x => `/T/s${String(i).padStart(2, '0')}/stems/${x}.flac`)); many.push('/T/zz single.flac');
many.sort(); l = new Library(); await l.addChunked(many.map(src), 'music', { chunk: 7 });
t('loading in small slices never splits a stem set (40 sets + 1 track)', l.renders.length === 40 && l.tracks.length === 1 && l.renders.every(r => r.stems.length === 3 && r.mix));
// 8. lists: sets and tracks are merged, sets can be hidden
l = mk(['/T/a/mix.flac', '/T/a/manifest.json', '/T/a/stems/kick.flac', '/T/a/stems/bass.flac', '/T/solo.flac']); t('the item list contains the set once, plus the track', l.visibleItems.length === 2 && l.sortedTracks().length === 2);
l.includeRenders = false; l._changed(); t('…and sets can be hidden from the list', l.visibleItems.length === 1 && l.sortedTracks().length === 1 && l.renders.length === 1);
// 9. tag edits made in bootleg win over the file's / server's tags (in bootleg only), survive re-tagging and .nfo passes, and revert
l = mk(['/E/a.flac', '/E/b.flac']); l.editKey = x => 'file:' + x.src.path + '#' + x.src.size; const [ea, eb] = l.tracks;
l._applyTags(ea, { tags: { title: 'Teh Song', artist: 'Band', album: 'Albm', year: 2020 } }); l._applyTags(eb, { tags: { title: 'Other', artist: 'Band', album: 'Albm' } });
l.setEdits(new Map([['file:/E/a.flac#1000', { title: 'The Song', album: 'Album' }]]));
t('an edit shows instead of the tag, and the original is kept beside it', ea.title === 'The Song' && ea.album === 'Album' && ea.artist === 'Band' && ea.orig.title === 'Teh Song' && ea.edited.has('title') && !eb.edited);
l._applyTags(ea, { tags: { title: 'Teh Song', artist: 'Band', album: 'Albm' } }); l._nfoSoon(); l.tracks.forEach(x => l._nfoFor(x));
t('re-reading the tags (a rescan) and .nfo passes keep the edit; a field the source dropped is not left behind', ea.title === 'The Song' && ea.album === 'Album' && ea.year === '');
l.setEdit('file:/E/a.flac#1000', { album: 'Album' }); t('dropping one field\'s edit reverts just that field', ea.title === 'Teh Song' && ea.album === 'Album');
l.setEdit('file:/E/a.flac#1000', null); t('removing all edits restores the source tags', ea.title === 'Teh Song' && ea.album === 'Albm' && !ea.orig && !ea.edited);
l.setEdit('file:/E/z.flac#1000', { title: 'x' }); t('an edit for a track that is not in the library is kept for later and harms nothing', l.edits.has('file:/E/z.flac#1000'));
// tags are read in the order the files were found, except for what is asked for first (the rows on screen, the playing track)
{ const order = [], lp = new Library(); lp.concurrency = 1; lp._tagsOf = async src => { order.push(src.name); await new Promise(r => setTimeout(r, 1)); return { title: src.name }; };
  lp.add(Array.from({ length: 30 }, (_, i) => src(`/Q/a/${String(i).padStart(2, '0')}.flac`)), 'music'); const want = [lp.tracks[25], lp.tracks[27]], moved = lp.prioritize([null, ...want, lp.tracks[0]]);
  await new Promise(r => { const w = () => (lp.tracks.every(x => x.tagged) ? r() : setTimeout(w, 5)); w(); });
  t('prioritize(): what is on screen is read before the rest of the queue', moved === 2 && order[0] === '00.flac' && order[1] === '25.flac' && order[2] === '27.flac' && order[3] === '01.flac' && order.length === 30, order.slice(0, 5).join(' ')); }
// a search made earlier does not hide what arrived since: stem sets and videos are lists that grow in place
{ const lg = mk(['/T/one/mix.flac', '/T/one/manifest.json', '/T/one/stems/kick.flac', '/T/one/stems/bass.flac']);
  await new Promise(r => setTimeout(r, 20)); const before = lg.search(lg.visibleRenders, 'manifest').length;
  lg.add(['/T/two/mix.flac', '/T/two/manifest.json', '/T/two/stems/kick.flac', '/T/two/stems/bass.flac'].map(src)); await new Promise(r => setTimeout(r, 20));
  t('a search repeated after more was added finds it', before === 1 && lg.search(lg.visibleRenders, 'manifest').length === 2, `${before} → ${lg.search(lg.visibleRenders, 'manifest').length}`); }
// a stem set searched for while its manifest was still being read is found by its name afterwards
{ const ls = new Library(); let go; const gate = new Promise(r => { go = r; }), paths = ['/T/slow/manifest.json', '/T/slow/stems/kick.flac', '/T/slow/stems/bass.flac'];
  ls.add(paths.map(p => ({ ...src(p), text: async () => { await gate; return '{"name":"Late Name"}'; } }))); const early = ls.search(ls.visibleRenders, 'late name').length; go(); await new Promise(r => setTimeout(r, 20));
  t('a stem set is found by the title its manifest gave it', early === 0 && ls.search(ls.visibleRenders, 'late name').length === 1); }
// the same file twice in one call (a dropped folder and a file inside it) is one track
{ const ld = new Library(); ld.add([src('/D/a.flac'), src('/D/a.flac')]); t('the same file given twice is one track', ld.tracks.length === 1, String(ld.tracks.length)); }
// forgetting a library takes its shows with it
{ const lf = new Library(); lf.add([src('/L/ph2000-04-20.aud.flac16/ph2000-04-20d1t01.flac')], 'tapes'); await new Promise(r => setTimeout(r, 150)); const had = lf.shows.length; lf.dropLibrary('tapes'); await new Promise(r => setTimeout(r, 150));
  t('a forgotten library leaves no show behind', had === 1 && lf.shows.length === 0, `${had} → ${lf.shows.length}`); }
// a package rewritten on disk (a song saved again) is opened again: its parts have moved inside the file
{ const { bstemFrom } = await import('./zipw.mjs'); const lp2 = new Library();
  const pack = (title, n) => { const buf = bstemFrom({ 'mix.flac': Buffer.alloc(n, n % 251), 'stems/kick.flac': Buffer.alloc(100, 1), 'stems/bass.flac': Buffer.alloc(100, 2) }, { format: 'bootleg-stem', version: 2, id: 'x', title }); return { kind: 'tauri', name: 'Song.bstem', path: '/m/Song.bstem', size: buf.length, mtime: n, reader: () => ({ size: buf.length, read: async (o, l) => new Uint8Array(buf.subarray(o, o + l)) }) }; };
  const until = async f => { for (let i = 0; i < 400 && !f(); i++) await new Promise(r => setTimeout(r, 10)); };      // a slow machine takes longer than a fixed wait
  lp2.add([pack('First Take', 400)]); await until(() => lp2.renders[0]?.title === 'First Take'); const r = lp2.renders[0], first = r.title;
  lp2.add([pack('Second Take', 900)]); await until(() => r.title === 'Second Take');
  const mix = r.mix ? new Uint8Array(await (await r.mix.fetch()).arrayBuffer()) : [];
  t('a changed package is read again, not through its old directory', lp2.renders.length === 1 && first === 'First Take' && r.title === 'Second Take' && mix.length === 900 && mix[0] === 900 % 251, `${first} → ${r.title}, mix ${mix.length}`); }
// stem sets under a stems/ folder claim their own files however deep, and nothing beside them
{ const ln = mk(['/N/set/manifest.json', '/N/set/stems/kick.flac', '/N/set/stems/bass.flac', '/N/set/stems/alt/take2.flac', '/N/set extra.flac', '/N/settings/a.flac']);
  t('only files below a stem set are its parts', ln.renders.length === 1 && ln.tracks.map(x => x.src.path).sort().join() === '/N/set extra.flac,/N/settings/a.flac', ln.tracks.map(x => x.src.path).join()); }
setTimeout(() => { console.log(bad ? `\n${bad} FAILED` : '\nall library tests pass'); process.exit(bad ? 1 : 0); }, 50);
