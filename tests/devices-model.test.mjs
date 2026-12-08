import { buildPlayers, spaceParts, statusOf } from '../src/lib/devices-model.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const card = { paired: true, id: 's1', name: 'Card', volume: '/Volumes/A', total: 100, free: 40, bytes: 30, owner: { player: 'p1' }, players: [{ id: 'p1', last_seen: 50 }] };
const usb = { paired: true, id: 's2', name: 'Stick', volume: '/Volumes/B', total: 10, free: 5, bytes: 0, players: [] };
const spare = { paired: false, volume: '/Volumes/C', label: 'Camera' };
const img = { paired: false, volume: '/Volumes/D', label: 'img', volume_kind: 'image' };
const x = buildPlayers({ paired: [{ id: 'p1', name: 'Pod' }], found: [{ id: 'p1', name: 'Pod', addrs: ['10.0.0.2'] }, { id: 'p9', name: 'New', addrs: ['usb:1'] }], media: [card, usb, spare, img], known: { s1: { id: 's1' }, s7: { id: 's7', name: 'Old' } } });
t('a linked device takes the storage it owns', x.players[0].storage[0] === card && x.players[0].linked.id === 'p1');
t('storage without a device is a player of its own', x.players.length === 2 && x.players[1].name === 'Stick' && !x.players[1].linked);
t('totals add up', x.players[0].total === 100 && x.players[0].ours === 30 && x.players[0].lastSeen === 50);
t('unpaired storage is loose, disk images are not shown', x.loose.length === 1 && x.loose[0] === spare);
t('disk images show when asked', buildPlayers({ media: [img], showImages: true }).loose.length === 1);
t('devices on the network that are not paired', x.nearby.length === 1 && x.nearby[0].id === 'p9');
t('seen before and not here now', x.away.length === 1 && x.away[0].id === 's7');
t('hidden storage is left out', buildPlayers({ media: [card], hidden: () => true }).players.length === 0);
t('one storage is never two players', buildPlayers({ paired: [{ id: 'p1', name: 'A' }, { id: 'p1b', name: 'B' }], media: [{ ...card, owner: null, players: [{ id: 'p1' }, { id: 'p1b' }] }] }).players.filter(p => p.storage.length).length === 1);
const sp = spaceParts(x.players[0]);
t('space bar parts', Math.round(sp.other) === 30 && Math.round(sp.ours) === 30 && spaceParts({ total: 0 }) === null);
t('status: online linked', statusOf(x.players[0]).dot === 'ok' && statusOf(buildPlayers({ paired: [{ id: 'q', name: 'Q' }] }).players[0]).dot === 'off');
t('status: error', statusOf({ error: 'x', storage: [] }).dot === 'bad');
if (bad) { console.log(bad + ' failed'); process.exit(1); }
