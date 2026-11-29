// FUEL — offline boot helpers. The app must open with no signal: the signed-in
// profile is cached per device and the unlock PIN is verified against a salted
// PBKDF2 hash stored locally (the PIN never leaves the device either way — the
// server only ever sees it inside its own scrypt check).
//
// Everything here is guarded so blocked/corrupted localStorage can never break
// boot (iOS "Block All Cookies" makes setItem throw).
const USER_CACHE_KEY = 'fuel-user-cache';
const PIN_CACHE_PREFIX = 'fuel-pin::';
const PIN_ITERATIONS = 100000;

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ── PIN hash (WebCrypto PBKDF2-SHA-256) ── */
async function derivePinKey(pin, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    true, // extractable — we store the raw derived bytes as the verifier
    ['encrypt', 'decrypt'],
  );
}

export async function pinRecord(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derivePinKey(pin, salt, PIN_ITERATIONS);
  const raw = await crypto.subtle.exportKey('raw', key);
  return { s: b64(salt), h: b64(raw), i: PIN_ITERATIONS };
}

export async function pinMatches(pin, rec) {
  if (!rec || !rec.s || !rec.h) return false;
  try {
    const key = await derivePinKey(pin, unb64(rec.s), rec.i || PIN_ITERATIONS);
    const raw = await crypto.subtle.exportKey('raw', key);
    const mine = b64(raw);
    const theirs = String(rec.h);
    if (mine.length !== theirs.length) return false;
    let diff = 0;
    for (let i = 0; i < mine.length; i++) diff |= mine.charCodeAt(i) ^ theirs.charCodeAt(i);
    return diff === 0;
  } catch {
    return false;
  }
}

/* ── network error detection ── */
export function isNetworkError(e) {
  return e instanceof TypeError;
}

/* ── device caches (session + PIN) ── */
function lsGet(k) {
  try { return localStorage.getItem(k); } catch { return null; }
}
function lsSet(k, v) {
  try { localStorage.setItem(k, v); } catch { /* blocked storage — boot still proceeds */ }
}
function lsDel(k) {
  try { localStorage.removeItem(k); } catch {}
}
function lsKeys() {
  try {
    const out = [];
    for (let i = 0; i < (localStorage.length || 0); i++) {
      const k = localStorage.key(i);
      if (k !== null) out.push(k);
    }
    return out;
  } catch { return []; }
}

export function saveUserCache(uid, user) {
  try { lsSet(USER_CACHE_KEY, JSON.stringify({ uid, user, ts: Date.now() })); } catch {}
}

export function readUserCache() {
  try {
    const rec = JSON.parse(lsGet(USER_CACHE_KEY) || 'null');
    if (!rec || !rec.uid || !rec.user) return null;
    return rec;
  } catch { return null; }
}

export function clearUserCache() {
  lsDel(USER_CACHE_KEY);
}

export function savePinCache(uid, rec) {
  lsSet(PIN_CACHE_PREFIX + uid, JSON.stringify(rec));
}

export function readPinCache(uid) {
  try {
    const rec = JSON.parse(lsGet(PIN_CACHE_PREFIX + uid) || 'null');
    if (!rec || !rec.s || !rec.h) return null;
    return rec;
  } catch { return null; }
}

export function clearPinCache(uid) {
  lsDel(PIN_CACHE_PREFIX + uid);
}

// sign-out: the device forgets the cached session AND every offline PIN
export function clearOfflineCaches() {
  clearUserCache();
  for (const k of lsKeys()) if (k.startsWith(PIN_CACHE_PREFIX)) lsDel(k);
}
