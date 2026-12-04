// The plugin library API (src/lib/plugin-library.js): import and annotate, including ratings and play counts.
import { pluginLibrary, annotate } from '../src/lib/plugin-library.js';
import { NotesStore } from '../src/lib/notes.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const track = (path, size = 100) => ({ kind: 'track', tagged: true, src: { path, size } });
const lib = { _byPath: new Map() };
const store = new NotesStore();
const notes = { store };
const keyOf = path => `file:${path}#100`;

{ // annotate: what a plugin may set, and what it may not take from the user
  const path = '/music/Band/Record/01 Song.mp3';
  lib._byPath.set(path, track(path));
  await annotate({ lib, store }, 'ipod', path, { tags: ['ipod'], notes: ['Imported from an iPod'], rating: 4, plays: { source: 'ipod:1', count: 16 } });
  let record = await store.get(keyOf(path));
  t('tags, a note, a rating and play counts arrive', record.tags.includes('ipod') && record.notes.length === 1 && record.rating === 4 && record.plays[0].count === 16, JSON.stringify(record));
  await store.setRating(keyOf(path), 2);
  await annotate({ lib, store }, 'ipod', path, { notes: ['Imported again'], rating: 5, plays: [{ source: 'ipod:1', count: 17 }] });
  record = await store.get(keyOf(path));
  t('a rating never replaces the one the user set', record.rating === 2);
  t("a plugin's note is replaced, not added again", record.notes.length === 1 && record.notes[0].text === 'Imported again');
  t('play counts from the same source are replaced, not added', record.plays.length === 1 && record.plays[0].count === 17);
  await annotate({ lib, store }, 'ipod', path, { rating: 0 });
  t('a zero rating is no rating', (await store.get(keyOf(path))).rating === 2);
  let threw = false; try { await annotate({ lib, store }, 'ipod', '/not/in/library.mp3', {}); } catch { threw = true; }
  t('annotating a file the library does not know is an error', threw);
}

{ // import: files outside every library folder make their folder a library folder; each path gets its annotations
  const roots = [{ root: '/music' }], added = [], allowed = [];
  const libs = { allRoots: () => roots, target: () => ({ id: 'main' }), addRoot: (_, dir) => { roots.push({ root: dir }); added.push(dir); } };
  const paths = ['/music/A/a.mp3', '/elsewhere/B/b.mp3'];
  for (const p of paths) lib._byPath.set(p, track(p));
  const api = pluginLibrary({
    id: 'ipod', lib, libs, notes,
    addSources: async () => {}, sourcesFromPaths: async p => p, allowPath: async dir => allowed.push(dir),
  });
  const keys = await api.import(paths, path => ({ tags: [path.includes('/A/') ? 'a' : 'b'] }));
  t('import annotates each path with its own annotations', keys.length === 2 && (await store.get(keyOf(paths[1]))).tags.includes('b'));
  t('a file outside the library folders brings its folder in', added.join() === '/elsewhere/B' && allowed.join() === '/elsewhere/B', added.join());
  t('roots lists the library folders', api.roots().includes('/music'));
  const web = pluginLibrary({ id: 'x', lib, libs, notes, addSources: async () => {}, sourcesFromPaths: async p => p, allowPath: null });
  let threw = false; try { await web.import(['/music/A/a.mp3']); } catch { threw = true; }
  t('without the desktop app, import refuses', threw);
}

console.log(bad ? `\n${bad} FAILED` : '\nall plugin library tests pass'); process.exit(bad ? 1 : 0);
