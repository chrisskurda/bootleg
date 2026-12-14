// iTunes shared library plugin (DAAP; docs/plugins/SHARES.md): registers the source (daap-logic.js). Connect a share in
// Settings → library → Connect a server or service…; its music joins that library. The desktop app finds shares on this
// network (Bonjour) and plays them through its loopback proxy, which sends the validation headers old iTunes wants.
import { daap } from './daap-logic.js';

export function activate(api) {
  const source = daap((url, init) => api.net.fetch(url, init), {
    version: api.platform?.appVersion || '0',
    proxy: api.media?.proxy ? (url, headers) => api.media.proxy(url, headers) : null,
    browse: api.net?.browse ? type => api.net.browse(type) : null,
  });
  const unregister = api.sources.register(source);
  return { stop: unregister, status: () => (api.media?.proxy ? 'add a share: Settings → library → Connect a server or service…' : 'lists a share here, but only the desktop app can play it'), _test: { source } };
}
