// The link to bootleg-pod players (src-tauri/src/link.rs; spec: contracts/link_protocol.md in bootleg-pod), as the page
// sees it: find players on the network, pair one (the page shows the code; the user presses A on the player), and
// LinkSocket, which looks like a WebSocket to the Car Thing bridge (extensions/bridge-thing/bridge.js) so the same
// protocol code drives a Car Thing over its local app and a handheld over the encrypted link.
const T = () => window.__TAURI__;
export const linkAvailable = () => !!T()?.core?.invoke;

export const browsePlayers = (secs = 4) => T().core.invoke('link_browse', { secs });
export const pairedPlayers = () => T().core.invoke('link_peers');
export const forgetPlayer = id => T().core.invoke('link_forget', { id });
// onCode({ code, name }) fires when the player shows a pairing code; resolves to the player's name once it said yes
export function pairPlayer(addr, onCode) {
  const ch = new (T().core.Channel)(); ch.onmessage = m => onCode?.(m);
  return T().core.invoke('link_pair', { addr, onCode: ch });
}

export class LinkSocket {
  constructor(id) {
    this.id = id; this.readyState = 0; this.handle = null; this.onopen = this.onmessage = this.onclose = this.onerror = null;
    const ch = new (T().core.Channel)();
    ch.onmessage = ev => {
      if (this.readyState === 3) return;      // closed by the page: a late "open" must not bring the session back
      if (ev.kind === 'open') { this.readyState = 1; this.onopen?.(); }
      else if (ev.kind === 'message') this.onmessage?.({ data: ev.data });
      else if (ev.kind === 'close') this._closed(ev.reason);
    };
    T().core.invoke('link_open', { id, onEvent: ch }).then(h => { this.handle = h; if (this.readyState === 3) this.close(); }, e => { this.onerror?.(e); this._closed(String(e?.message || e)); });
  }
  _closed(reason) { if (this.readyState === 3) return; this.readyState = 3; this.reason = reason; this.onclose?.({ reason }); }
  send(s) { if (this.handle != null) T().core.invoke('link_send', { handle: this.handle, msg: s }).catch(() => {}); }
  close() { if (this.handle != null) T().core.invoke('link_close', { handle: this.handle }).catch(() => {}); this._closed('closed'); }
}
