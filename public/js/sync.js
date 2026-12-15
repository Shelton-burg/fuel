// FUEL — client side of cloud backup: encrypts the whole state with the user's sync key
// (AES-GCM, key stretched with PBKDF2), then pushes/pulls the ciphertext blob via /api/sync.
// The sync key never leaves this device; the server can't read a single meal.

const META_KEY = 'fuel-sync-meta';
const enc = new TextEncoder();
const dec = new TextDecoder();
// Chunked String.fromCharCode: spreading a large buffer into fromCharCode blows
// the argument-count limit (RangeError) on big states — and that RangeError was
// classed as non-network, so a large backup failed silently forever.
const b64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const slotQS = () => (typeof window !== 'undefined' && window.__syncSlot ? `?slot=${window.__syncSlot}` : '');

import { isNetworkError } from './offlineauth.js';

export function genSyncKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const chars = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
  let s = '';
  for (const b of bytes) s += chars[b % chars.length];
  return 'FUEL-' + (s.match(/.{1,6}/g) || []).join('-');
}

async function deriveKey(key, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(key), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function keyHash(key) {
  const h = await crypto.subtle.digest('SHA-256', enc.encode(key));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function pack(str) {
  try {
    const cs = new CompressionStream('gzip');
    const stream = new Blob([str]).stream().pipeThrough(cs);
    return { bytes: new Uint8Array(await new Response(stream).arrayBuffer()), z: 1 };
  } catch {
    return { bytes: enc.encode(str), z: 0 };
  }
}
async function unpack(bytes, z) {
  if (!z) return dec.decode(bytes);
  try {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  } catch {
    return dec.decode(bytes);
  }
}

export async function encryptState(obj, key) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await deriveKey(key, salt);
  const { bytes, z } = await pack(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes);
  return JSON.stringify({ v: 1, z, s: b64(salt), i: b64(iv), d: b64(ct) });
}

export async function decryptState(envStr, key) {
  let env;
  try { env = JSON.parse(envStr); } catch { throw new Error('This backup looks damaged.'); }
  if (!env || env.v !== 1 || !env.s || !env.d) throw new Error('This backup looks damaged.');
  // The IV must be present and exactly 12 bytes. Falling back to an all-zero
  // nonce (the old behaviour) is AES-GCM key/nonce reuse — keystream reuse and
  // a forged-tag attack on everything ever encrypted under that key.
  const iv = env.i ? unb64(env.i) : null;
  if (!iv || iv.length !== 12) throw new Error('This backup looks damaged.');
  const k = await deriveKey(key, unb64(env.s));
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, k, unb64(env.d));
  } catch {
    throw new Error('Wrong sync key — check the code and try again.');
  }
  try { return JSON.parse(await unpack(new Uint8Array(plain), env.z)); }
  catch { throw new Error('This backup looks damaged.'); }
}

export async function pushBackup(stateObj, key) {
  const blob = await encryptState(stateObj, key);
  try {
    const r = await fetch('/api/sync/blob' + slotQS(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blob, keyHash: await keyHash(key), base: syncMeta().base ?? null }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      const err = new Error('Session expired — sign in again to back up.');
      err.code = 'session_expired';
      throw err;
    }
    if (r.status === 409) {
      const err = new Error(j.message || 'This device is out of date with the cloud backup.');
      err.code = 'sync_conflict';
      throw err;
    }
    if (!r.ok || !j.ok) {
      const err = new Error(j.message || 'Backup failed — try again in a minute.');
      err.code = j.error || 'sync_failed';
      throw err;
    }
    setMeta({ last: Date.now(), err: null, pending: false, base: j.updatedAt });
    return j;
  } catch (e) {
    // no signal: remember a push is owed — the app flushes on reconnect.
    // 401 is NOT a network error — the user must sign in again, retrying
    // won't help, so it must not flip `pending`.
    if (isNetworkError(e)) setMeta({ pending: true, err: 'offline' });
    throw e;
  }
}

export async function pullBackup(key) {
  const r = await fetch('/api/sync/blob' + slotQS());
  if (r.status === 401) throw new Error('Session expired — sign in again to restore your backup.');
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.message || 'Could not reach the backup.');
  if (!j.blob) throw new Error('No backup found yet — turn on backup on your main phone first.');
  const state = await decryptState(j.blob, key);
  setMeta({ base: j.updatedAt });
  return { state, updatedAt: j.updatedAt };
}

export async function serverState() {
  try {
    const r = await fetch('/api/sync/state' + slotQS());
    return await r.json();
  } catch {
    return null;
  }
}

export function syncMeta() {
  try { return JSON.parse(localStorage.getItem(META_KEY) || '{}'); } catch { return {}; }
}
export function setMeta(patch) {
  localStorage.setItem(META_KEY, JSON.stringify({ ...syncMeta(), ...patch }));
}
