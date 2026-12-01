import { playerName, ownerName, belongsTo, placement, placeKey, placementText } from '../src/lib/owners.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

const names = { 'pod-pi': 'RaspberryPiZero', 'pod-hpp': 'HPP-L55B' };
const pi = { id: 'pod-pi', name: 'bootleg-pod', last_seen: 100 }, hpp = { id: 'pod-hpp', name: 'bootleg-pod', last_seen: 200 };
const base = { paired: true, id: 'm1', name: 'MUSIC', rev11: true, carrier: { id: 'pod-hpp', name: 'HPP-L55B' } };

t('a record named only "bootleg-pod" takes the paired device\'s name', playerName(pi, names) === 'RaspberryPiZero');
t('…or its id when the device is not paired here', playerName(pi, {}) === 'pod-pi');
t('owner name: [owner] first', ownerName({ owner: { player: 'pod-pi', name: 'Pi' } }, {}) === 'Pi');
t('owner name: without one, the newest record', ownerName({ players: [pi, hpp] }, names) === 'HPP-L55B');

// the card from the Pi Zero, now in the HPP, no owner recorded (the case of 2026-12-01)
const unowned = { ...base, role: 'unowned', owner: null, players: [pi, hpp] };
const q = placement(unowned, { names });
t('unowned storage in a device: asked', !!q);
t('the device it came from leads, the carrier is not "previous"', q.previous.length === 1 && q.previous[0].name === 'RaspberryPiZero');
const move = q.choices.find(c => c.kind === 'move');
t('move: the carrier owns it, the previous device\'s record comes off', move.send.player === 'pod-hpp' && move.send.name === 'HPP-L55B' && move.send.drop.join() === 'pod-pi');
const carryPi = q.choices.find(c => c.send?.player === 'pod-pi');
t('carry for the device it came from: owner is that device, nothing dropped', !!carryPi && carryPi.send.drop.length === 0 && carryPi.label.includes('RaspberryPiZero'));
const other = q.choices.find(c => c.askName);
t('carry for a player without bootleg: needs a name, no player id', !!other && other.send.player === null);
t('the sentence names where it came from and where it is', placementText(unowned, q).includes('last in RaspberryPiZero') && placementText(unowned, q).includes('HPP-L55B'));

// owned by the Pi, carried by the HPP
const guest = { ...base, role: 'guest', owner: { player: 'pod-pi', name: 'RaspberryPiZero' }, players: [pi] };
const g = placement(guest, { names });
t('guest: asked, move drops the owner\'s record', g.choices[0].send.drop.join() === 'pod-pi');
t('guest: carrying changes nothing on the device', g.choices[1].kind === 'carry' && g.choices[1].send === null);
t('guest answered "carrying" for this carrier: not asked again', placement(guest, { names, carrying: { m1: 'pod-hpp' } }) === null);
t('…but asked again in another carrier', !!placement({ ...guest, carrier: { id: 'pod-razr', name: 'razr' } }, { names, carrying: { m1: 'pod-hpp' } }));
t('"Not now" holds for the session, per storage and carrier', placement(guest, { names, notNow: new Set([placeKey(guest)]) }) === null);

// a hifi's stick, set up before 1.1: no records, kind not a pod's
const stick = { ...base, role: 'unowned', owner: null, players: [], name: 'Hifi stick' };
const s = placement(stick, { names });
t('no previous device: move, or carry for a named player', s.previous.length === 0 && s.choices.length === 2 && s.choices[1].askName);

t('nothing asked: the carrier owns it', placement({ ...guest, role: 'owner' }) === null);
t('nothing asked: a 1.0 device (can\'t change owners)', placement({ ...guest, rev11: false }) === null);
t('nothing asked: storage in this computer', placement({ ...guest, carrier: null }) === null);
t('nothing asked: not paired', placement({ ...guest, paired: false }) === null);

t('belongs to its owner only', belongsTo(guest, 'pod-pi') && !belongsTo(guest, 'pod-hpp'));
t('without an owner, to every device that used it', belongsTo(unowned, 'pod-pi') && belongsTo(unowned, 'pod-hpp'));

if (bad) { console.log(`${bad} failed`); process.exit(1); } else console.log('owners: all pass');
