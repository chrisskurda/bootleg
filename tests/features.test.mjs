// Features (src/lib/features.js): pages hide and show through one store key; plugins switch through `extensions`, off = unloaded;
// an experimental plugin asks once; a new install has chosen nothing.
import { createFeatures, PAGES, AREAS, AREA_OF } from '../src/lib/features.js';
import { availability } from '../src/lib/extensions.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const mem = new Map(), store = { get: (k, d) => (mem.has(k) ? JSON.parse(mem.get(k)) : d), set: (k, v) => mem.set(k, JSON.stringify(v)) };
const on = new Set(), confirmed = new Set(), started = [], stopped = [];
const list = [{ id: 'musicbrainz', name: 'MusicBrainz', description: 'albums' }, { id: 'cd', name: 'CD', description: 'rip' }, { id: 'mystery', name: 'Mystery', description: '' }, { id: 'nope', name: 'Nope', description: '' }];
const extensions = { list,
  enabled: id => on.has(id),
  availability: id => id === 'nope' ? { can: false, why: 'not available on web', status: 'unavailable' } : { can: true, why: '', status: id === 'cd' ? 'experimental' : 'supported' },
  needsConfirm: id => (id === 'cd' && !confirmed.has(id) ? 'CD is experimental here' : ''),
  confirm: id => confirmed.add(id),
  async setEnabled(id, v) { if (v && !this.availability(id).can) return; if (v) { on.add(id); started.push(id); } else { on.delete(id); stopped.push(id); } } };
const f = createFeatures({ store, extensions });

t('a new install has chosen nothing', f.chosen() === false);
f.markChosen(); t('…and remembers once it has', f.chosen() === true);

t('every page is shown at first', f.pages().every(p => p.on) && f.pageShown('artists'));
let changes = 0; f.addEventListener('change', () => changes++);
f.setPage('page:artists', false);
t('hiding a page hides it, and says so', !f.pageShown('artists') && f.pageShown('shows') && changes === 1);
t('the choice is one store key', JSON.stringify(store.get('features.hidden')) === '["page:artists"]');
f.setPage('page:artists', true); t('showing it again', f.pageShown('artists'));
f.setPage('page:tracks', false); t('a page that cannot be hidden (Tracks) is not in the list', f.pageShown('tracks') && !PAGES.some(p => p.id === 'page:tracks') && changes === 2);

t('plugins start off', f.plugins().every(p => !p.on));
t('areas: known plugins are placed, unknown ones go to Other', f.plugins().find(p => p.id === 'musicbrainz').area === 'details' && f.plugins().find(p => p.id === 'mystery').area === 'other');
t('a plugin that cannot run here says why', (p => !p.can && p.why === 'not available on web')(f.plugins().find(x => x.id === 'nope')));
const g = f.byArea();
t('areas come in order and empty ones are left out', g.map(a => a.id).join() === ['pages', 'details', 'capture', 'other'].join() && g.every(a => a.items.length) && AREAS.length > g.length);

let r = await f.setPlugin('musicbrainz', true);
t('turning a plugin on starts it', on.has('musicbrainz') && started.join() === 'musicbrainz' && !r.confirm);
r = await f.setPlugin('cd', true);
t('an experimental plugin asks first and starts nothing', r.confirm === 'CD is experimental here' && !on.has('cd'));
r = await f.setPlugin('cd', true, { confirmed: true });
t('…and starts once confirmed, remembering it', on.has('cd') && confirmed.has('cd') && !r.confirm);
await f.setPlugin('cd', false);
t('turning it off stops it', !on.has('cd') && stopped.join() === 'cd');
await f.setPlugin('nope', true); t('a plugin that cannot run here stays off', !on.has('nope'));
t('every plugin placed by AREA_OF has an area that exists', Object.values(AREA_OF).every(a => AREAS.some(x => x.id === a)));

// core features (src/features) are not held to the plugin spec
const rt = { os: 'macos', native: ['cd'] };
t('a core feature with no platforms list works everywhere', availability({ kind: 'feature', id: 'equalizer' }, { os: 'web', native: [] }).can);
t('a core feature follows its platforms list', availability({ kind: 'feature', id: 'cd', native: true, platforms: { macos: { status: 'experimental' }, web: { status: 'unavailable', why: 'no drives' } } }, rt).status === 'experimental' && !availability({ kind: 'feature', id: 'cd', platforms: { web: { status: 'unavailable', why: 'no drives' } } }, { os: 'web', native: [] }).can);
t('…and one whose native part is not in this build cannot be turned on', availability({ kind: 'feature', id: 'capture', native: true }, rt).status === 'missing');
t('a plugin still needs a spec it can load', !availability({ kind: 'plugin', id: 'x', spec: '9.0', platforms: { macos: { status: 'supported' } } }, rt).can);
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0);
