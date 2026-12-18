// The Features list (Settings) and the first-run setup. The rows for plugins come from the app (`pluginRows`, which carries the
// plugin's own settings fields); pages are plain switches. Logic: features.js.

/// Settings → Features: every area with its rows. `pluginRows(id)` → the settings rows of one plugin (switch, status, fields).
export function featureRows({ h, features, pluginRows, repaint }) {
  const out = [h('div', { class: 'muted small', style: 'margin:0 0 6px' }, 'Turn off what you don’t use. A plugin that is off isn’t loaded at all: it adds nothing to the app and does nothing in the background.')];
  for (const a of features.byArea()) {
    out.push(h('h4', { class: 'farea' }, a.name));
    for (const f of a.items) {
      if (f.kind === 'page') out.push(h('label', { class: 'srow' }, h('span', {}, h('b', {}, f.name), h('small', {}, f.text)),
        h('input', { type: 'checkbox', checked: f.on, 'aria-label': `Show ${f.name}`, onchange: e => { features.setPage(f.id, e.target.checked); repaint?.(); } })));
      else out.push(...pluginRows(f.id));
    }
  }
  return out;
}

/// The first-run setup: what to turn on, said before anything is. Resolves when the person is done (or skips). Plugins start
/// unchecked; ticking an experimental one is the confirmation, and its notice is on the row where they tick it.
export function openSetup({ h, features, extensions }) {
  return new Promise(resolve => {
    const dlg = h('dialog', { class: 'tagdlg permdlg setupdlg', 'aria-label': 'Set up bootleg' }), picks = new Map();
    const body = [h('h3', {}, 'Set up bootleg'),
      h('p', {}, 'Choose what you want. Everything optional is off until you turn it on, and you can change any of this later in ', h('b', {}, 'Settings → Features'), '.')];
    for (const a of features.byArea()) {
      body.push(h('h4', { class: 'farea' }, a.name));
      for (const f of a.items) {
        const box = h('input', { type: 'checkbox', checked: f.on, disabled: f.kind !== 'page' && !f.can, 'aria-label': f.name, onchange: e => picks.set(f.id, e.target.checked) });
        const warn = f.kind !== 'page' && f.can ? extensions.needsConfirm(f.id) : '';
        body.push(h('label', { class: 'srow' + (f.kind !== 'page' && !f.can ? ' dim' : '') }, h('span', {}, h('b', {}, f.name), h('small', {}, f.text), f.why ? h('small', { class: 'muted' }, f.why) : '', warn ? h('small', { class: 'err' }, warn) : ''), box));
      }
    }
    const done = async apply => {
      if (apply) for (const [id, on] of picks) { const f = features.byArea().flatMap(a => a.items).find(x => x.id === id); if (!f) continue; if (f.kind === 'page') features.setPage(id, on); else await features.setPlugin(id, on, { confirmed: true }); }
      features.markChosen(); dlg.close(); dlg.remove(); resolve(apply);
    };
    dlg.append(h('form', { method: 'dialog' }, ...body, h('div', { class: 'dlgacts' },
      h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'Skip: leave everything off'),
      h('button', { class: 'btn primary', type: 'button', id: 'setupDone', onclick: () => done(true) }, 'Done'))));
    dlg.addEventListener('cancel', ev => { ev.preventDefault(); done(false); });
    document.body.append(dlg); dlg.showModal(); dlg.querySelector('#setupDone')?.focus();
  });
}
