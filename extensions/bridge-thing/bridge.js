// The protocol lives in the app (src/lib/remote-bridge.js), shared with remote control of paired devices; this extension
// uses it for the Car Thing app only.
export { Bridge, BRIDGE_URL, packBands, packWave } from '/lib/remote-bridge.js';
