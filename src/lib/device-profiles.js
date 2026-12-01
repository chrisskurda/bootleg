// Device profiles (bootleg-pod contracts/devices/device_profile.md; vendored as vendor/bootleg-devices, built into
// dist/devices.json): which profile describes a device, from what the device reports about itself (link protocol §6a).
// A profile matches when its os equals the device's (if it names one) and the device's model contains one of its model
// strings (case-insensitive); profiles without models are the generic fallbacks and match last.
export function matchProfile(profiles, info) {
  const os = String(info?.os || '').toLowerCase(), model = String(info?.model || '').toLowerCase();
  // storage-only types (match.storage) are chosen by the user, never matched against a report
  const fits = p => !p.match?.storage && (!p.match?.os || p.match.os === os);
  // device profile format 1, §3: the longest model string the report contains wins, then the smaller id; else the
  // profile for the system (no model), smaller id first. Never the order of the files.
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const longest = p => model ? Math.max(0, ...(p.match?.model || []).filter(m => model.includes(String(m).toLowerCase())).map(m => String(m).length)) : 0;
  const hit = profiles.filter(p => fits(p) && longest(p) > 0).sort((a, b) => longest(b) - longest(a) || byId(a, b))[0];
  return hit || profiles.filter(p => fits(p) && !(p.match?.model || []).length).sort(byId)[0] || null;
}
/** The types a user can give storage-only players (a speaker, a car stereo), in file order */
export const storageTypes = profiles => profiles.filter(p => p.match?.storage);
const SYNC_KEYS = ['codecs', 'transcode_to', 'mode', 'root', 'stems', 'ascii', 'playlist', 'max_component'];
/** A type's sync block as Devices-page settings (device_settings keys), plus the type itself as `kind` */
export const syncPatch = p => ({ kind: p.id, ...Object.fromEntries(Object.entries(p.sync || {}).filter(([k]) => SYNC_KEYS.includes(k))) });
export const SUPPORT_LABEL = { supported: 'Supported', experimental: 'Experimental', untested: 'Untested' };
let cache = null;
export const loadProfiles = async () => (cache ||= fetch('/devices.json').then(r => r.json()).then(j => j.profiles || []).catch(() => []));
