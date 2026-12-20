// The tag index of the library, built once and shared: the Tags page, tag words in the search box, the tags on Now playing and
// the tag summaries on albums and playlists all ask this for their answers. It is rebuilt (in the background) when the library,
// the notes or the vocabulary change, and says so with a `change` event, so a view that drew from an older index can draw again.
import { TagIndex } from './taxonomy.js';
import { shownTags } from './love-merge.js';

export class TagCatalog extends EventTarget {
  // lib: Library · notes: NotesStore · vocab: Vocab (tags-sync.js) · keyOf(item) → notes key
  constructor({ lib, notes, vocab, keyOf }) {
    super(); Object.assign(this, { lib, notes, vocab, keyOf }); this.index = null; this.built = ''; this.notesVer = 0; this._busy = null; this._t = 0;
    notes.addEventListener('change', e => { if (e.detail !== 'playlist') { this.notesVer++; this._soon(); } });
    lib.addEventListener('change', () => this._soon()); vocab.addEventListener('change', () => { this.notesVer++; this._soon(); });
  }
  items() { return [...this.lib.visibleTracks, ...this.lib.visibleRenders]; }
  _sig() { return `${this.lib.ver}|${this.lib.scope}|${this.notesVer}|${this.vocab.vocab.size}`; }
  _soon() { clearTimeout(this._t); this._t = setTimeout(() => this.ready().then(() => this.dispatchEvent(new Event('change'))).catch(() => {}), 300); }
  /** The index as it is now, rebuilt first when it is out of date. */
  async ready() {
    const sig = this._sig(); if (this.index && sig === this.built) return this.index;
    if (this._busy) { await this._busy; return this.ready(); }
    this._busy = (async () => {
      const at = this._sig(), mine = new Map((await this.notes.b.all()).filter(x => x.key.startsWith('t:')).map(x => [x.value.key, shownTags(x.value.tags)]));
      this.index = new TagIndex({ items: this.items(), keyOf: this.keyOf, mine, vocab: this.vocab.vocab }); this.built = at;
    })().finally(() => { this._busy = null; });
    await this._busy; return this.index;
  }
  /** The index right now, without waiting (null before the first build); a rebuild starts when it is stale. */
  now() { if (!this.index || this.built !== this._sig()) this._soon(); return this.index; }
}
