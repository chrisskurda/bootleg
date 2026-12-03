// The notes panel and its repaints, with a page small enough to fake: what is typed belongs to the song it was typed about,
// even when the player has moved on meanwhile, and a burst of changes does not read the whole store once per change.
import { initNotes, trackKey } from '../src/lib/notes-ui.js';
import { MemoryBackend } from '../src/lib/notes.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const tick = () => new Promise(r => setTimeout(r, 5));

class El {
  constructor(tag = 'div', attrs = {}) { this.tagName = tag.toUpperCase(); this.attrs = attrs; this.kids = []; this.hidden = false; this.value = attrs.value ?? ''; this.style = {}; this.dataset = {}; this.options = []; }
  append(...k) { this.kids.push(...k.flat()); }
  replaceChildren(...k) { this.kids = k.flat(); }
  addEventListener() {}
  contains(e) { return e === this || this.kids.some(k => k instanceof El && k.contains(e)); }
  find(f) { if (f(this)) return this; for (const k of this.kids) if (k instanceof El) { const x = k.find(f); if (x) return x; } return null; }
  get childElementCount() { return this.kids.length; }
  focus() {}
}
const h = (tag, attrs = {}, ...kids) => { const e = new El(tag, attrs); e.append(...kids.flat().filter(k => k != null)); return e; };
const page = new Map(), $ = s => { if (!page.has(s)) { const e = new El(); if (s === '#view-notes' || s === '#view-playlists') e.hidden = true; page.set(s, e); } return page.get(s); };
globalThis.document = { activeElement: null }; globalThis.requestAnimationFrame = () => 0;

const song = n => ({ kind: 'track', id: 't' + n, title: 'Song ' + n, src: { path: `/m/${n}.flac`, size: n, kind: 'tauri' } }), one = song(1), two = song(2);
const player = new EventTarget(); Object.assign(player, { item: one, queue: [], dur: () => 100, pos: () => 42, seek: () => {} });
const backend = new MemoryBackend(); let reads = 0, slow = 0; const all = backend.all.bind(backend); backend.all = async () => { reads++; await new Promise(r => setTimeout(r, slow)); return all(); };      // a real store takes a while to read
const lib = { tracks: [one, two], renders: [], videos: [], ver: 1, scope: 'all', albums: () => [] };
const libs = { modeOf: () => 'listening' };
const notes = initNotes({ backend, player, lib, libs, h, fmt: String, toast: () => {}, show: () => {}, saveText: () => {}, $ });
await tick();
const panel = $('#notesPanel'), tags = panel.find(e => e.tagName === 'INPUT' && /favorite/.test(e.attrs.placeholder || '')), text = panel.find(e => e.attrs.id === 'noteText');
t('the panel shows the playing song', !!tags && !!text && !panel.hidden);

// the user is typing in the tags field when the next song starts
document.activeElement = tags; player.item = two; player.dispatchEvent(new Event('change')); await tick();
t('the form is left alone while someone is typing in it', panel.find(e => e === tags) === tags);
await tags.attrs.onchange({ target: { value: 'live, keeper' } }); await tick();
t('tags typed about the first song are saved on the first song', (await notes.store.get(trackKey(one))).tags.join() === 'live,keeper' && (await notes.store.get(trackKey(two))).tags.length === 0);
text.value = 'the crowd on this one'; text.attrs.id && text.onkeydown?.({ metaKey: true, key: 'Enter' }); await tick();
const a = (await notes.store.get(trackKey(one))).notes, b = (await notes.store.get(trackKey(two))).notes;
t('…and so is the note, without a time taken from the other song', a.length === 1 && a[0].at === null && b.length === 0, JSON.stringify([a, b]));

// a server sync: hundreds of ratings at once, with the Notes page open
document.activeElement = null; $('#view-notes').hidden = false; await tick(); reads = 0; slow = 20;
for (let i = 0; i < 200; i++) await notes.store.setRating('file:plex:c1/' + i + '#', 4);
await new Promise(r => setTimeout(r, 200));
t('a burst of changes repaints the page a few times, not once per change', reads < 40, `${reads} full reads for 200 changes`);
t('…and ends with all of them on it', $('#noteCards').find(e => e.attrs.id === 'feedMore') !== null);
console.log(bad ? `\n${bad} FAILED` : '\nall notes page tests pass'); process.exit(bad ? 1 : 0);
