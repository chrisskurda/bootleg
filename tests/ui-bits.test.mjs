// Small pieces of the page that have no page of their own to test them in: a web drop of several things, closing a link
// socket before its player answered, repaints asked for faster than they run, and the Artists count per library.
import { sourcesFromDrop } from '../src/lib/source.js';
import { LinkSocket } from '../src/lib/link.js';
import { oneAtATime } from '../src/lib/controls.js';
import { albumQuery } from '../src/lib/metadata.js';
import { initArtists } from '../src/lib/artists-ui.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };
const tick = () => new Promise(r => setTimeout(r, 5));

// the browser empties a drop's item list as soon as the event has been handled
const file = name => ({ isFile: true, name, file: ok => setTimeout(() => ok({ name, size: 1, lastModified: 1 }), 1) });
const dir = (name, kids) => ({ isDirectory: true, name, createReader: () => { let done = false; return { readEntries: ok => setTimeout(() => { ok(done ? [] : kids); done = true; }, 1) }; } });
let live = true; const items = [file('a.flac'), dir('d', [file('b.flac'), file('x.exe')]), file('c.flac')].map(e => ({ webkitGetAsEntry: () => (live ? e : null) }));
const dropped = sourcesFromDrop({ items }); live = false;
const got = (await dropped).map(s => s.path).join();
t('everything dropped at once is added, folders walked', got === 'a.flac,d/b.flac,c.flac', got);

// a link socket closed by the page before the player answered stays closed, and the session is closed
const calls = []; let channel, answer;
globalThis.window = { __TAURI__: { core: { Channel: class { constructor() { channel = this; } }, invoke: (cmd, args) => { calls.push([cmd, args?.handle]); return cmd === 'link_open' ? new Promise(r => { answer = r; }) : Promise.resolve(); } } } };
const s = new LinkSocket('p1'); let opened = 0; s.onopen = () => { opened++; };
s.close(); channel.onmessage({ kind: 'open' }); answer(7); await tick();
t('a late "open" does not bring a closed link back', s.readyState === 3 && opened === 0, `state ${s.readyState}`);
t('…and its session is closed in the shell', calls.some(c => c[0] === 'link_close' && c[1] === 7), JSON.stringify(calls));

// one repaint at a time, and one more after the calls that arrived meanwhile
let runs = 0, inside = 0, most = 0; const paint = oneAtATime(async () => { runs++; most = Math.max(most, ++inside); await tick(); inside--; });
const all = [paint(), paint(), paint(), paint()]; await Promise.all(all);
t('calls during a repaint share one more repaint', runs === 2 && most === 1, `${runs} runs, ${most} at once`);
await paint(); t('…and a later call repaints again', runs === 3);
let fails = 0; const flaky = oneAtATime(async () => { await tick(); if (!fails++) throw new Error('once'); });
await flaky().catch(() => {}); await flaky(); t('a repaint that failed does not stop the next', fails === 2);

// the Artists count follows the chosen library
const el = () => ({ append() {}, querySelector: () => el(), addEventListener() {}, style: {} });
const lib = { ver: 1, scope: 'a', sortedTracks() { return this.scope === 'a' ? [{ artist: 'One' }] : [{ artist: 'Two' }, { artist: 'Three' }]; } };
const artists = initArtists({ h: el, $: el, lib, VirtualList: class {}, plural: String });
const first = artists.count(); lib.scope = 'b';
t('choosing another library recounts its artists', first === 1 && artists.count() === 2, `${first} → ${artists.count()}`);

// an album nobody dated is looked up without a year (not "Infinity")
t('the lookup query of an undated album has no year', albumQuery({ album: 'X', tracks: [{ title: 'a' }] }).year === 0 && albumQuery({ tracks: [{ year: '1999' }, { year: 1997 }] }).year === 1997);
console.log(bad ? `\n${bad} FAILED` : '\nall page-piece tests pass'); process.exit(bad ? 1 : 0);
