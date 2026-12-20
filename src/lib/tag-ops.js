// Adding a tag to recordings and taking one off, whatever their sources. Yours go in the notes record (which follows the recording
// across sources); one a server keeps is taken off that server's list too. (A server gets added tags through TagSync.)
import { shownTags, keepLove } from './love-merge.js';
import { writeTags, tagHome } from './tags-sync.js';

/** `items`: library items · `word`: what was typed. → { name, changed } */
export async function addTag({ notes, vocab, keyOf }, items, word) {
  const name = vocab.vocab.canon(word); if (!name) return { name: '', changed: 0 }; let changed = 0;
  for (const it of items) {
    const key = keyOf(it), rec = await notes.get(key), have = shownTags(rec.tags);
    if (!have.some(w => vocab.vocab.canon(w) === name)) { await notes.setTags(key, keepLove([...have, name], rec)); changed++; }
  }
  return { name, changed };
}

/** → { name, changed, stays: [titles whose source says it and cannot be changed], failed: [messages] } */
export async function removeTag({ notes, vocab, catalog, keyOf, getPlugin, sessionOf }, items, word) {
  const name = vocab.vocab.canon(word), out = { name, changed: 0, stays: [], failed: [] }; if (!name) return out;
  const ix = await catalog.ready();
  for (const it of items) {
    const key = keyOf(it), rec = await notes.get(key), have = shownTags(rec.tags), eff = ix.tagsOf(key).get(name);
    if (have.some(w => vocab.vocab.canon(w) === name)) { await notes.setTags(key, keepLove(have.filter(w => vocab.vocab.canon(w) !== name), rec)); out.changed++; }
    if (eff?.src) {
      if (tagHome(it, getPlugin)) { try { await writeTags({ item: it, tags: (it.manifest?.tags || []).filter(t => t !== name), getPlugin, sessionOf }); out.changed++; } catch (e) { out.failed.push(String(e.message || e)); } }
      else out.stays.push(it.title);
    }
  }
  return out;
}
