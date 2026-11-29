// FUEL — connectivity signal (v71 offline mode). The banner and the
// reconnect-flush wiring live in app.js; this is the tiny shared bit the
// other modules import to know whether the network is up.
export const isOnline = () => navigator.onLine;
export const isOffline = () => !navigator.onLine;
