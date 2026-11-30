// Where a server connection can be reached. A server at a home address (a private IP, a .local or .lan name, one word
// like "nas") usually answers only on the home network, or over a VPN into it; checking it from anywhere else only fails,
// again and again. A connection is either reachable `anywhere` or only on its `home` networks, which bootleg learns: each
// time a check succeeds it remembers the network the computer was on (so a VPN that reaches the server counts too).
// Away from them, the connection is not checked at all; tracks kept offline still play.
//
// `here` is the computer's networks now: [{ addr: '192.168.1.20', prefix: 24 }] (net_here in src-tauri/src/main.rs).
// A connection keeps `reach: 'anywhere' | 'home'` and `nets: ['192.168.1.0/24', …]`.

const ip4 = s => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s || ''); if (!m) return null; const p = m.slice(1).map(Number); return p.every(x => x <= 255) ? ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3] : null; };
const mask = prefix => prefix <= 0 ? 0 : (0xffffffff << (32 - Math.min(32, prefix))) >>> 0;
const dotted = n => [24, 16, 8, 0].map(s => (n >>> s) & 255).join('.');

/** The host of a server address ("http://192.168.1.26:8766/x" → "192.168.1.26"); '' when it isn't one. */
export function hostOf(url) { try { return new URL(/^[a-z]+:\/\//i.test(url) ? url : 'http://' + url).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return ''; } }

/** A host only reachable on a local network, as far as its name says: private and shared IPv4 ranges (10/8, 172.16/12,
 *  192.168/16, 100.64/10 as VPNs like Tailscale use), link-local, IPv6 unique-local and link-local, local-only names
 *  (.local, .lan, .home, .internal, .home.arpa) and one-word names. Not this computer itself (127.x, ::1, localhost): a
 *  server there is reachable wherever the computer is. */
export function isLocalHost(host) {
  const n = ip4(host);
  if (n != null) return (n >>> 24) === 10 || (n >>> 20) === 0xac1 || (n >>> 16) === 0xc0a8 || (n >>> 22) === 0x191 || (n >>> 16) === 0xa9fe;
  if (host.includes(':')) return /^(fc|fd|fe8|fe9|fea|feb)/i.test(host);
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  return !host.includes('.') || /\.(local|lan|home|internal|home\.arpa|localdomain)$/.test(host);
}

/** What to suggest when a connection is set up: home for a local-looking address, else anywhere. */
export const suggestReach = url => { const h = hostOf(url); return h && isLocalHost(h) ? 'home' : 'anywhere'; };

/** A connection's reach: as set, else as its address suggests (connections made before this existed). */
export const reachOf = conn => conn?.reach || suggestReach(conn?.config?.url || '');

/** The network ("192.168.1.0/24") of an address of this computer. */
export const netOf = ({ addr, prefix }) => { const n = ip4(addr); return n == null ? null : `${dotted((n & mask(prefix)) >>> 0)}/${prefix}`; };
const inNet = (addr, net) => { const [base, p] = net.split('/'), a = ip4(addr), b = ip4(base); return a != null && b != null && ((a & mask(+p)) >>> 0) === ((b & mask(+p)) >>> 0); };
/** This computer's networks worth remembering: not loopback, not link-local (169.254: no network at all). */
const usable = here => (here || []).filter(x => { const n = ip4(x.addr); return n != null && (n >>> 24) !== 127 && (n >>> 16) !== 0xa9fe && x.prefix > 0 && x.prefix <= 32; });

/** Whether to check `conn` now: always for `anywhere`; for `home`, when the computer is on one of its networks, or when
 *  none is known yet (it hasn't worked from anywhere: try, and learn). `here` null (not known: the web build) → check. */
export function shouldCheck(conn, here) {
  if (reachOf(conn) !== 'home' || here == null) return true;
  const nets = conn.nets || [];
  return !nets.length || usable(here).some(x => nets.some(n => inNet(x.addr, n)));
}

/** After a successful check: the connection's networks with the ones it just worked on. If the server's own address is
 *  in one of this computer's networks, that one; else (a name, or a VPN that routes to it) every network the computer is
 *  on now. Returns the list unchanged when there is nothing new. */
export function learnNets(conn, here) {
  const have = conn.nets || [], host = hostOf(conn.config?.url || ''), mine = usable(here);
  const direct = ip4(host) != null ? mine.filter(x => inNet(host, netOf(x))) : [];
  const add = (direct.length ? direct : mine).map(netOf).filter(n => n && !have.includes(n));
  return add.length ? [...have, ...add] : have;
}
