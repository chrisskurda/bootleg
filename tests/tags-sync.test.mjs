// The tag vocabulary a server serves, and a server's songs taking the tags typed in bootleg's notes (tags-sync.js).
globalThis.window ??= globalThis;   // the source plugins ask the window for the desktop app's HTTP (net.js)
import { Vocab, TagSync, tagHome, writeTags } from '../src/lib/tags-sync.js';
import { NotesStore, MemoryBackend } from '../src/lib/notes.js';
import { stemserver } from '../src/lib/sources/stemserver.js';
import { startStemServer } from './mock-stemserver.mjs';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const wait = ms => new Promise(r => setTimeout(r, ms));

const dictionary = { version: 1, tags: { electronic: { facet: 'genre' }, dnb: { facet: 'genre', aliases: ['drum and bass'], implies: ['electronic'] }, liquid: { facet: 'style', implies: ['dnb'] }, dark: { facet: 'mood' }, mashup: { facet: 'form', aliases: ['blend'] } } };
const ss = await startStemServer({ songs: [{ id: 's1', name: 'out_x', dir: '/nonexistent', manifest: { id: 's1', title: 'One', tags: ['dnb', 'electronic'] } }, { id: 's2', name: 'out_y', dir: '/nonexistent', manifest: { id: 's2', title: 'Two' } }] });
ss.state.dictionary = dictionary;
const plugins = { stemserver }, getPlugin = id => plugins[id];
const sessionOf = r => stemserver.session({ url: ss.url, api: 2 });
const mem = new Map(), kv = { get: (k, d) => (mem.has(k) ? JSON.parse(mem.get(k)) : d), set: (k, v) => mem.set(k, JSON.stringify(v)) };

// ---- the vocabulary
let conns = [{ plugin: 'stemserver', conn: 'c1' }];
const V = new Vocab({ kv, connections: () => conns, getPlugin, sessionOf });
t('before a fetch the vocabulary is empty, and words still work', V.vocab.size === 0 && V.vocab.canon('Drum & Bass') === 'drum-and-bass');
let changed = 0; V.addEventListener('change', () => changed++);
t('a refresh takes the server’s dictionary', await V.refresh({ force: true }) === true && V.vocab.size === 5 && V.vocab.resolve('drum and bass') === 'dnb' && changed === 1);
t('it is kept for the next start', new Vocab({ kv, connections: () => [], getPlugin, sessionOf }).vocab.resolve('blend') === 'mashup');
t('the same dictionary again is no change', await V.refresh({ force: true }) === false && changed === 1);
t('not asked again within ten minutes unless forced', await V.refresh() === false);
ss.state.dictionary = { version: 1, tags: { ...dictionary.tags, jazz: { facet: 'genre' } } };
t('a tag added on the server arrives', await V.refresh({ force: true }) === true && V.vocab.has('jazz') && changed === 2);
conns = [{ plugin: 'stemserver', conn: 'gone' }]; const was = V.vocab.size;
const dead = new Vocab({ kv: { get: () => null, set() {} }, connections: () => conns, getPlugin, sessionOf: () => stemserver.session({ url: 'http://127.0.0.1:9', api: 2 }) });
t('a server that is away changes nothing and throws nothing', await dead.refresh({ force: true }) === false && dead.vocab.size === 0 && V.vocab.size === was);
t('a source without a vocabulary is skipped', await new Vocab({ kv, connections: () => [{ plugin: 'other', conn: 'x' }], getPlugin: () => ({}), sessionOf }).refresh({ force: true }) === false);

// ---- a stem set on that server
const item = id => ({ kind: 'render', dir: `render:stemserver:c1/${id}`, title: id, manifest: { id, tags: id === 's1' ? ['dnb', 'electronic'] : undefined }, mix: { remote: { plugin: 'stemserver', conn: 'c1', item: { href: `api/v2/songs/${id}/files/mix.flac` } } } });
const r1 = item('s1'), r2 = item('s2');
t('a stem set on a server that keeps tags has a home for them; a plain track has not', tagHome(r1, getPlugin)?.id === 's1' && tagHome({ kind: 'track' }, getPlugin) === null && tagHome({ kind: 'render', dir: 'a', mix: { remote: { plugin: 'nope' } } }, getPlugin) === null);
const got = await writeTags({ item: r2, tags: ['liquid', 'dark'], getPlugin, sessionOf });
t('writing tags sets them on the server, with what they imply, and shows them at once', got.join() === 'dark,dnb,electronic,liquid' && r2.manifest.tags.join() === got.join() && ss.state.songs[1].manifest.tags.join() === got.join());
let err = ''; try { await writeTags({ item: r2, tags: ['nonsense'], getPlugin, sessionOf }); } catch (e) { err = e.message; }
t('a word the server’s dictionary lacks is refused, and nothing changes', /not in the tag dictionary/.test(err) && r2.manifest.tags.join() === 'dark,dnb,electronic,liquid');

// ---- notes tags follow to the server
const notes = new NotesStore(new MemoryBackend()), lib = { renders: [r1, r2] }, keyOf = r => r.dir, errors = [], changedItems = [];
const sync = new TagSync({ notes, lib, keyOf, vocab: () => V.vocab, getPlugin, sessionOf, onError: m => errors.push(m), onChange: it => changedItems.push(it.title), delay: 20 });
ss.state.writes.length = 0;
await notes.setTags(keyOf(r1), ['blend', 'My Own Word', 'Dark']);        // one alias, one word the server does not know, one by another case
await wait(250);
t('typed tags the dictionary knows are added to the server’s; the song keeps what it had', r1.manifest.tags.join() === 'dark,dnb,electronic,mashup' && ss.state.writes.length === 1 && errors.length === 0, r1.manifest.tags.join() + ' ' + errors.join());
t('a word the dictionary lacks stays in the notes and is not sent', ss.state.writes[0].tags.every(w => /^(dnb|electronic|dark|mashup)$/.test(w)) && (await notes.get(keyOf(r1))).tags.includes('My Own Word'));
ss.state.writes.length = 0; await notes.setTags(keyOf(r1), ['blend', 'My Own Word', 'Dark']); await wait(120);
t('nothing is sent when the server already has them', ss.state.writes.length === 0);
await notes.setTags(keyOf(r1), ['starred']); await wait(120);
t('a love is not a tag to send', ss.state.writes.length === 0);
await notes.setTags('file:x/plain#1', ['dnb']); await wait(120);
t('a track that is not a stem set is left alone', ss.state.writes.length === 0 && errors.length === 0);
ss.close();
if (bad) { console.log(`\n${bad} failed`); process.exit(1); } else { console.log('\nall passed'); process.exit(0); }
