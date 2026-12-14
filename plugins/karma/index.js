// Rio Karma plugin (docs/plugins/SHARES.md): registers the Karma source (karma-logic.js) over the native part, which
// speaks the Karma's network protocol. Connect a docked Karma in Settings → library → Connect a server or service…
import { karma } from './karma-logic.js';

export function activate(api) {
  if (!api.native) return { status: () => 'Needs the desktop app with the Rio Karma plugin built in.' };
  const source = karma(api.native, { media: api.media?.url ? id => api.media.url(id) : null });
  const unregister = api.sources.register(source);
  // turned off: let go of any Karma at once (lock released, hung up) rather than when the connection goes idle
  return { stop: () => { unregister(); api.native.invoke('close', {}).catch(() => {}); }, status: () => 'add a Karma: Settings → library → Connect a server or service…', _test: { source } };
}
