// Device profiles: the vendored profiles are well formed and a reported device finds its profile (or a generic one).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { matchProfile, storageTypes, syncPatch } from '../src/lib/device-profiles.js';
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
t('the razr', matchProfile(profiles, { os: 'android', model: 'motorola razr plus 2023' })?.id === 'motorola-razr');
// the format's own cases (profile_cases.json, from bootleg-pod): made-up profiles for each rule of §3, and the shipped ones
{ const cases = JSON.parse(fs.readFileSync(path.join(dir, '../profile_cases.json'), 'utf8'));
  for (const c of cases.rules.cases) t(`rule: ${c.why}`, (matchProfile(cases.rules.profiles, c.report)?.id ?? null) === c.expect, `${JSON.stringify(c.report)} gave ${matchProfile(cases.rules.profiles, c.report)?.id}`);
  for (const c of cases.shipped) t(`shipped: ${JSON.stringify(c.report)} is ${c.expect}`, (matchProfile(profiles, c.report)?.id ?? null) === c.expect, `gave ${matchProfile(profiles, c.report)?.id}`); }
const types = storageTypes(profiles), MODES = ['add', 'mirror', 'fill'], TO = ['', 'mp3-v0', 'mp3-v2', 'mp3-320', 'mp3-256', 'mp3-192', 'mp3-128'];
t('storage-only types: Generic, Speaker, Car stereo', ['storage-generic', 'storage-speaker', 'storage-car'].every(id => types.some(p => p.id === id)));
t('a storage-only type never matches a reported device', [{}, { os: 'android', model: 'x' }, { os: 'linux' }, { model: 'speaker' }].every(i => !matchProfile(profiles, i)?.match?.storage));
t('every sync block is valid', profiles.filter(p => p.sync).every(p => { const s = p.sync; return (!s.codecs || (Array.isArray(s.codecs) && s.codecs.length)) && (!s.mode || MODES.includes(s.mode)) && (s.transcode_to === undefined || TO.includes(s.transcode_to)) && (!s.playlist || ['m3u', 'm3u8'].includes(s.playlist)) && Object.keys(s).every(k => ['codecs', 'transcode_to', 'mode', 'root', 'stems', 'ascii', 'playlist', 'max_component'].includes(k)); }));
{ const sp = syncPatch(types.find(p => p.id === 'storage-speaker'));
  t('the speaker: always MP3, mirror, no stems, plain names', sp.kind === 'storage-speaker' && sp.codecs.join() === 'mp3' && sp.transcode_to === 'mp3-v0' && sp.mode === 'mirror' && sp.stems === false && sp.ascii === true, JSON.stringify(sp)); }
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0);
