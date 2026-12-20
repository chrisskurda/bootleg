// Tags that mean the same thing for every recording, whatever its source: a composed stem set, an imported or ripped
// track, a song on a cloud server. A recording's tags have two layers — what its source says (a stem set's manifest `tags`,
// a file's or a service's genre) and what the person added in bootleg (the notes record's `tags`) — and both are read through
// one vocabulary, so `Drum & Bass`, `drum-and-bass` and `dnb` are one tag, and a liquid track is also found under dnb.
//
// The vocabulary is data: the stem server's tag dictionary (contracts/tags.json in bootleg-stemserver, served by `GET tags`),
// with names, facets, aliases and what a tag implies. With none, every word still works: it becomes a tag of its own
// (a lowercase, hyphenated name). A word the vocabulary does not know is never dropped or refused.
//
// Pure: no DOM, no storage, no network. The page is tags-page.js; the app loads the vocabulary and keeps the records.

/** The facets of the shared dictionary, in the order they are shown. Words outside the dictionary are facet `other` ("mine"). */
export const FACETS = ['genre', 'style', 'mood', 'era', 'feature', 'form', 'feel'];
export const OTHER = 'other';
/** How much a shared tag says about a recording's character, for "more like this" (a genre is broad; a feature is specific). */
const FACET_WEIGHT = { genre: 0.8, style: 1.2, mood: 1.3, era: 1.0, feature: 1.5, form: 0.8, feel: 1.1, other: 1.0 };
const IMPLIED_WEIGHT = 0.5;

/** Case, accents, `&` and runs of punctuation do not matter when a word is looked up. */
export const norm = s => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
/** A word as a tag name: lowercase letters and digits, single hyphens. '' when nothing is left. */
export const slug = s => norm(s).replace(/ /g, '-');

export class Vocabulary {
  /** `doc`: `{ tags: { name: { facet, about, aliases, implies } } }` (the dictionary), or nothing for an empty vocabulary. */
  constructor(doc = null) {
    this.tags = new Map(); this.byWord = new Map();
    const raw = doc && typeof doc === 'object' && doc.tags && typeof doc.tags === 'object' ? doc.tags : {};
    for (const [name, t] of Object.entries(raw)) {
      if (!t || typeof t !== 'object' || slug(name) !== name) continue;
      const list = k => (Array.isArray(t[k]) ? t[k].filter(x => typeof x === 'string') : []);
      this.tags.set(name, { name, facet: FACETS.includes(t.facet) ? t.facet : typeof t.facet === 'string' && t.facet ? t.facet : OTHER, about: typeof t.about === 'string' ? t.about : '', aliases: list('aliases'), implies: list('implies') });
    }
    for (const t of this.tags.values()) { this.byWord.set(norm(t.name), t.name); for (const a of t.aliases) if (norm(a)) this.byWord.set(norm(a), t.name); }
  }
  get size() { return this.tags.size; }
  /** The dictionary's tag a word names (its name or an alias), or null. */
  resolve(word) { return this.byWord.get(norm(word)) ?? null; }
  /** The tag name for a word: the dictionary's if it knows it, else the word as a name of its own ('' for nothing). */
  canon(word) { return this.resolve(word) ?? slug(word); }
  has(name) { return this.tags.has(name); }
  facetOf(name) { return this.tags.get(name)?.facet ?? OTHER; }
  about(name) { return this.tags.get(name)?.about ?? ''; }
  /** `names` and everything they imply, as a Set. */
  expand(names) {
    const out = new Set(), todo = [...names];
    while (todo.length) { const n = todo.pop(); if (!n || out.has(n)) continue; out.add(n); const t = this.tags.get(n); if (t) todo.push(...t.implies); }
    return out;
  }
  /** Tags whose name or an alias contains what was typed, names that start with it first (for a type-ahead). */
  suggest(typed, limit = 8) {
    const q = norm(typed); if (!q) return [];
    const rank = t => Math.min(...[t.name, ...t.aliases].map(norm).map(w => (w.startsWith(q) ? 0 : w.includes(q) ? 1 : 9)));
    return [...this.tags.values()].map(t => [rank(t), t]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).slice(0, limit).map(x => x[1]);
  }
  /** The dictionaries of several servers as one: a tag a later one has replaces the earlier one's of that name. */
  static merged(docs) {
    const tags = {};
    for (const d of docs) if (d?.tags && typeof d.tags === 'object') Object.assign(tags, d.tags);
    return new Vocabulary({ tags });
  }
}

/** The words of a genre field: `Rock; Pop`, `Rock, Pop`, `Rock / Pop` (but not `R&B/Soul`, which is one genre); ID3v1 numbers `(17)` are skipped. */
export function genreWords(genre) {
  return String(genre ?? '').split(/[;\u0000]|,|\s\/\s/).map(s => s.trim()).filter(s => s && !/^\(\d+\)$/.test(s) && !/^\d+$/.test(s));
}

