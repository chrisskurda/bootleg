// Device profiles (bootleg-pod contracts/devices/device_profile.md; vendored as vendor/bootleg-devices, built into
// dist/devices.json): which profile describes a device, from what the device reports about itself (link protocol §6a).
// A profile matches when its os equals the device's (if it names one) and the device's model contains one of its model
// strings (case-insensitive); profiles without models are the generic fallbacks and match last.
export function matchProfile(profiles, info) {
  const os = String(info?.os || '').toLowerCase(), model = String(info?.model || '').toLowerCase();
  const fits = p => !p.match?.os || p.match.os === os;
  return profiles.find(p => fits(p) && (p.match?.model || []).some(m => model.includes(String(m).toLowerCase())))
    || profiles.find(p => fits(p) && !(p.match?.model || []).length) || null;
}
export const SUPPORT_LABEL = { supported: 'Supported', experimental: 'Experimental', untested: 'Untested' };
let cache = null;
export const loadProfiles = async () => (cache ||= fetch('/devices.json').then(r => r.json()).then(j => j.profiles || []).catch(() => []));
