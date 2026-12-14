// A small DAAP share (old iTunes "Share my library"), for the DAAP plugin's tests and the desktop self-test.
// Like iTunes 4.5–6.x it checks Client-DAAP-Validation on every request except /server-info (protocol 3: the iTunes 4.5
// hash with the request id), can ask for a password, forgets sessions, and answers ranged song requests. No CORS.
//   node tests/mock-daap.mjs <audio file> [more files…]   → prints "daap: http://127.0.0.1:<port>"
import http from 'node:http';
import fs from 'node:fs';
import { encode, validation } from '../plugins/daap/daap-logic.js';

export function startMockDaap({ name = 'Mock iTunes', apro = [3, 0], password = '', hash = true, tracks = [], playlists = [], log = [] } = {}) {
  const sessions = new Set(); let nextSid = 100;
  const send = (res, nodes, status = 200) => { const b = encode(nodes); res.writeHead(status, { 'Content-Type': 'application/x-dmap-tagged', 'Content-Length': b.length, 'DAAP-Server': 'iTunes/4.6 (mock)' }); res.end(b); };
  const mlit = t => ['mlit', [['mikd', 2], ['miid', t.iid], ['mper', t.per || '0'], ['minm', t.title], ['asar', t.artist || ''], ['asal', t.album || ''], ['asgn', t.genre || ''], ['asyr', t.year || 0], ['astn', t.track || 0], ['asdn', t.disc || 0], ['astm', t.ms || 0], ['assz', t.data?.length || 0], ['asfm', t.format || 'mp3'], ['asbr', t.bitrate || 0], ['asur', t.rating || 0], ...(t.video ? [['aeHV', 1]] : [])]];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), path = req.url; log.push({ path, id: req.headers['client-daap-request-id'] });
    if (u.pathname !== '/server-info' && hash) {
      const id = +req.headers['client-daap-request-id'] || 0, want = validation(apro[0], path, 2, id);
      if (req.headers['client-daap-validation'] !== want || req.headers['client-daap-access-index'] !== '2') { res.writeHead(403); res.end(); return; }
    }
    if (password && u.pathname !== '/server-info' && u.pathname !== '/content-codes') {
      const got = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString().split(':').slice(1).join(':');
      if (got !== password) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="daap"' }); res.end(); return; }
    }
    const sid = +u.searchParams.get('session-id');
    if (!['/server-info', '/content-codes', '/login'].includes(u.pathname) && !sessions.has(sid)) { res.writeHead(403); res.end(); return; }
    if (u.pathname === '/server-info') return send(res, [['msrv', [['mstt', 200], ['mpro', [2, 0]], ['apro', apro], ['minm', name], ['mslr', 1], ['msau', password ? 2 : 0], ['mstm', 1800], ['msdc', 1]]]]);
    if (u.pathname === '/content-codes') return send(res, [['mccr', [['mstt', 200]]]]);
    if (u.pathname === '/login') { const s = nextSid++; sessions.add(s); return send(res, [['mlog', [['mstt', 200], ['mlid', s]]]]); }
    if (u.pathname === '/logout') { sessions.delete(sid); res.writeHead(204); res.end(); return; }
    if (u.pathname === '/update') return send(res, [['mupd', [['mstt', 200], ['musr', 7]]]]);
    if (u.pathname === '/databases') return send(res, [['avdb', [['mstt', 200], ['muty', 0], ['mtco', 1], ['mrco', 1], ['mlcl', [['mlit', [['miid', 1], ['mper', '00000000000000aa'], ['minm', name], ['mimc', tracks.length], ['mctc', playlists.length + 1]]]]]]]]);
    let m;
    if ((m = /^\/databases\/1\/items$/.exec(u.pathname))) return send(res, [['adbs', [['mstt', 200], ['muty', 0], ['mtco', tracks.length], ['mrco', tracks.length], ['mlcl', tracks.map(mlit)]]]]);
    if (u.pathname === '/databases/1/containers') return send(res, [['aply', [['mstt', 200], ['muty', 0], ['mtco', playlists.length + 1], ['mrco', playlists.length + 1], ['mlcl', [['mlit', [['miid', 1], ['minm', name], ['abpl', 1], ['mimc', tracks.length]]], ...playlists.map(p => ['mlit', [['miid', p.id], ['minm', p.name], ['mimc', p.items.length]]])]]]]]);
    if ((m = /^\/databases\/1\/containers\/(\d+)\/items$/.exec(u.pathname))) { const p = playlists.find(x => x.id === +m[1]) || { items: tracks.map(t => t.iid) }; return send(res, [['apso', [['mstt', 200], ['muty', 0], ['mtco', p.items.length], ['mrco', p.items.length], ['mlcl', p.items.map((iid, i) => ['mlit', [['miid', iid], ['mcti', 1000 + i]]])]]]]); }
    if ((m = /^\/databases\/1\/items\/(\d+)\.(\w+)$/.exec(u.pathname))) {
      const t = tracks.find(x => x.iid === +m[1]); if (!t?.data) { res.writeHead(404); res.end(); return; }
      const total = t.data.length, r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const type = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac' }[t.format] || 'application/octet-stream';
      if (!r) { res.writeHead(200, { 'Content-Type': type, 'Content-Length': total, 'Accept-Ranges': 'bytes' }); res.end(t.data); return; }
      const a = r[1] ? +r[1] : total - +r[2], b = r[1] && r[2] ? Math.min(+r[2], total - 1) : total - 1;
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': b - a + 1, 'Content-Range': `bytes ${a}-${b}/${total}`, 'Accept-Ranges': 'bytes' }); res.end(t.data.subarray(a, b + 1)); return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${server.address().port}`, log, forget: () => sessions.clear(), close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2), fmt = f => f.split('.').pop().toLowerCase();
  const tracks = files.map((f, i) => ({ iid: 11 + i, per: (0xa1b2c3d4e5f60000n + BigInt(i)).toString(16), title: `Shared ${i + 1}`, artist: 'Old Mac', album: 'Shared Library', track: i + 1, ms: 5000, format: fmt(f), data: fs.readFileSync(f) }));
  const m = await startMockDaap({ name: 'Old Mac', tracks, playlists: [{ id: 5, name: 'Party Shuffle', items: tracks.map(t => t.iid).reverse() }] });
  console.log('daap: ' + m.url);
}
