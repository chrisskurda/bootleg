import { artistsOf, matchesArtist, filingName, UNKNOWN } from '../src/lib/artists.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const tr = (title, artist, album, extra = {}) => ({ kind: 'track', title, artist, album, ...extra });
const tracks = [
  tr('Tomorrow One', 'Low', 'Things We Lost'),
  tr('Sunflower', 'low ', 'Things We Lost'),
  tr('Hand', 'The Beatles', 'Revolver'),
  tr('Loose', 'Low', ''),
  tr('Guest spot', 'Low', 'Covers Vol. 1', { albumArtist: 'Various Artists' }),
  tr('Other', 'Abba', 'Arrival'),
  tr('Nobody', '', ''),
  { kind: 'render', title: 'Stems', artist: 'Low' },
];
const as = artistsOf(tracks);
const low = as.find(a => a.key === 'low');
t('names compared without case or spaces; first spelling shown', low.name === 'Low' && low.tracks.length === 3, low && low.name);
t('albums grouped, loose tracks after the albums', low.albums.map(a => a.album).join('|') === 'Things We Lost|', low.albums.map(a => a.album).join('|'));
t('an album keeps its tracks in order', low.albums[0].tracks.map(x => x.title).join() === 'Tomorrow One,Sunflower');
t('a guest spot on a compilation: under "appears on", the album under its album artist', low.appears.length === 1 && as.find(a => a.name === 'Various Artists')?.albums[0].album === 'Covers Vol. 1');
t('stem sets left out', !low.tracks.some(x => x.kind === 'render'));
t('filed without "The": Abba, The Beatles, Low, Various Artists; unknown last', as.map(a => a.name).join('|') === `Abba|The Beatles|Low|Various Artists|${UNKNOWN}`, as.map(a => a.name).join('|'));
t('filing name', filingName('The The') === 'The' && filingName('A Tribe Called Quest') === 'Tribe Called Quest');
t('search matches by name', matchesArtist(low, 'lo') && !matchesArtist(low, 'beat') && matchesArtist(low, ''));

if (bad) { console.log(`${bad} failed`); process.exit(1); } else console.log('artists: all pass');
