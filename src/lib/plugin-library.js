// The library part of the plugin API (docs/PLUGIN-SPEC.md §6): add files to the library and annotate recordings with
// tags, notes, provenance, defects, a rating and play counts, keyed like everything else the user writes.
// Moved out of src/app.js on 2026-12-03 so that file stops growing (contract gap 12); `import` and `annotate` behave as
// before, with `rating` and `plays` added.
import { trackKey } from './notes-ui.js';

const POLL_MS = 150;
const DEFAULT_WAIT_MS = 15000;

/** The library's track for `path`, once its tags are read (or after `ms`, whatever there is by then). */
export async function trackByPath(lib, path, ms = DEFAULT_WAIT_MS) {
  const started = Date.now();
  for (;;) {
    const track = lib._byPath.get(path);
    if (track && (track.tagged || track.kind !== 'track')) return track;
    if (Date.now() - started > ms) return track || null;
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

/**
 * Annotates the recording at `path` on behalf of plugin `by`. Notes the plugin wrote before are replaced, the user's
 * stay; defects replace the plugin's own. A `rating` (0 to 5 stars) only fills a recording that has none, so it never
 * overrides the user. `plays` (one entry or a list, { source, count, … }) replaces that source's play counts.
 */
export async function annotate({ lib, store }, by, path, { tags, removeTags, notes, provenance, defects, rating, plays } = {}) {
  const track = await trackByPath(lib, path);
  if (!track) throw new Error(`not in the library: ${path}`);
  const key = trackKey(track);
  if (tags?.length || removeTags?.length) {
    const record = await store.get(key), drop = new Set(removeTags || []);
    const next = [...new Set([...record.tags.filter(tag => !drop.has(tag)), ...(tags || [])])];
    if (next.join('\n') !== record.tags.join('\n')) await store.setTags(key, next);
  }
  if (provenance) await store.patchProvenance(key, provenance);
  if (notes) {
    const record = await store.get(key), mine = record.notes.filter(note => note.by === by);
    const wanted = notes.map(note => (typeof note === 'string' ? note : note.text));
    if (mine.map(note => note.text).join('\n') !== wanted.join('\n')) {
      for (const note of mine) await store.removeNote(key, note.id);
      for (const note of notes) {
        const added = await store.addNote(key, typeof note === 'string' ? { text: note } : note);
        await store.editNote(key, added.id, { by });
      }
    }
  }
  if (defects) await store.setDefects(key, by, defects);
  if (Number.isFinite(rating) && rating > 0 && !(await store.get(key)).rating) await store.setRating(key, rating);
  for (const entry of plays ? [plays].flat() : []) await store.setPlays(key, entry);
  return key;
}

/**
 * The `library` a plugin gets: the app's library plus `roots`, `import`, `annotate` and `defects.clear`.
 * `notes` is read when called (its store is set up after the plugins are), `allowPath` lets the app read a folder.
 */
export function pluginLibrary({ id, lib, libs, notes, addSources, sourcesFromPaths, allowPath }) {
  const context = () => ({ lib, store: notes.store });
  return Object.assign(Object.create(lib), {
    roots: () => libs.allRoots().map(root => root.root),
    /** Adds files the plugin wrote to the library now (their folder becomes a library folder if it isn't inside one), then annotates them. */
    async import(paths, annotations = {}) {
      if (!allowPath) throw new Error('importing files needs the desktop app');
      for (const path of paths) {
        const inside = libs.allRoots().some(root => path.startsWith(root.root.replace(/\/?$/, '/')));
        if (!inside) {
          const dir = path.replace(/[\\/][^\\/]+$/, '');
          libs.addRoot(libs.target().id, dir);
          await allowPath(dir);
        }
      }
      await addSources(await sourcesFromPaths(paths), 'Imported');
      const per = typeof annotations === 'function' ? annotations : () => annotations;
      const keys = [];
      for (const path of paths) keys.push(await annotate(context(), id, path, per(path)));
      return keys;
    },
    annotate: (path, annotations) => annotate(context(), id, path, annotations),
    defects: {
      clear: async path => {
        const track = await trackByPath(lib, path, 0);
        if (track) await notes.store.setDefects(trackKey(track), id, []);
      },
    },
  });
}
