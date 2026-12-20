// Features: what a person chooses to see and use (docs/PLUGIN-SPEC.md §0).
//   - a plugin or a core feature (CD, Record, Equalizer: src/features) is switched through `extensions` (off = not loaded: it registers nothing, adds no page, costs nothing);
//   - a page (Artists, Shows, …) is hidden or shown here, through one store key, `features.hidden`.
// Plugins start off (SAFE-BOOTLEG-005); pages start shown, because they are part of the app as it was before this list existed.
// The first-run setup (features-ui.js `openSetup`) is where a new install chooses; `chosen()` says whether that has happened.
export const AREAS = [
  { id: 'pages', name: 'Pages' },
  { id: 'sources', name: 'Music from servers, shares and players' },
  { id: 'details', name: 'Album details and library checks' },
  { id: 'capture', name: 'Rip and record' },
  { id: 'listening', name: 'Listening' },
  { id: 'remote', name: 'Remotes' },
  { id: 'other', name: 'Other' },
];

/// Pages a person may hide (the Videos button already appears only when there are videos). `view` is the nav button's data-view. Tracks, Albums, Playlists, Now playing, Devices and Settings stay:
/// a library with none of them, or no way back to this list, is not a usable app.
export const PAGES = [
  { id: 'page:artists', view: 'artists', name: 'Artists', text: 'A page of artists, with their albums and tracks.' },
  { id: 'page:renders', view: 'renders', name: 'Stem sets', text: 'Music delivered as stems plus a mix, for playing with the parts.' },
  { id: 'page:shows', view: 'shows', name: 'Shows', text: 'Live and studio recordings: setlists, sources, the story, sharing.' },
  { id: 'page:tags', view: 'tags', name: 'Tags', text: 'Find music by its tags, build playlists from them, tag many at once, find more like a song.' },
  { id: 'page:notes', view: 'notes', name: 'Notes', text: 'Ratings, notes at a moment in a song, tags and where a recording came from, in one feed.' },
  { id: 'page:history', view: 'history', name: 'History', text: 'What you have played, and when.' },
  { id: 'page:viz', view: 'viz', name: 'Visualizer', text: 'Full-window visualizers that react to the music.' },
];

/// Which area each plugin or extension is listed under. One that is not here goes under "Other".
export const AREA_OF = {
  jellyfin: 'sources', plex: 'sources', daap: 'sources', karma: 'sources', ipod: 'sources',
  musicbrainz: 'details', acoustid: 'details', checker: 'details',
  cd: 'capture', capture: 'capture',
  scrobble: 'listening', equalizer: 'listening',
  'bridge-thing': 'remote',
};

export function createFeatures({ store, extensions }) {
  const ev = new EventTarget();
  const hidden = () => new Set(store.get('features.hidden', []));
  const changed = () => ev.dispatchEvent(new Event('change'));
  return {
    addEventListener: (...a) => ev.addEventListener(...a),
    pages: () => PAGES.map(p => ({ ...p, kind: 'page', area: 'pages', on: !hidden().has(p.id) })),
    /// every plugin and extension the app found, with whether it is on and may be turned on here
    plugins: () => extensions.list.map(e => { const av = extensions.availability(e.id); return { id: e.id, kind: e.kind === 'feature' ? 'feature' : 'plugin', name: e.name || e.id, text: e.description || '', area: AREA_OF[e.id] || 'other', on: extensions.enabled(e.id), can: av.can, why: av.why, status: av.status }; }),
    /// the whole list, grouped by area in the order of AREAS; an empty area is left out
    byArea() { const all = [...this.pages(), ...this.plugins()]; return AREAS.map(a => ({ ...a, items: all.filter(f => f.area === a.id) })).filter(a => a.items.length); },
    pageShown: view => { const p = PAGES.find(x => x.view === view); return !p || !hidden().has(p.id); },
    setPage(id, on) { if (!PAGES.some(p => p.id === id)) return; const h = hidden(); on ? h.delete(id) : h.add(id); store.set('features.hidden', [...h]); changed(); },
    /// Turn a plugin on or off. On with an unconfirmed experimental notice returns { confirm: text } and does nothing, unless `confirmed`.
    async setPlugin(id, on, { confirmed = false } = {}) {
      if (on) { const warn = extensions.needsConfirm(id); if (warn && !confirmed) return { confirm: warn }; if (warn) extensions.confirm(id); }
      await extensions.setEnabled(id, on); changed(); return {};
    },
    /// has the person been through the setup (or been an existing user when it arrived)?
    chosen: () => !!store.get('features.chosen', false),
    markChosen() { store.set('features.chosen', true); },
  };
}