/** What the source says about an item (a library track or stem set): its genre and, for a song file, the manifest's tags. */
export function sourceWords(item) {
  const man = item?.manifest;
  return [...(Array.isArray(man?.tags) ? man.tags.filter(x => typeof x === 'string') : []), ...genreWords(item?.genre ?? man?.genre)];
}

/**
 * A recording's tags: Map name → { src, mine, implied }. `src` = its source says so, `mine` = the person added it, `implied` =
 * only because another tag implies it. `mineWords`: the notes record's tags (the love tag is not one).
 */
export function effectiveTags(sourceWords, mineWords, vocab) {
  const out = new Map();
  const put = (name, flag) => { if (!name) return; const v = out.get(name) || { src: false, mine: false, implied: true }; v[flag] = true; v.implied = false; out.set(name, v); };
  for (const w of sourceWords || []) put(vocab.canon(w), 'src');
  for (const w of mineWords || []) put(vocab.canon(w), 'mine');
  for (const name of vocab.expand([...out.keys()])) if (!out.has(name)) out.set(name, { src: false, mine: false, implied: true });
  return out;
}

/** An index over a set of recordings, to find by tags and to find what is like one. */
export class TagIndex {
  /**
   * `items`: the recordings (library tracks and stem sets) · `keyOf(item)`: the key notes use · `mine`: Map key → the notes
   * record's tags · `vocab`: a Vocabulary.
   */
  constructor({ items, keyOf, mine = new Map(), vocab }) {
    this.vocab = vocab; this.keyOf = keyOf; this.items = []; this.byKey = new Map(); this.byTag = new Map();
    for (const item of items) {
      const key = keyOf(item); if (!key || this.byKey.has(key)) continue;
      const tags = effectiveTags(sourceWords(item), mine.get(key), vocab), e = { key, item, tags, hay: norm([item.title, item.artist, item.album, item.dir?.split('/').pop()].filter(Boolean).join(' ')) };
      this.items.push(e); this.byKey.set(key, e);
      for (const name of tags.keys()) { let s = this.byTag.get(name); if (!s) this.byTag.set(name, s = new Set()); s.add(key); }
    }
  }
  get size() { return this.items.length; }
  /** How many recordings carry `name`. */
  count(name) { return this.byTag.get(name)?.size ?? 0; }
  tagsOf(key) { return this.byKey.get(key)?.tags ?? new Map(); }

  /**
   * The recordings that have every tag in `all`, at least one of `any` (when given), none of `none`, and whose title, artist
   * or album contain every word of `text`. `untagged`: only those with no tag at all. Names are canonical names (or words: they are resolved). In library order.
   */
  query({ all = [], any = [], none = [], text = '', untagged = false } = {}) {
    const c = list => list.map(w => this.vocab.canon(w)).filter(Boolean), A = c(all), O = c(any), N = c(none), words = norm(text).split(' ').filter(Boolean);
    if (untagged) return this.items.filter(e => !e.tags.size && words.every(w => e.hay.includes(w)));
    return this.items.filter(e => A.every(t => e.tags.has(t)) && (!O.length || O.some(t => e.tags.has(t))) && !N.some(t => e.tags.has(t)) && words.every(w => e.hay.includes(w)));
  }

  /** For each facet, the tags among `entries` (default: all) with how many entries carry each, most first. */
  facetCounts(entries = this.items) {
    const by = new Map();
    for (const e of entries) for (const name of e.tags.keys()) by.set(name, (by.get(name) || 0) + 1);
    const out = {};
    for (const [name, n] of by) (out[this.vocab.facetOf(name)] ||= []).push([name, n]);
    for (const f of Object.keys(out)) out[f].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return out;
  }

  _weight(name) { return Math.log(1 + this.items.length / Math.max(1, this.count(name))) * (FACET_WEIGHT[this.vocab.facetOf(name)] ?? 1); }
  _vector(e) { const v = new Map(); let norm2 = 0; for (const [name, f] of e.tags) { const w = this._weight(name) * (f.implied ? IMPLIED_WEIGHT : 1); v.set(name, w); norm2 += w * w; } return { v, len: Math.sqrt(norm2) || 1 }; }

  /** The recordings most like `key`: shared tags, rarer and more specific ones counting more. [{ entry, score, shared }] */
  related(key, { limit = 20, minScore = 0.05 } = {}) {
    const me = this.byKey.get(key); if (!me || !me.tags.size) return [];
    const a = this._vector(me), cand = new Set();
    for (const name of me.tags.keys()) for (const k of this.byTag.get(name) || []) if (k !== key) cand.add(k);
    const out = [];
    for (const k of cand) {
      const e = this.byKey.get(k), b = this._vector(e); let dot = 0; const shared = [];
      for (const [name, w] of a.v) { const x = b.v.get(name); if (x !== undefined) { dot += w * x; shared.push(name); } }
      const score = dot / (a.len * b.len); if (score >= minScore) out.push({ entry: e, score, shared });
    }
    return out.sort((x, y) => y.score - x.score).slice(0, limit);
  }
}
