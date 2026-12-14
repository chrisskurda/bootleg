// "Find on this network" on the connect form (src/app.js): for a source plugin with `discover()` (an iTunes share over
// Bonjour, a Rio Karma over SSDP), a button that lists what it finds; picking one fills the form with its values.
export function findRow({ h, plugin, fill }) {
  if (!plugin?.discover) return '';
  const out = h('div', { class: 'cfound small', role: 'status' });
  const b = h('button', { class: 'link', type: 'button', onclick: async () => {
    b.disabled = true; out.textContent = 'Looking on this network…';
    try {
      const found = await plugin.discover();
      out.replaceChildren(...(found.length ? found.map(f => h('button', { class: 'btn', type: 'button', title: f.detail || '', onclick: () => fill(f.values) }, f.label))
        : [h('span', { class: 'muted' }, 'Nothing found on this network. Give its address instead.')]));
    } catch (e) { out.textContent = `Could not look: ${e.message || e}`; }
    b.disabled = false;
  } }, 'Find on this network');
  return h('div', { class: 'cfind' }, b, out);
}
