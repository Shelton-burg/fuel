// FUEL v71 — unit tests for offline boot helpers: cached session + offline PIN
// (salted PBKDF2 hash, device-local) + network-error detection.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// in-memory localStorage polyfill so the cache helpers run under node
const mem = new Map();
let broken = false;
globalThis.localStorage = {
  get length() { return mem.size; },
  getItem: (k) => { if (broken) throw new Error('blocked'); return mem.has(k) ? mem.get(k) : null; },
  setItem: (k, v) => { if (broken) throw new Error('blocked'); mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  key: (i) => [...mem.keys()][i] ?? null,
};
globalThis.window = globalThis;

const OA = await import('../public/js/offlineauth.js');

test('pinRecord: salted hash, 100k iterations, distinct salts per call', async () => {
  const a = await OA.pinRecord('123456');
  const b = await OA.pinRecord('123456');
  assert.ok(a.s && a.h, 'salt and hash present');
  assert.equal(a.i, 100000);
  assert.notEqual(a.s, b.s, 'fresh salt every call');
});

test('pinMatches: correct PIN passes, wrong PIN fails', async () => {
  const rec = await OA.pinRecord('7319');
  assert.equal(await OA.pinMatches('7319', rec), true);
  assert.equal(await OA.pinMatches('7318', rec), false);
  assert.equal(await OA.pinMatches('73191', rec), false);
  assert.equal(await OA.pinMatches('', rec), false);
});

test('pinMatches: hash is bound to its own salt (record mix-ups never match)', async () => {
  const a = await OA.pinRecord('1111');
  const b = await OA.pinRecord('1111');
  assert.equal(await OA.pinMatches('1111', { s: a.s, h: b.h, i: 100000 }), false);
});

test('isNetworkError: TypeError yes, plain Error / non-errors no', () => {
  assert.equal(OA.isNetworkError(new TypeError('fetch failed')), true);
  assert.equal(OA.isNetworkError(new Error('server said no')), false);
  assert.equal(OA.isNetworkError(undefined), false);
  assert.equal(OA.isNetworkError('offline'), false);
});

test('user cache: save → read roundtrip, last session wins, clear empties', () => {
  OA.saveUserCache('u1', { id: 'u1', name: 'A', hasPin: true });
  const rec = OA.readUserCache();
  assert.equal(rec.uid, 'u1');
  assert.equal(rec.user.name, 'A');
  OA.saveUserCache('u2', { id: 'u2', name: 'B' });
  assert.equal(OA.readUserCache().uid, 'u2');
  OA.clearUserCache();
  assert.equal(OA.readUserCache(), null);
});

test('pin cache: keyed per account, clear removes only that account', async () => {
  const r1 = await OA.pinRecord('4242');
  const r2 = await OA.pinRecord('9999');
  OA.savePinCache('u1', r1);
  OA.savePinCache('u2', r2);
  assert.ok(await OA.pinMatches('4242', OA.readPinCache('u1')));
  assert.ok(await OA.pinMatches('9999', OA.readPinCache('u2')));
  OA.clearPinCache('u1');
  assert.equal(OA.readPinCache('u1'), null);
  assert.ok(OA.readPinCache('u2'), 'other account untouched');
});

test('clearOfflineCaches (sign out) wipes user cache and every PIN cache', async () => {
  OA.saveUserCache('u1', { id: 'u1' });
  OA.savePinCache('u1', await OA.pinRecord('1234'));
  OA.savePinCache('u9', await OA.pinRecord('5678'));
  OA.clearOfflineCaches();
  assert.equal(OA.readUserCache(), null);
  assert.equal(OA.readPinCache('u1'), null);
  assert.equal(OA.readPinCache('u9'), null);
});

test('corrupted cache JSON reads as null instead of throwing', () => {
  mem.set('fuel-user-cache', '{not json');
  assert.equal(OA.readUserCache(), null);
  mem.delete('fuel-user-cache');
});

test('blocked localStorage never throws — saves are ignored, reads return null', async () => {
  broken = true;
  assert.doesNotThrow(() => OA.saveUserCache('u1', { id: 'u1' }));
  assert.doesNotThrow(() => OA.savePinCache('u1', { s: 'x', h: 'y', i: 100000 }));
  assert.equal(OA.readUserCache(), null);
  assert.equal(OA.readPinCache('u1'), null);
  assert.doesNotThrow(() => OA.clearOfflineCaches());
  broken = false;
});
