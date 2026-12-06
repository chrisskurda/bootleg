// Play statistics on screen: the Plays column and sort of the track list, and the History page.
import { SORTS, sortTracks } from './play-stats.js';

const SORT_LABELS = { library: 'Artist and album', added: 'Recently added', plays: 'Most played', recent: 'Recently played', never: 'Never played', loved: 'Loved' };
const SHOWN = 200;
const date = ms => new Date(ms).toLocaleDateString();
const dateTime = ms => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const hours = seconds => (seconds >= 3600 ? `${(seconds / 3600).toFixed(1)} h` : seconds >= 60 ? `${Math.round(seconds / 60)} min` : `${seconds} s`);

export function initStatsUI({ h, $, stats, keyOf, settings, save, onSortChange, nameOf, toast, deviceName = () => '', onReporting = () => {}, loves = null }) {
  let memo = null;
  const sortSelect = $('#trackSort');
  const choices = loves ? [...SORTS, 'loved'] : SORTS;
  sortSelect.replaceChildren(...choices.map(sort => h('option', { value: sort }, SORT_LABELS[sort])));
  sortSelect.value = choices.includes(settings.trackSort) ? settings.trackSort : 'library';
  sortSelect.onchange = () => { settings.trackSort = sortSelect.value; save(); onSortChange(); };

  /** The list in the chosen order; the same array until the list, the order or the numbers change. */
  function sorted(list) {
    const sort = sortSelect.value;
    if (sort === 'library') return list;
    const version = `${stats.version}|${loves?.version || 0}`;
    if (!memo || memo.list !== list || memo.sort !== sort || memo.version !== version) memo = { list, sort, version, out: sort === 'loved' ? list.filter(item => loves.has(keyOf(item))) : sortTracks(list, sort, stats.map, keyOf) };
    return memo.out;
  }
  function cell(item) {
    const s = stats.get(keyOf(item));
    const lines = s ? [
      s.plays && `${s.plays} ${s.plays === 1 ? 'play' : 'plays'}, last ${s.lastPlayed ? dateTime(s.lastPlayed) : 'time unknown'}`,
      s.skips && `${s.skips} ${s.skips === 1 ? 'skip' : 'skips'}`,
      s.added && `Added ${date(s.added)}${s.estimated ? ' (from the file’s date)' : ''}`,
    ].filter(Boolean) : [];
    return h('span', { class: 'pc', title: lines.join('\n') }, s?.plays ? String(s.plays) : '');
  }

  let confirming = false;
  async function renderHistory() {
    const box = $('#historyBody'), events = await stats.history.all(), held = await stats.history.held(), me = await stats.history.deviceId();
    const plays = events.filter(e => e.type === 'play'), heard = events.reduce((sum, e) => sum + (e.seconds || 0), 0);
    const where = e => (e.player === me ? 'this computer' : deviceName(e.player) || e.player || 'a device') + (e.via === 'stream' ? ', streamed' : '');
    const rows = events.slice(-SHOWN).reverse().map(e => h('div', { class: 'hrow' + (e.type === 'skip' ? ' skipped' : '') },
      h('span', { class: 'muted' }, dateTime(e.ts) + (e.clock === 'estimated' ? ' (estimated)' : '')),
      h('span', {}, nameOf(e)), h('span', { class: 'muted' }, e.type), h('span', { class: 'muted' }, where(e))));
    const clear = async () => { await stats.history.clear(); confirming = false; toast('Play history cleared'); renderHistory(); };
    const ask = on => { confirming = on; renderHistory(); };
    box.replaceChildren(
      h('div', { class: 'srow' }, h('span', {}, h('b', {}, `${plays.length.toLocaleString()} plays · ${(events.length - plays.length).toLocaleString()} skips · ${hours(heard)} heard`),
        h('small', {}, 'Kept on this computer. Settings → Notes exports it with your notes.' + (held.length ? ` ${held.length.toLocaleString()} changes from devices are held because they could not be applied.` : ''))),
        confirming
          ? h('span', { class: 'sbtns' }, h('span', { class: 'small' }, 'Delete every entry here? Counts imported from an iPod or a server stay.'), h('button', { class: 'btn', onclick: clear }, 'Delete'), h('button', { class: 'link', onclick: () => ask(false) }, 'Keep'))
          : h('button', { class: 'btn', disabled: !events.length && !held.length, onclick: () => ask(true) }, 'Clear history…')),
      h('label', { class: 'srow' }, h('span', {}, h('b', {}, 'Report plays to your servers'),
        h('small', {}, 'Subsonic, Jellyfin and Plex are told what you play from them, from now on, including plays from devices. A server that scrobbles to Last.fm or ListenBrainz itself would then send these too: turn that or bootleg’s Scrobbling off.')),
        h('input', { type: 'checkbox', checked: !!settings.reportPlaysSince, onchange: e => { settings.reportPlaysSince = e.target.checked ? Date.now() : 0; save(); onReporting(); } })),
      rows.length ? h('div', { class: 'hlist' }, ...rows) : h('div', { class: 'empty' }, 'Nothing played yet.'),
      events.length > SHOWN ? h('div', { class: 'muted small' }, `The latest ${SHOWN} of ${events.length.toLocaleString()} entries.`) : '');
  }
  return { sorted, cell, renderHistory };
}
