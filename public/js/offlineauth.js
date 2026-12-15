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
    // Clamp the stored iteration count: a tampered record with i=1 would make
    // the PIN trivially brute-forceable, and a huge i would freeze the boot
    // screen in a multi-billion-iteration deriveKey.
    const iter = Math.min(Math.max(Number(rec.i) || PIN_ITERATIONS, PIN_ITERATIONS), 1000000);
    const key = await derivePinKey(pin, unb64(rec.s), iter);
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
  // fetch aborts/timeouts surface as DOMException (AbortError/TimeoutError),
  // NOT TypeError — missing them meant transient failures were classed as
  // permanent and the reconnect flusher never retried (silent data loss).
  if (e instanceof TypeError) return true;
  return typeof DOMException !== 'undefined' && e instanceof DOMException;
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

// sign-out: the device forgets the cached session, every offline PIN, and the
// device-local IndexedDB stores (backup mirror + progress photos). The mirror
// is NOT user-scoped — leaving it meant the next account to sign in on this
// device could see the previous user's meals restored from it.
function clearIdb(name) {
  try {
    return new Promise((resolve) => {
      const rq = indexedDB.deleteDatabase(name);
      rq.onsuccess = rq.onerror = rq.onblocked = () => resolve();
    });
  } catch { return Promise.resolve(); }
}
export async function clearOfflineCaches() {
  clearUserCache();
  for (const k of lsKeys()) if (k.startsWith(PIN_CACHE_PREFIX)) lsDel(k);
  // backup bookkeeping of the previous user — pending flags and last-push
  // timestamps must not carry into the next session
  lsDel('fuel-autobak-meta');
  lsDel('fuel-sync-meta');
  await clearIdb('fuel-mirror');
  await clearIdb('fuel-photos');
}
