// The tag vocabulary and the tags a source keeps. Both come from source plugins that offer them (the stem server does):
//   * `plugin.vocabulary(session)` → the source's tag dictionary (`{ tags: { … } }`), fetched when a server connects and every
//     few minutes after, merged across servers and kept in the settings so the page works offline and before a first fetch;
//   * `plugin.setTags(session, { id, href }, tags)` → set a song's tags on its server; it answers with the tags the server now has.
// A song a server owns takes its tags from the server: a tag added in bootleg's notes goes to the server too, so Composer and
// the audition page see it. What the source says stays the source's, shown as such (taxonomy.js).
import { Vocabulary } from './taxonomy.js';
import { shownTags } from './love-merge.js';

const KEY = 'tags.vocabulary', EVERY = 10 * 60 * 1000;

/** The vocabulary in use. `connections()`: [{ plugin: id, conn: id }] of the connected sources; `kv`: { get(k, d), set(k, v) }. */
export class Vocab extends EventTarget {
  constructor({ kv, connections, getPlugin, sessionOf }) {
    super(); Object.assign(this, { kv, connections, getPlugin, sessionOf, at: 0, busy: null });
    this.vocab = new Vocabulary(kv.get(KEY, null));
  }
  /** Fetch every connected source's dictionary (not more often than every ten minutes unless `force`). Never throws. */
  refresh({ force = false } = {}) {
    if (this.busy) return this.busy;
    if (!force && Date.now() - this.at < EVERY) return Promise.resolve(false);
    return (this.busy = (async () => {
      const docs = [];
      for (const c of this.connections()) {
        const p = this.getPlugin(c.plugin); if (!p?.vocabulary) continue;
        try { const ses = this.sessionOf(c), d = ses && await p.vocabulary(ses); if (d?.tags) docs.push(d); } catch { /* a server that is away leaves what we have */ }
      }
      this.at = Date.now();
      if (!docs.length) return false;
      const next = Vocabulary.merged(docs); if (!next.size || JSON.stringify([...next.tags]) === JSON.stringify([...this.vocab.tags])) return false;
      this.vocab = next; this.kv.set(KEY, { tags: Object.fromEntries([...next.tags].map(([n, t]) => [n, { facet: t.facet, about: t.about, aliases: t.aliases, implies: t.implies }])) });
      this.dispatchEvent(new Event('change')); return true;
    })().catch(() => false).finally(() => { this.busy = null; }));
  }
}

/** Where a library item's tags can be set: { plugin, conn, id, href, p } when its source keeps tags, else null. */
export function tagHome(item, getPlugin) {
  const src = item?.kind === 'render' ? (item.mix || item.stems?.[0]?.src) : null, r = src?.remote, p = r && getPlugin(r.plugin);
  if (!p?.setTags) return null;
  return { plugin: r.plugin, conn: r.conn, id: item.dir.split('/').pop(), href: r.item?.href || '', p };
}

/**
 * Set a stem set's tags on its server and show them at once: the item's manifest takes what the server answers.
 * `tags`: the complete list wanted (names or words). Returns the tags the server now has.
 */
export async function writeTags({ item, tags, getPlugin, sessionOf }) {
  const home = tagHome(item, getPlugin); if (!home) throw new Error('This recording’s source does not keep tags');
  const ses = sessionOf({ plugin: home.plugin, conn: home.conn }); if (!ses) throw new Error('The server is not connected');
  const got = await home.p.setTags(ses, { id: home.id, href: home.href }, tags);
  if (Array.isArray(got)) { item.manifest = { ...(item.manifest || {}), tags: got }; }
  return got;
}

/**
 * Keep a server's songs in step with the tags typed in bootleg's notes: when a stem set's notes tags change, those tags are
 * added to the server's. (Taking a tag away from what a server says is done on the Tags page, which sets the whole list.)
 */
export class TagSync {
  // notes: NotesStore · lib: Library · keyOf(item) → notes key · vocab(): the Vocabulary · onError(message) · onChange(item): its tags changed
  constructor({ notes, lib, keyOf, vocab, getPlugin, sessionOf, onError = () => {}, onChange = () => {}, delay = 600 }) {
    Object.assign(this, { notes, lib, keyOf, vocab, getPlugin, sessionOf, onError, onChange, delay }); this._t = new Map(); this._sent = new Map();
    notes.addEventListener('change', e => { if (typeof e.detail === 'string' && e.detail.startsWith('render:')) this._queue(e.detail); });
  }
  _queue(key) { clearTimeout(this._t.get(key)); this._t.set(key, setTimeout(() => { this._t.delete(key); this.push(key).catch(err => this.onError(String(err.message || err))); }, this.delay)); }
  async push(key) {
    const item = this.lib.renders.find(r => this.keyOf(r) === key); if (!item || !tagHome(item, this.getPlugin)) return false;
    // a server keeps only tags its dictionary has: a word it does not know stays in bootleg's notes, where it works as a tag all the same
    const v = this.vocab(), mine = shownTags((await this.notes.get(key)).tags).map(w => v.resolve(w)).filter(Boolean), have = new Set(Array.isArray(item.manifest?.tags) ? item.manifest.tags : []);
    const wanted = [...new Set([...have, ...mine])];
    if (mine.every(n => have.has(n)) || this._sent.get(key) === wanted.join('\n')) return false;
    this._sent.set(key, wanted.join('\n'));
    await writeTags({ item, tags: wanted, getPlugin: this.getPlugin, sessionOf: this.sessionOf }); this.onChange(item); return true;
  }
}
