// The Artists page: every artist in the library (the search box narrows it by name), and for the chosen one their
// albums (each with its tracks, as on the Albums page) and the tracks they appear on elsewhere. Grouping: artists.js.
import { heart } from './love.js';
import { artistsOf, matchesArtist } from './artists.js';

export function initArtists({ h, $, lib, VirtualList, cover, albumHead, albumTracks, acts, player, toast, plural, loves = null, sendButton = () => '' }) {
  const view = $('#view-artists');
  let selKey = null, memo = { k: null, list: [] }, shown = null;
  const version = () => `${lib.ver}|${lib.scope}`;      // choosing another library changes the tracks without changing the data
  const all = () => { const k = version(); if (memo.k !== k) memo = { k, list: artistsOf(lib.sortedTracks()) }; return memo.list; };
  const scroller = h('div', { class: 'slist' }), vc = h('div', { class: 'vc' }), pane = h('div', { class: 'spane' });
  scroller.append(vc);
  const empty = h('div', { class: 'empty' }, 'No artists yet — artists come from your files’ tags.');
  view.append(h('div', { class: 'split artists' }, scroller, pane), empty);
  const albumsOf = a => a.albums.filter(x => x.album).length;
  const vl = new VirtualList({ scroller, container: vc, rowH: 54, render: a => h('div', { class: 'srow2' + (a.key === selKey ? ' sel' : ''), onclick: () => { if (selKey === a.key) return; selKey = a.key; vl.paint(true); paint(a); }, ondblclick: () => acts.activate(a.tracks) },
    cover(a.albums.find(x => x.coverUrl)?.coverUrl, 'cover sm'),
    h('div', { class: 'stext' }, h('div', { class: 'tt' }, a.name), h('div', { class: 'muted small' }, [albumsOf(a) && plural(albumsOf(a), 'album'), plural(a.tracks.length, 'track'), a.appears.length && `on ${plural(a.appears.length, 'other record')}`].filter(Boolean).join(' · ')))) });

  function paint(a) {
    if (!a) { pane.replaceChildren(); return; }
    const shuffled = () => a.tracks.slice().sort(() => Math.random() - 0.5);
    pane.replaceChildren(
      h('div', { class: 'arthead' }, h('div', { class: 'big' }, a.name), h('div', { class: 'muted' }, [albumsOf(a) && plural(albumsOf(a), 'album'), plural(a.tracks.length, 'track')].filter(Boolean).join(' · ')),
        h('div', { class: 'cbtns' }, loves ? heart(h, loves, 'artist:' + a.key, null, 'large') : '', h('button', { class: 'btn primary', onclick: () => acts.now(a.tracks) }, '▶ Play all'), h('button', { class: 'btn', onclick: () => acts.now(shuffled()) }, 'Shuffle'),
          h('button', { class: 'btn', onclick: () => { player.enqueue(a.tracks); toast(`Queued ${plural(a.tracks.length, 'track')}`); } }, '+ Queue'), sendButton(() => a.tracks, 'btn'))),
      ...a.albums.map(al => h('div', { class: 'artalbum' }, al.album ? albumHead(al) : h('div', { class: 'big' }, 'Other tracks'), albumTracks(al))),
      a.appears.length ? h('div', { class: 'artalbum' }, h('div', { class: 'big' }, 'Appears on'), albumTracks({ key: `${a.key}\u0000appears`, album: '', artist: a.name, tracks: a.appears })) : '');
  }

  function render(q = '') {
    if (view.hidden) return;
    const list = all().filter(a => matchesArtist(a, q));
    empty.hidden = all().length > 0; view.querySelector('.split').hidden = !list.length;
    const sel = list.find(a => a.key === selKey) || list[0];
    const changed = sel?.key !== selKey; selKey = sel?.key || null;
    if (shown !== list) { shown = list; vl.setItems(list); } else vl.paint(true);
    if (changed || !pane.childElementCount || pane.dataset.ver !== version()) { pane.dataset.ver = version(); paint(sel); }
  }
  const count = () => all().filter(a => a.key).length;
  return { render, count };
}
