// Device profiles: the vendored profiles are well formed and a reported device finds its profile (or a generic one).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { matchProfile } from '../src/lib/device-profiles.js';
let bad = 0; const t = (n, ok, note = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${note && !ok ? '   ' + note : ''}`); if (!ok) bad++; };
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../vendor/bootleg-devices/profiles');
const profiles = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
t('profiles are format 1, with an id, a support level and sourced notes', profiles.length >= 5 && profiles.every(p => p.format === 'bootleg-device-profile' && p.version === 1 && p.id && ['supported', 'experimental', 'untested'].includes(p.support) && (p.notes || []).every(n => n.text && n.source)));
t('nothing is "supported" without a dated run (none yet)', profiles.every(p => p.support !== 'supported'));
t('the GammaOS handheld', matchProfile(profiles, { os: 'android', model: 'GammaOS Full' })?.id === 'gammaos-mangmi-air-x');
t('the Fire tablet', matchProfile(profiles, { os: 'android', model: 'KFTUWI' })?.id === 'fire-tablet');
t('an unknown Android device: the generic profile', matchProfile(profiles, { os: 'android', model: 'Pixel 9' })?.id === 'generic-android');
t('the R36S under Linux, not Android', matchProfile(profiles, { os: 'linux', model: 'R36S' })?.id === 'r36s-knulli' && matchProfile(profiles, { os: 'android', model: 'R36S' })?.id === 'generic-android');
t('nothing reported: no profile', matchProfile(profiles, {}) === null || matchProfile(profiles, {}).match?.os === undefined);
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0);
