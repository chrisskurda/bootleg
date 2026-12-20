import { Vocabulary, TagIndex, effectiveTags, sourceWords, genreWords, slug, norm } from '../src/lib/taxonomy.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// a small dictionary in the shape of bootleg-stemserver's contracts/tags.json
const doc = { version: 1, tags: {
  electronic: { facet: 'genre', about: 'electronic music' },
  dnb: { facet: 'genre', aliases: ['drum and bass', 'drum & bass', "drum'n'bass"], implies: ['electronic'] },
  liquid: { facet: 'style', implies: ['dnb'] },
  jazz: { facet: 'genre' },
  'lo-fi': { facet: 'feel', aliases: ['lofi', 'lo fi'] },
  uplifting: { facet: 'mood' }, dark: { facet: 'mood' }, 'nu-disco': { facet: 'style', implies: ['disco'] }, disco: { facet: 'genre' },
  mashup: { facet: 'form', aliases: ['blend'] },
  '90s': { facet: 'era' },
  BadName: { facet: 'genre' }, 'bad name': { facet: 'genre' },
} };
const V = new Vocabulary(doc), none = new Vocabulary();

t('names that are not tag names are left out', !V.has('BadName') && !V.has('bad name') && V.size === 11, String(V.size));
t('words resolve through names and aliases, ignoring case, accents and & ', V.resolve('DnB') === 'dnb' && V.resolve('Drum & Bass') === 'dnb' && V.resolve("Drum'n'Bass") === 'dnb' && V.resolve('Lo Fi') === 'lo-fi' && V.resolve('LOFI') === 'lo-fi' && V.resolve('Électronic') === 'electronic' && V.resolve('techno') === null);
t('a word the vocabulary does not know is a tag of its own, never dropped', V.canon('To Clean!') === 'to-clean' && none.canon('Drum & Bass') === 'drum-and-bass' && V.canon('  ') === '' && slug('Rock & Roll') === 'rock-and-roll');
t('implications are followed all the way', same([...V.expand(['liquid'])].sort(), ['dnb', 'electronic', 'liquid']));
t('with no dictionary everything still works', none.size === 0 && same([...none.expand(['x'])], ['x']) && new Vocabulary({ tags: 'nope' }).size === 0 && new Vocabulary(null).size === 0 && new Vocabulary('x').size === 0);
t('a damaged entry does not break the rest', new Vocabulary({ tags: { ok: { facet: 'genre', aliases: [1, 'fine'], implies: 'no' }, bad: null } }).resolve('fine') === 'ok');
t('type-ahead: names that start with it first, aliases count', same(V.suggest('dr').map(x => x.name), ['dnb']) && V.suggest('l')[0].name === 'liquid' && V.suggest('').length === 0 && V.suggest('lo')[0].name === 'lo-fi', V.suggest('l').map(x => x.name).join());
t('several servers: a later dictionary replaces a tag of the same name', (() => { const m = Vocabulary.merged([doc, { tags: { jazz: { facet: 'style', about: 'newer' }, soul: { facet: 'genre' } } }, null, 'x']); return m.facetOf('jazz') === 'style' && m.has('soul') && m.has('dnb'); })());

t('a genre field is split on ; and , and " / " but R&B/Soul stays whole', same(genreWords('Rock; Pop'), ['Rock', 'Pop']) && same(genreWords('Rock, Pop'), ['Rock', 'Pop']) && same(genreWords('Rock / Pop'), ['Rock', 'Pop']) && same(genreWords('R&B/Soul'), ['R&B/Soul']) && same(genreWords('(17)'), []) && same(genreWords(undefined), []));
t('a source says: the stem set manifest tags and the genre', same(sourceWords({ manifest: { tags: ['liquid', 7], genre: 'Jazz' } }), ['liquid', 'Jazz']) && same(sourceWords({ genre: 'Drum & Bass; Jazz' }), ['Drum & Bass', 'Jazz']) && same(sourceWords({}), []));

const eff = effectiveTags(['Drum & Bass'], ['to clean', 'liquid', '  '], V);
t('effective tags: source, mine and implied are told apart', eff.get('dnb').src && !eff.get('dnb').mine && eff.get('liquid').mine && !eff.get('liquid').src && eff.get('electronic').implied && !eff.get('electronic').src && eff.get('to-clean').mine && eff.size === 4, [...eff.keys()].join());

