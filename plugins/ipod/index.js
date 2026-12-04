// iPod plugin (docs/plugins/IPOD.md): the iPod page. It finds iPods among the mounted volumes (or takes a folder holding
// a copy of one), shows what an import would bring, and runs the import as a job in the native part. Copied files enter
// the library with their rating, play counts and provenance. Importing never writes to the iPod (SAFE-BOOTLEG-017).
import { alreadyInLibrary, annotationsFor, summarize, errorText, sourceId } from './ipod-logic.js';

export function activate(api) {
  if (!api.native) return { status: () => 'Needs the desktop app with the iPod plugin built in.' };
  const setting = (key, fallback) => api.settings.get(key, fallback), remember = (key, value) => api.settings.set(key, value);
  const state = { found: [], root: setting('root', ''), scan: null, inLibrary: new Set(), status: 'idle', job: null, progress: null, result: null };
  let view = null;

  const el = (tag, attrs = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
    return node;
  };
  const skipExisting = () => setting('skipExisting', true);
  const label = () => state.found.find(f => f.root === state.root)?.label || state.root.split(/[\\/]/).filter(Boolean).pop() || 'iPod';

  async function findIpods() {
    try {
      const volumes = api.devices ? await api.devices.volumes() : [];
      const found = await api.native.invoke('find', { volumes: volumes.map(v => v.volume) });
      state.found = found.map(f => ({ ...f, label: volumes.find(v => v.volume === f.root)?.label || f.root }));
    } catch (error) {
      state.found = [];
      state.status = errorText(error);
    }
    paint();
  }

  async function open(root) {
    if (state.job) return;
    state.root = root; remember('root', root);
    state.scan = null; state.result = null; state.status = 'Reading the iPod…'; paint();
    try {
      state.scan = await api.native.invoke('scan', { root });
      state.inLibrary = alreadyInLibrary(state.scan.database.tracks, api.library.tracks);
      state.status = 'idle';
    } catch (error) {
      state.status = errorText(error);
    }
    paint();
  }

  async function chooseFolder() {
    const folder = await api.dialog.folder({ title: 'Choose an iPod, or a folder holding a copy of one' });
    if (folder) await open(folder);
  }

  async function runImport() {
    let destination = setting('dest', '') || api.library.roots?.()[0] || '';
    if (!destination) {
      destination = await api.dialog.folder({ title: 'Where should the music go?' });
      if (!destination) return;
      remember('dest', destination);
    }
    const scan = state.scan, byId = new Map(scan.database.tracks.map(t => [t.id, t]));
    const copied = [], failed = [];
    const request = { root: state.root, destination, template: setting('template', ''), skipTrackIds: skipExisting() ? [...state.inLibrary] : [] };
    state.result = null; state.progress = { fraction: 0, text: '' }; state.status = 'importing'; paint();
    state.job = api.native.job('import', { request }, event => {
      if (event.type === 'progress') { state.progress = { fraction: event.fraction, text: event.text }; paintProgress(); }
      if (event.type === 'event' && event.data.path) copied.push({ path: event.data.path, track: byId.get(event.data.trackId) });
      if (event.type === 'event' && event.data.error) failed.push({ track: byId.get(event.data.trackId), error: event.data.error });
    });
    let summary = null, stopped = '';
    try { summary = await state.job.done; } catch (error) { stopped = error.cancelled ? 'Cancelled.' : `The import stopped: ${errorText(error)}`; }
    state.job = null;
    // Whatever was copied goes into the library, after a cancel or a stop too.
    if (copied.length) {
      state.status = 'Adding to the library…'; paint();
      const context = { source: sourceId(scan), label: label(), model: scan.sysinfo?.ModelNumStr || '', importedAt: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
      const trackOf = new Map(copied.map(c => [c.path, c.track]));
      try { await api.library.import(copied.map(c => c.path), path => annotationsFor(trackOf.get(path), context)); }
      catch (error) { stopped = `${stopped} Adding to the library failed: ${errorText(error)}`.trim(); }
    }
    state.result = { summary, copied: copied.length, failed, stopped };
    state.status = 'idle';
    api.toast(stopped || `Copied ${copied.length} track${copied.length === 1 ? '' : 's'} from the iPod.`, !!stopped || failed.length > 0);
    paint();
  }

  function paintProgress() {
    const bar = view?.querySelector('progress'), text = view?.querySelector('.ipod-progress-text');
    if (bar) bar.value = state.progress?.fraction || 0;
    if (text) text.textContent = state.progress?.text || '';
  }

  function resultPanel() {
    const r = state.result;
    if (!r) return null;
    const s = r.summary;
    return el('div', { class: 'ipod-result' },
      el('p', {}, `Copied ${r.copied} track${r.copied === 1 ? '' : 's'}.`, r.failed.length ? ` ${r.failed.length} couldn't be copied.` : ''),
      s?.deviceStopped ? el('p', { class: 'warn' }, `The iPod stopped answering, so ${s.notAttempted} track${s.notAttempted === 1 ? ' was' : 's were'} not tried. Plug it in again and import once more: tracks already copied are skipped.`) : null,
      r.stopped ? el('p', { class: 'warn' }, r.stopped) : null,
      r.failed.length ? el('ul', {}, r.failed.slice(0, 50).map(f => el('li', {}, `${f.track?.artist || ''} – ${f.track?.title || f.track?.id}: ${errorText(f.error)}`))) : null);
  }

  function summaryPanel() {
    if (!state.scan) return null;
    const c = summarize(state.scan, state.inLibrary, skipExisting());
    const line = (n, text) => (n ? el('li', {}, `${n} ${text}`) : null);
    return el('div', { class: 'ipod-summary' },
      el('p', {}, `${c.total} tracks on this iPod; ${c.rated} rated, ${c.played} played at least once.`),
      el('ul', {},
        line(c.toCopy, 'will be copied'),
        line(c.inLibrary, 'are already in your library (same artist, album, title and length)'),
        line(c.protected, "are copy-protected (bought with Apple's protection, or Audible) and can't be copied"),
        line(c.video, 'are videos, which are left on the iPod'),
        line(c.missing, "have no file on the iPod")),
      el('label', {}, el('input', { type: 'checkbox', checked: skipExisting(), onchange: e => { remember('skipExisting', e.target.checked); paint(); } }), ' Skip tracks already in my library'),
      el('p', { class: 'ipod-dest' }, `Into: ${setting('dest', '') || api.library.roots?.()[0] || '(you will be asked)'} `,
        el('button', { onclick: async () => { const d = await api.dialog.folder({ title: 'Where should the music go?' }); if (d) { remember('dest', d); paint(); } } }, 'Change…')),
      el('button', { class: 'primary', disabled: !!state.job || c.toCopy === 0, onclick: runImport }, `Import ${c.toCopy} track${c.toCopy === 1 ? '' : 's'}`));
  }

  function paint() {
    if (!view) return;
    const busy = state.status !== 'idle' && state.status !== 'importing';
    view.replaceChildren(
      el('h2', {}, 'iPod'),
      el('p', { class: 'ipod-note' }, 'Copies the music from a click-wheel iPod into your library. Nothing on the iPod is changed.'),
      el('div', { class: 'ipod-pick' },
        state.found.map(f => el('button', { class: f.root === state.root ? 'on' : '', disabled: !!state.job, onclick: () => (f.kind === 'ipod' ? open(f.root) : (state.status = errorText({ code: f.kind }), paint())) }, f.label)),
        el('button', { disabled: !!state.job, onclick: chooseFolder }, 'Choose a folder…'),
        el('button', { disabled: !!state.job, onclick: findIpods }, 'Look again')),
      !state.found.length ? el('p', {}, 'No iPod found among the connected drives. Plug one in, or choose a folder holding a copy.') : null,
      busy ? el('p', { class: 'ipod-status' }, state.status) : null,
      state.status === 'importing' ? el('div', {}, el('progress', { max: 1, value: state.progress?.fraction || 0 }), el('span', { class: 'ipod-progress-text' }, state.progress?.text || ''), el('button', { onclick: () => state.job?.cancel() }, 'Cancel')) : null,
      state.status === 'idle' ? summaryPanel() : null,
      resultPanel());
  }

  const removeView = api.ui.addView({
    id: 'ipod',
    title: 'iPod',
    mount(section) {
      view = el('div', { class: 'ipod-page' });
      section.append(view);
      paint();
      // Reopen the last iPod only if it is plugged in now; a folder copy waits to be chosen again.
      findIpods().then(() => { if (!state.scan && state.found.some(f => f.root === state.root && f.kind === 'ipod')) open(state.root); });
      return () => { view = null; };
    },
  });

  return {
    stop() { state.job?.cancel(); removeView?.(); },
    status: () => (state.job ? 'Importing…' : state.scan ? `${state.scan.database.tracks.length} tracks on ${label()}` : 'idle'),
    _test: { open, runImport, state },
  };
}
