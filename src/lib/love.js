// Love: a heart on a track, stem set, album, artist or playlist. Star ratings are something else (notes.js).
import { LOVED_TAG } from './love-merge.js';
import { announceLove } from './listening.js';

const HEART = '♥︎', OUTLINE = '♡︎';      // the text forms, so no system draws them as emoji

/** Which recordings are loved, ready to ask while a list is drawn. `version` goes up with every change. */
export class Loves extends EventTarget {
  constructor(store) {
    super(); Object.assign(this, { store, keys: new Set(), version: 0 });
    store.addEventListener('change', event => { if (event.detail === 'playlist') return; (event.detail === '*' ? this.load() : this._one(event.detail)).catch(e => console.warn('loves', e)); });
    this.ready = this.load().catch(e => console.warn('loves', e));
  }
  async load() {
    const rows = await this.store.b.all();
    this.keys = new Set(rows.filter(row => row.key.startsWith('t:') && row.value.tags?.includes(LOVED_TAG)).map(row => row.value.key));
    this._changed();
  }
  async _one(key) {
    const loved = (await this.store.get(key)).loved;
    if (loved === this.keys.has(key)) return;
    if (loved) this.keys.add(key); else this.keys.delete(key);
    this._changed();
  }
  _changed() { this.version++; this.dispatchEvent(new Event('change')); }
  has(key) { return this.keys.has(key); }
  /** The user's own choice. `item` (a track or stem set) lets plugins hear of it. */
  async set(key, loved, item = null) {
    await this.store.setLoved(key, loved);
    if (item) announceLove(item, loved);
  }
}

/** A heart button: filled when loved. `change(loved)` stores the choice. */
export function heartButton(h, loved, change, extra = '') {
  let on = loved;
  const button = h('button', { class: 'love', type: 'button', 'aria-label': 'Love' });
  const paint = () => {
    button.textContent = on ? HEART : OUTLINE; button.className = ['love', extra, on && 'on'].filter(Boolean).join(' ');
    button.title = on ? 'Loved (click to take it back)' : 'Love'; button.ariaPressed = String(on);
  };
  button.onclick = event => { event.stopPropagation(); on = !on; paint(); Promise.resolve(change(on)).catch(e => console.warn('love', e)); };
  button.ondblclick = event => event.stopPropagation();
  paint();
  return button;
}
export const heart = (h, loves, key, item = null, extra = '') => heartButton(h, loves.has(key), loved => loves.set(key, loved, item), extra);