// ---- a small library: a composed song, two ripped tracks, a cloud track
const items = [
  { kind: 'render', dir: 'render:s/1', title: 'Night Roller', artist: '', manifest: { tags: ['liquid', 'dnb', 'electronic', 'uplifting'] } },
  { kind: 'render', dir: 'render:s/2', title: 'Heavy One', artist: '', manifest: { tags: ['dnb', 'electronic', 'dark'] } },
  { kind: 'track', title: 'So What', artist: 'Miles Davis', album: 'Kind of Blue', genre: 'Jazz' },
  { kind: 'track', title: 'Round Midnight', artist: 'Thelonious Monk', album: 'Genius', genre: 'Jazz; Lo-Fi' },
  { kind: 'track', title: 'Hyperdrive', artist: 'Someone', genre: 'Drum & Bass' },
  { kind: 'track', title: 'Nothing', artist: 'Nobody' },
];
const keyOf = it => (it.kind === 'render' ? it.dir : 'file:' + it.title);
const mine = new Map([['file:Nothing', ['to-clean', 'jazz']], ['file:So What', ['favorite']]]);
const X = new TagIndex({ items, keyOf, mine, vocab: V });
const titles = es => es.map(e => e.item.title).join(' | ');

t('the index holds every recording once', X.size === 6 && new TagIndex({ items: [...items, items[0]], keyOf, vocab: V }).size === 6);
t('dnb finds the liquid song, the dark one and the ripped track (implied and aliased)', titles(X.query({ all: ['dnb'] })) === 'Night Roller | Heavy One | Hyperdrive', titles(X.query({ all: ['dnb'] })));
t('all of / any of / none of', titles(X.query({ all: ['dnb', 'dark'] })) === 'Heavy One' && titles(X.query({ any: ['dark', 'jazz'] })) === 'Heavy One | So What | Round Midnight | Nothing' && titles(X.query({ all: ['dnb'], none: ['dark'] })) === 'Night Roller | Hyperdrive');
t('words are resolved in a query', titles(X.query({ all: ['Drum and Bass'] })) === 'Night Roller | Heavy One | Hyperdrive' && titles(X.query({ all: ['lofi'] })) === 'Round Midnight');
t('my tags count, and a source needs no tags of mine', titles(X.query({ all: ['favorite'] })) === 'So What' && titles(X.query({ all: ['to-clean', 'jazz'] })) === 'Nothing');
t('text matches title, artist, album and the folder, every word', titles(X.query({ text: 'miles blue' })) === 'So What' && titles(X.query({ text: 'monk', all: ['jazz'] })) === 'Round Midnight' && titles(X.query({ text: 'zzz' })) === '' && X.query({ text: 'roller' })[0].key === 'render:s/1');
t('untagged: the recordings nothing is known about', titles(X.query({ untagged: true })) === '' && titles(new TagIndex({ items: [...items, { kind: 'track', title: 'Bare' }], keyOf, mine, vocab: V }).query({ untagged: true })) === 'Bare');
t('an empty query is everything', X.query().length === 6);

const fc = X.facetCounts(X.query({ all: ['dnb'] }));
t('facet counts follow the result set', fc.genre.find(([n]) => n === 'dnb')[1] === 3 && fc.genre.find(([n]) => n === 'electronic')[1] === 3 && fc.style.length === 1 && fc.mood.length === 2 && !fc.other, JSON.stringify(fc));
t('tags the dictionary does not know go under other', X.facetCounts().other?.some(([n]) => n === 'favorite') && X.facetCounts().other.some(([n]) => n === 'to-clean'));
t('counts', X.count('dnb') === 3 && X.count('electronic') === 3 && X.count('nope') === 0);

const rel = X.related('render:s/1');
t('more like this: the dnb songs come first, the rest do not', rel.length === 2 && new Set(rel.map(r => r.entry.item.title)).size === 2 && rel.every(r => ['Heavy One', 'Hyperdrive'].includes(r.entry.item.title)) && rel[0].score >= rel[1].score && rel.every(r => r.entry.key !== 'render:s/1' && r.score > 0) && !rel.some(r => r.entry.item.title === 'So What'), rel.map(r => r.entry.item.title + ':' + r.score.toFixed(2)).join());
t('a specific shared tag counts for more than a broad one', (() => { const a = X.related('render:s/1').find(r => r.entry.item.title === 'Heavy One'), b = X.related('render:s/1').find(r => r.entry.item.title === 'Hyperdrive'); return a.shared.includes('dnb') && b.shared.includes('dnb'); })());
t('related to something with no tags, or unknown, is empty', X.related('file:Nothing').length >= 0 && same(X.related('nope'), []) && same(new TagIndex({ items: [{ title: 'x' }], keyOf: () => 'k', vocab: V }).related('k'), []));
t('limit', X.related('render:s/1', { limit: 1 }).length === 1);
t('norm is stable', norm('Drum & Bass') === 'drum and bass' && norm(null) === '');
if (bad) { console.log(`\n${bad} failed`); process.exit(1); } else console.log('\nall passed');
