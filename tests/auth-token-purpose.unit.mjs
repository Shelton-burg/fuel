// Regression test: single-purpose tokens (reset/delete/api) must NEVER
// validate as session tokens via readToken. The session cookie path is the
// only consumer of readToken, and sessions never carry a `purpose` field.
process.env.GIST_TOKEN = '';

const A = await import('../server/auth.mjs');

let ok = 0, bad = 0;
const T = (cond, msg) => { console.log((cond ? 'PASS' : 'FAIL') + ' — ' + msg); cond ? ok++ : bad++; };

const uid = 'unit-token-purpose';

// 1. A genuine session token still validates
const sess = A.makeToken(uid, 1);
T(!!A.readToken(sess), 'session token accepted by readToken');

// 2. Delete tokens (purpose:'delete', no v) are rejected
const del = A.makeDeleteToken(uid);
T(A.readToken(del) === null, 'delete token rejected by readToken');

// 3. API tokens (purpose:'api') are rejected by readToken...
const api = A.makeApiToken(uid);
T(A.readToken(api) === null, 'api token rejected by readToken');
// ...but still work through their own reader
T(!!A.readApiToken(api), 'api token still accepted by readApiToken');

// 4. A reset-shaped token (what beginReset emails) is rejected
const { createHmac } = await import('node:crypto');
const sign = (s) => createHmac('sha256', process.env.FUEL_SESSION_SECRET || 'dev-secret-not-for-production')
  .update(s).digest('base64url');
const resetBody = Buffer.from(JSON.stringify({ uid, purpose: 'reset', exp: Date.now() + 20 * 60 * 1000 })).toString('base64url');
const resetTok = `${resetBody}.${sign(resetBody)}`;
T(A.readToken(resetTok) === null, 'reset token rejected by readToken');

// 5. Tampered tokens and garbage still rejected
T(A.readToken('garbage') === null, 'garbage rejected');
T(A.readToken(sess.slice(0, -4) + 'AAAA') === null, 'tampered signature rejected');

console.log(`${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
