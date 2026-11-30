import { Libraries } from '../src/lib/libraries.js';
import { hostOf, isLocalHost, suggestReach, reachOf, netOf, shouldCheck, learnNets } from '../src/lib/reach.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note ? '   ' + note : ''}`); if (!ok) bad++; };

t('host of an address', hostOf('http://192.168.1.26:8766/api') === '192.168.1.26' && hostOf('https://Music.Example.com') === 'music.example.com' && hostOf('nas:4533') === 'nas' && hostOf('') === '');
t('private, shared and link-local addresses are local', ['10.0.0.5', '172.16.4.1', '172.31.255.1', '192.168.1.26', '100.101.102.103', '169.254.3.3', 'fd12::1', 'fe80::1'].every(isLocalHost));
t('public addresses are not', !['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', 'music.example.com'].some(isLocalHost));
t('this computer itself is reachable anywhere', !['127.0.0.1', '::1', 'localhost'].some(isLocalHost) && suggestReach('http://127.0.0.1:4533') === 'anywhere' && suggestReach('http://localhost:8766') === 'anywhere');
t('local names: .local, .lan, .home.arpa, one word', ['nas.local', 'music.lan', 'box.home.arpa', 'nas'].every(isLocalHost));
t('suggested reach: home for a home address, anywhere for the internet', suggestReach('http://192.168.1.26:8766') === 'home' && suggestReach('https://demo.navidrome.org') === 'anywhere' && suggestReach('nas:4533') === 'home');
t('a connection made before this is read by its address', reachOf({ config: { url: 'http://192.168.1.26:8766' } }) === 'home' && reachOf({ reach: 'anywhere', config: { url: 'http://10.0.0.1' } }) === 'anywhere');
t('network of an address', netOf({ addr: '192.168.1.20', prefix: 24 }) === '192.168.1.0/24' && netOf({ addr: '10.60.0.84', prefix: 16 }) === '10.60.0.0/16');

const home = [{ addr: '192.168.1.20', prefix: 24 }], office = [{ addr: '10.32.82.65', prefix: 22 }], vpn = [{ addr: '10.32.82.65', prefix: 22 }, { addr: '100.90.1.7', prefix: 32 }];
const stem = { reach: 'home', config: { url: 'http://192.168.1.26:8766' } };
// first success at home: it learns exactly the network the server is on
const n1 = learnNets(stem, [...home, { addr: '127.0.0.1', prefix: 8 }, { addr: '169.254.1.1', prefix: 16 }]);
t('learns the server\'s own network, not loopback or link-local', JSON.stringify(n1) === '["192.168.1.0/24"]', JSON.stringify(n1));
const s1 = { ...stem, nets: n1 };
t('at home: checked', shouldCheck(s1, home));
t('away (another network): not checked', !shouldCheck(s1, office));
t('nothing learned yet: checked (it may work here)', shouldCheck(stem, office));
t('anywhere: always checked', shouldCheck({ reach: 'anywhere', nets: ['192.168.1.0/24'], config: {} }, office));
t('network not known (web build): checked', shouldCheck(s1, null));
// it worked over a VPN that routes to home: that network counts from then on
const n2 = learnNets(s1, vpn);
t('a success elsewhere (a VPN) is learned too', n2.includes('192.168.1.0/24') && n2.includes('100.90.1.7/32') && n2.includes('10.32.80.0/22') && n2.length === 3, JSON.stringify(n2));
t('then checked there', shouldCheck({ ...s1, nets: n2 }, vpn));
t('nothing new: same list', learnNets(s1, home) === s1.nets);
// a home server by name: the networks the computer was on
t('a name: learns the networks the computer is on', JSON.stringify(learnNets({ reach: 'home', config: { url: 'http://nas.local:4533' } }, home)) === '["192.168.1.0/24"]');

// a connection keeps its reach and networks with the library; nothing else of it can be changed that way
{
  const mem = {}, store = { get: (k, d) => k in mem ? JSON.parse(mem[k]) : d, set: (k, v) => { mem[k] = JSON.stringify(v); } };
  const libs = new Libraries(store); libs.addConnection(libs.target().id, { id: 'c1', plugin: 'stemserver', title: 'Stems', config: { url: 'http://192.168.1.26:8766' } });
  libs.updateConnection('c1', { reach: 'home', nets: ['192.168.1.0/24'], config: { url: 'http://evil' }, id: 'x' });
  const again = new Libraries(store).connection('c1');
  t('reach and networks are saved with the library, and only they', again?.reach === 'home' && again.nets[0] === '192.168.1.0/24' && again.config.url === 'http://192.168.1.26:8766' && again.id === 'c1', JSON.stringify(again));
}

if (bad) { console.log(`\n${bad} failed`); process.exit(1); } else console.log('\nall reach tests passed');
