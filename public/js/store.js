// FUEL — state store: profile, goals, daily logs, food cache. All local.
//
// One device, one state — unless a slot is given. `?slot=name` keeps a separate
// local state AND a separate cloud slot, so two people never see each other's
// food, weights or workouts. No account, no password: the link IS the profile.
const USER = (typeof window !== 'undefined' && window.__fuelUser) || null;
const KEY = USER?.id ? `fuel-state-v1::${USER.id}` : 'fuel-state-v1';
const LEGACY = 'fuel-state-v1';

export const slotName = () => (USER ? USER.email : '');

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snacks'];

export const DEFAULT_PROFILE = { sex: 'male', age: 38, height: 180, weight: 85, activity: 1.55, goalType: 'maintain', rate: 0.5, aspir: 'maintain', targetWeight: null, notes: '', calPref: null };
export const DEFAULT_GOALS = { kcal: 2550, protein: 180, carbs: 298, fat: 71, kcalLock: false }; // 180p + 298c + 71f = 2,550 (protein 4, carbs 4, fat 9)

function fresh() {
  return { profile: { ...DEFAULT_PROFILE }, goals: { ...DEFAULT_GOALS }, logs: {}, foods: {}, workouts: {}, weights: {}, measures: {}, recipes: {}, water: {}, checkins: {}, feel: {}, settings: {}, meta: { created: Date.now() } };
}

let state = load();

function normalize(s) {
  return { ...fresh(), ...s, profile: { ...DEFAULT_PROFILE, ...(s.profile || {}) }, goals: { ...DEFAULT_GOALS, ...(s.goals || {}) } };
}

function load() {
  try {
    let raw = localStorage.getItem(KEY);
    // first sign-in on a device that already has data: adopt it, once
    if (!raw && USER?.id) {
      const legacy = localStorage.getItem(LEGACY);
      if (legacy && !localStorage.getItem(`fuel-claimed::${USER.id}`)) {
        localStorage.setItem(KEY, legacy);
        localStorage.setItem(`fuel-claimed::${USER.id}`, '1');
        raw = legacy;
      }
    }
    if (!raw) return fresh();
    return normalize(JSON.parse(raw));
  } catch (e) {
    globalThis.__fuelStoreOk = false; // storage blocked or corrupt — never crash, just start clean
    return fresh();
  }
}

// NEVER let persistence failures crash a flow (iOS can block localStorage entirely):
// the state stays live in memory, the app warns, and autobak.js ships copies to the server.
export function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    globalThis.__fuelStoreOk = true;
  } catch (e) {
    globalThis.__fuelStoreOk = false;
    console.error('[store] local save failed:', e && e.message);
    try { globalThis.dispatchEvent(new Event('fuel:storage-error')); } catch {}
  }
  try { globalThis.dispatchEvent(new Event('fuel:state-saved')); } catch {}
}

/* true when the state holds anything worth protecting (used by the auto-backup/restore) */
export function hasAnyData(st = state) {
  try {
    const logs = st.logs || {};
    for (const k of Object.keys(logs)) {
      const meals = (logs[k] && logs[k].meals) || {};
      for (const m of Object.keys(meals)) if ((meals[m] || []).length) return true;
    }
    if (Object.keys(st.weights || {}).length) return true;
    if (Object.keys(st.workouts || {}).length) return true;
    if (((st.settings || {}).usuals || []).length) return true;
    if (((st.settings || {}).foodFavs || []).length) return true;
    if (Object.keys(((st.settings || {}).planEdits) || {}).length) return true;
    if (Object.keys(st.measures || {}).length) return true;
    if (Object.keys(st.recipes || {}).length) return true;
    if (Object.keys(st.water || {}).length) return true;
    if (Object.keys(st.checkins || {}).length) return true;
    return false;
  } catch { return true; } // in doubt: assume data exists, never clobber
}

/* replace the whole state (restore from mirror/cloud) — returns the new state or null on junk */
export function adoptState(obj) {
  if (!obj || typeof obj !== 'object') return null;
  try {
    state = normalize(obj);
    save();
    return state;
  } catch { return null; }
}
export function getState() { return state; }

/* ── dates ── */
export function dayKey(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
/** day key N calendar days ago — NEVER Date.now() - N*864e5: a fixed 24h
    subtraction drifts across DST transitions (the 23h/25h day) and can land
    on the wrong calendar cell. */
export function daysAgoKey(n = 0) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return dayKey(d);
}
export function fmtDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const today = dayKey();
  // yesterday via calendar arithmetic, NOT -864e5: a fixed 24h subtraction drifts
  // across DST transitions and can resolve to "today" or "two days ago" in local time.
  const yest = dayKey(new Date(new Date().setDate(new Date().getDate() - 1)));
  if (key === today) return 'Today';
  if (key === yest) return 'Yesterday';
  if (dt.getFullYear() !== new Date().getFullYear()) {
    return dt.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }
  return dt.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
}

/* ── logs ── */
export function dayLog(key = dayKey()) {
  if (!state.logs[key]) state.logs[key] = { meals: Object.fromEntries(MEALS.map((m) => [m, []])) };
  for (const m of MEALS) if (!state.logs[key].meals[m]) state.logs[key].meals[m] = [];
  return state.logs[key];
}

export function addEntry(meal, entry, key = dayKey()) {
  const log = dayLog(key);
  entry.id = 'e' + Date.now() + Math.random().toString(36).slice(2, 6);
  entry.ts = Date.now();
  log.meals[meal].push(entry);
  save();
  return entry;
}

export function removeEntry(meal, id, key = dayKey()) {
  const log = dayLog(key);
  log.meals[meal] = log.meals[meal].filter((e) => e.id !== id);
  save();
}

/* ── editing a logged entry ── */
export function findEntry(id, key = dayKey()) {
  const log = dayLog(key);
  for (const m of MEALS) {
    const e = (log.meals[m] || []).find((x) => x.id === id);
    if (e) return { meal: m, entry: e };
  }
  return null;
}
/** Overwrite an entry in place (may move it to another meal). Keeps its id + original ts. */
export function updateEntry(meal, id, patch, key = dayKey(), newMeal = meal) {
  const log = dayLog(key);
  const i = (log.meals[meal] || []).findIndex((x) => x.id === id);
  if (i < 0) return null;
  const merged = { ...log.meals[meal][i], ...patch, id, ts: log.meals[meal][i].ts };
  if (newMeal && newMeal !== meal && MEALS.includes(newMeal)) {
    log.meals[meal].splice(i, 1);
    log.meals[newMeal].push(merged);
  } else {
    log.meals[meal][i] = merged;
  }
  save();
  return merged;
}
/** Rebuild a food model from a logged entry so the portion sheet can re-open it.
    Entries written since the edit feature carry basis/qty/per; older ones are
    derived from the quantity label ("275 g", "1 × serve", "1 cup ≈ 180 g"). */
export function foodFromEntry(e) {
  if (!e) return null;
  const num = (v) => (typeof v === 'number' && isFinite(v) && v > 0 ? v : null);
  const gramsM = String(e.qtyLabel || '').match(/(\d+(?:\.\d+)?)\s*g\b/i);
  const servesM = String(e.qtyLabel || '').match(/(\d+(?:\.\d+)?)\s*(?:×\s*)?serves?\b/i);
  const qty = num(e.qty) || (gramsM ? Number(gramsM[1]) : null) || (servesM ? Number(servesM[1]) : null) || 1;
  const cached = e.foodId ? getFood(e.foodId) : null;
  if (cached && cached.kcal != null) return { ...cached, basis: e.basis || cached.basis || '100g', lastQty: qty };
  const basis = e.basis || (gramsM ? '100g' : 'serve');
  if (e.per && (e.per.kcal || e.per.kcal === 0)) {
    return { name: e.name, brand: e.brand || '', basis, source: e.src || 'manual', kcal: e.per.kcal, p: e.per.p || 0, c: e.per.c || 0, f: e.per.f || 0, lastQty: qty };
  }
  const factor = basis === '100g' ? qty / 100 : qty;
  const div = factor > 0 ? factor : 1;
  const r1 = (v) => Math.round(((v || 0) / div) * 10) / 10;
  return {
    name: e.name, brand: e.brand || '', basis, source: e.src || 'manual',
    kcal: r1(e.kcal), p: r1(e.p), c: r1(e.c), f: r1(e.f), lastQty: qty,
  };
}

export function dayTotals(key = dayKey()) {
  const log = dayLog(key);
  const t = { kcal: 0, p: 0, c: 0, f: 0 };
  for (const m of MEALS) for (const e of log.meals[m]) { t.kcal += e.kcal || 0; t.p += e.p || 0; t.c += e.c || 0; t.f += e.f || 0; }
  // round once — raw IEEE-754 residue (0.1+0.2 = 0.30000000000000004) leaked
  // into totals and goal comparisons
  t.kcal = r1(t.kcal); t.p = r1(t.p); t.c = r1(t.c); t.f = r1(t.f);
  return t;
}

export function recentDays(n = 14) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = daysAgoKey(i);
    const any = MEALS.some((m) => (state.logs[k]?.meals?.[m] || []).length);
    out.push({ key: k, totals: dayTotals(k), any });
  }
  return out;
}

export function streak() {
  let n = 0;
  for (let i = 0; i <= 400; i++) {
    const k = daysAgoKey(i);
    const any = MEALS.some((m) => (state.logs[k]?.meals?.[m] || []).length);
    if (any) { n++; continue; }
    if (i === 0) continue; // today not logged yet — keep counting from yesterday
    break;
  }
  return n;
}

/* ── foods cache: every scanned/saved food, de-duped by barcode (or name+brand) ── */
export function foodKey(f) {
  if (f && f.barcode) return 'bc:' + String(f.barcode).trim();
  const nm = String((f && f.name) || '').toLowerCase().trim();
  const br = String((f && f.brand) || '').toLowerCase().trim();
  return 'nm:' + nm + '|' + br;
}
export function saveFood(f, opts = {}) {
  if (!f || !f.name) return null;
  state.foods = state.foods || {};
  const nm = String(f.name).toLowerCase().trim();
  const br = String(f.brand || '').toLowerCase().trim();
  const all = Object.values(state.foods);
  let id = f.id;
  if (!id) {
    // same barcode wins; otherwise same name+brand — never two records for one food
    const hit = (f.barcode && all.find((x) => x.barcode && String(x.barcode) === String(f.barcode)))
      || all.find((x) => String(x.name || '').toLowerCase().trim() === nm && String(x.brand || '').toLowerCase().trim() === br);
    if (hit) id = hit.id;
  }
  if (!id) id = 'f' + Date.now() + Math.random().toString(36).slice(2, 6);
  const prev = state.foods[id] || {};
  const merged = { ...prev, ...f, id, key: foodKey(f), ts: Date.now() };
  for (const kk of Object.keys(merged)) if (merged[kk] === undefined) delete merged[kk];
  state.foods[id] = merged;
  // keep the newest 300 — a long list must never slow logging down
  const ids = Object.keys(state.foods);
  if (ids.length > 300) {
    ids.sort((a, b) => (state.foods[b].ts || 0) - (state.foods[a].ts || 0));
    for (const old of ids.slice(300)) delete state.foods[old];
  }
  // Explicit fav option wins; otherwise auto-star unless previously unstarred.
  if (!merged.isRecipe) {
    if (opts.fav === true) forceFoodFav(merged, true);
    else if (opts.fav === false) forceFoodFav(merged, false);
    else ensureFoodFav(merged);
  }
  save();
  return id;
}
export function getFood(id) { return (state.foods || {})[id]; }
/* hide duplicates left over from the scans before de-duping existed — non-destructive */
function collapseFoods(list) {
  const seen = new Set();
  const out = [];
  for (const f of list.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0))) {
    const k = f.barcode ? 'bc:' + String(f.barcode) : 'nm:' + String(f.name || '').toLowerCase().trim() + '|' + String(f.brand || '').toLowerCase().trim();
    if (seen.has(k)) continue;
    seen.add(k); out.push(f);
  }
  return out;
}
export function myFoods(n = 10) {
  return collapseFoods(Object.values(state.foods || {})).slice(0, n);
}
export function searchMyFoods(q, n = 5) {
  const t = String(q || '').toLowerCase().trim();
  if (!t) return [];
  return collapseFoods(Object.values(state.foods || {}).filter((f) => `${f.name || ''} ${f.brand || ''}`.toLowerCase().includes(t))).slice(0, n);
}
export function removeFood(id) {
  if (!state.foods || !state.foods[id]) return;
  delete state.foods[id];
  save();
}
export function recentFoods(n = 8) { return myFoods(n); }

/* ── recipes: a home-cooked meal built from foods, logged by the serve ──
   An ingredient stores the food's per-100 g (or per-serve) values and the
   quantity used, so editing a recipe re-computes cleanly and past log entries
   keep the numbers they were logged with. */
const r0 = (v) => Math.round((Number(v) || 0));
const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

export function recipes() {
  return Object.values(state.recipes || {}).sort((a, b) => (b.ts || 0) - (a.ts || 0));
}
export function getRecipe(id) { return (state.recipes || {})[id] || null; }
export function saveRecipe(r) {
  if (!r || !String(r.name || '').trim()) return null;
  state.recipes = state.recipes || {};
  const id = r.id && state.recipes[r.id] ? r.id : 'r' + Date.now() + Math.random().toString(36).slice(2, 5);
  const ing = (r.ing || []).filter((x) => x && x.name).map((x) => ({
    name: String(x.name).trim(),
    basis: x.basis === 'serve' ? 'serve' : '100g',
    qty: Math.max(0.1, Number(x.qty) || 1),
    unit: { kcal: r0(x.unit && x.unit.kcal), p: r1(x.unit && x.unit.p), c: r1(x.unit && x.unit.c), f: r1(x.unit && x.unit.f) },
  }));
  state.recipes[id] = { id, name: String(r.name).trim(), serves: Math.max(1, Math.round(Number(r.serves) || 1)), ing, ts: Date.now() };
  save();
  return state.recipes[id];
}
export function removeRecipe(id) {
  if (!state.recipes || !state.recipes[id]) return;
  delete state.recipes[id];
  save();
}
export function recipeTotals(r) {
  const t = { kcal: 0, p: 0, c: 0, f: 0 };
  for (const x of (r && r.ing) || []) {
    const f = x.basis === '100g' ? (x.qty || 0) / 100 : (x.qty || 0);
    t.kcal += ((x.unit && x.unit.kcal) || 0) * f;
    t.p += ((x.unit && x.unit.p) || 0) * f;
    t.c += ((x.unit && x.unit.c) || 0) * f;
    t.f += ((x.unit && x.unit.f) || 0) * f;
  }
  const serves = Math.max(1, (r && r.serves) || 1);
  // derive the per-serve row FIRST and total from it, so per × serves === total
  // (the old shape rounded total and per independently: 500 total, 167 per,
  // 167 × 3 = 501 ≠ 500)
  const per = { kcal: r1(t.kcal / serves), p: r1(t.p / serves), c: r1(t.c / serves), f: r1(t.f / serves) };
  return {
    total: { kcal: r0(per.kcal * serves), p: r1(per.p * serves), c: r1(per.c * serves), f: r1(per.f * serves) },
    per,
  };
}
/** the recipe as something the add-food sheet can log: macros per serve */
export function recipeFood(r) {
  const t = recipeTotals(r);
  return {
    id: 'recipe:' + r.id,
    recipeId: r.id,
    isRecipe: true,
    name: r.name,
    brand: 'My recipe',
    basis: 'serve',
    kcal: t.per.kcal, p: t.per.p, c: t.per.c, f: t.per.f,
    servingLabel: `1 of ${r.serves}`,
    source: 'recipe',
  };
}
export function searchRecipes(q, n = 4) {
  const t = String(q || '').toLowerCase().trim();
  if (!t) return [];
  return recipes().filter((r) => String(r.name || '').toLowerCase().includes(t)).slice(0, n).map(recipeFood);
}

/* ── my version of a program day (swap / add / remove / reorder) ── */
export function planEdits() { return (state.settings || {}).planEdits || {}; }
/** the exercise list actually used for a program day — the user's edits win */
export function planFor(programId, dayId, fallback) {
  const list = planEdits()[programId]?.[dayId];
  const src = Array.isArray(list) && list.length ? list : (fallback || []);
  return src.map((x) => ({ name: x.name, sets: x.sets, reps: x.reps, rest: x.rest }));
}
export function planCustomised(programId, dayId) {
  const list = planEdits()[programId]?.[dayId];
  return Array.isArray(list) && list.length > 0;
}
export function setPlan(programId, dayId, list) {
  state.settings = state.settings || {};
  const pe = state.settings.planEdits || {};
  pe[programId] = pe[programId] || {};
  if (list === null) delete pe[programId][dayId];
  else pe[programId][dayId] = list.map((x) => ({ name: String(x.name), sets: Number(x.sets) || 1, reps: String(x.reps || '10'), rest: Number(x.rest) || 60 }));
  if (!Object.keys(pe[programId]).length) delete pe[programId];
  state.settings.planEdits = pe;
  save();
}
export function resetPlan(programId, dayId) { setPlan(programId, dayId, null); }

/* ── targets (Mifflin-St Jeor) ── */
export function computeTargets(profile) {
  const { sex, age, height, weight, activity, goalType, rate } = profile;
  const bmr = 10 * weight + 6.25 * height - 5 * age + (sex === 'female' ? -161 : 5);
  const tdee = bmr * activity;
  const delta = goalType === 'lose' ? -(rate * 7700) / 7 : goalType === 'gain' ? (rate * 7700) / 7 : 0;
  const kcal = Math.max(1200, Math.round((tdee + delta) / 10) * 10);
  const protein = Math.round(weight * 2);
  const fat = Math.round((kcal * 0.25) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  return { kcal, protein, carbs, fat, bdee: Math.round(tdee) };
}

/* ── export / import / reset ── */
export function exportJSON() { return JSON.stringify(state, null, 2); }
export function importJSON(text) {
  const s = JSON.parse(text);
  if (!s || typeof s !== 'object') throw new Error('bad file');
  state = { ...fresh(), ...s, profile: { ...DEFAULT_PROFILE, ...(s.profile || {}) }, goals: { ...DEFAULT_GOALS, ...(s.goals || {}) } };
  save();
}
export function resetAll() { state = fresh(); state.meta.resetAt = Date.now(); save(); } // tombstone: boots won't auto-restore a wiped net over an intentional reset
export function setProfile(p) { state.profile = { ...state.profile, ...p }; save(); }
export function setGoals(g) { state.goals = { ...state.goals, ...g }; save(); }

/* ── manual calorie target ──
   A number the owner typed beats the calculator: kcalLock stops profile/weight
   recomputes overwriting it. Macros are rebalanced so they still add up. */
export function setManualKcal(kcal) {
  const k = Math.max(800, Math.min(8000, Math.round(Number(kcal) || 0)));
  if (!k) throw new Error('bad_kcal');
  const protein = state.goals.protein || Math.round(state.profile.weight * 2);
  const fat = Math.round((k * 0.25) / 9);
  const carbs = Math.max(0, Math.round((k - protein * 4 - fat * 9) / 4));
  state.goals = { ...state.goals, kcal: k, protein, fat, carbs, kcalLock: true };
  save();
  return state.goals;
}
export function clearKcalLock() { state.goals = { ...state.goals, kcalLock: false }; save(); }

/* ── nutrition helpers ── */
export const KJ_PER_KCAL = 4.184;
export function kcalFromNutri(n, basisKey) {
  // n: compat nutri object (nutriments map) + basisKey '100g'|'serving'
  const kc = n[`energy-kcal_${basisKey}`] ?? n[`energy-kcal_${basisKey === 'serving' ? 'serving' : '100g'}`];
  let k = typeof kc === 'number' ? kc : null;
  if (k === null) {
    const kj = n[`energy-kj_${basisKey}`] ?? n[`energy_${basisKey}`];
    if (typeof kj === 'number') k = kj / KJ_PER_KCAL;
  }
  return k === null ? null : Math.round(k);
}
export function n(nutr, key, basisKey) {
  const v = nutr?.[`${key}_${basisKey}`];
  return typeof v === 'number' ? v : null;
}

/* ── workouts (gym) ── */
export function getSession(key) { return (state.workouts || {})[key] || null; }
export function putSession(key, s) {
  state.workouts = state.workouts || {};
  if (s === null) delete state.workouts[key];
  else state.workouts[key] = s;
  save();
}
export function delSession(key) { putSession(key, null); }
export function sessionHistory(n = 30) {
  return Object.entries(state.workouts || {})
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, n)
    .map(([key, s]) => ({ key, ...s }));
}
export function lastSetsFor(exName, excludeKey) {
  const ws = state.workouts || {};
  const keys = Object.keys(ws).filter((k) => k !== excludeKey).sort().reverse();
  for (const k of keys) {
    const ex = (ws[k].ex || []).find((e) => e.name === exName);
    if (ex) {
      const done = ex.sets.filter((st) => st.done);
      if (done.length) {
        const last = done[done.length - 1];
        const best = done.reduce((a, b) => ((b.w || 0) > (a.w || 0) ? b : a), done[0]);
        return { lastW: last.w, lastR: last.r, bestW: best.w, bestR: best.r, date: k };
      }
    }
  }
  return null;
}
/* ── progression: what to aim for next time ──
   Double progression: beat the top of the rep range on the best set and the weight goes up
   (back to the bottom of the range at the new weight); otherwise the same weight, one more rep.
   Pure arithmetic on his own logged sets — no guessing, no AI. */
export function lastWorkingSets(name, excludeKey) {
  const ws = state.workouts || {};
  const keys = Object.keys(ws).filter((k) => k !== excludeKey).sort().reverse();
  for (const k of keys) {
    const ex = (ws[k].ex || []).find((e) => e.name === name);
    if (!ex) continue;
    const done = (ex.sets || []).filter((st) => st.done && st.w > 0);
    if (done.length) return { date: k, sets: done.map((st) => ({ w: st.w, r: st.r || 0 })) };
  }
  return null;
}
export function nextTarget(name, repsTarget, excludeKey) {
  const last = lastWorkingSets(name, excludeKey);
  if (!last) return null;
  const best = last.sets.reduce((a, b) => (b.w > a.w || (b.w === a.w && b.r > a.r) ? b : a), last.sets[0]);
  const m = String(repsTarget == null ? '' : repsTarget).match(/(\d+)\s*-\s*(\d+)/);
  const lo = m ? Number(m[1]) : Number((String(repsTarget).match(/\d+/) || [0])[0]) || 0;
  const hi = m ? Number(m[2]) : lo;
  if (hi <= 0) return null;
  const step = best.w >= 100 ? 5 : 2.5;
  if (best.r >= hi) {
    return { w: Math.round((best.w + step) * 10) / 10, r: lo, from: { w: best.w, rep: best.r, date: last.date }, why: 'beat the top of the range — add weight' };
  }
  return { w: best.w, r: Math.min(hi, best.r + 1), from: { w: best.w, rep: best.r, date: last.date }, why: 'same weight — one more rep' };
}

/* ── body weight log ── */
export function logWeight(key, kg) {
  state.weights = state.weights || {};
  state.weights[key] = kg;
  const keys = Object.keys(state.weights).sort();
  const latest = keys[keys.length - 1];
  if (latest) state.profile.weight = state.weights[latest]; // keep calorie targets honest
  save();
}
export function getWeight(key) { return (state.weights || {})[key]; }
export function latestWeight() {
  const keys = Object.keys(state.weights || {}).sort();
  if (!keys.length) return null;
  const k = keys[keys.length - 1];
  return { key: k, kg: state.weights[k] };
}
/* ── water + daily check-in ── */
export const WATER_GOAL_DEFAULT = 2500; // ml
export function waterGoal() {
  const g = Number((state.settings || {}).waterGoal);
  return isFinite(g) && g >= 500 ? g : WATER_GOAL_DEFAULT;
}
export function setWaterGoal(ml) {
  const v = Math.max(500, Math.round(Number(ml) || 0));
  setSetting('waterGoal', v);
  return v;
}
export function logWater(key = dayKey(), ml) {
  state.water = state.water || {};
  const v = Math.max(0, Math.round(Number(ml) || 0));
  if (v === 0) delete state.water[key];
  else state.water[key] = v;
  save();
  return v;
}
export function waterFor(key = dayKey()) { return (state.water || {})[key] || 0; }
/** add to today's total without wiping it */
export function addWater(ml, key = dayKey()) {
  return logWater(key, waterFor(key) + (Number(ml) || 0));
}
export function waterSeries(n = 14) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = daysAgoKey(i);
    out.push({ key: k, ml: waterFor(k) });
  }
  return out;
}

/* how he felt — 1..5 each, soreness inverted for readiness */
export const CHECKIN_SCALES = [
  { key: 'energy', label: 'Energy', low: 'flat', high: 'buzzing' },
  { key: 'mood', label: 'Mood', low: 'rough', high: 'great' },
  { key: 'soreness', label: 'Soreness', low: 'fresh', high: 'wrecked' },
  { key: 'hunger', label: 'Hunger', low: 'fine', high: 'starving' },
];
export function logCheckin(key, obj) {
  state.checkins = state.checkins || {};
  const clean = {};
  for (const sc of CHECKIN_SCALES) {
    const v = Math.round(Number(obj && obj[sc.key]));
    if (isFinite(v) && v >= 1 && v <= 5) clean[sc.key] = v;
  }
  const note = String((obj && obj.note) || '').trim().slice(0, 300);
  if (note) clean.note = note;
  const sh = Number(obj && obj.sleepHours);
  if (isFinite(sh) && sh > 0 && sh <= 16) clean.sleepHours = Math.round(sh * 2) / 2;
  const sq = Math.round(Number(obj && obj.sleepQuality));
  if (isFinite(sq) && sq >= 1 && sq <= 5) clean.sleepQuality = sq;
  if (!Object.keys(clean).length) return null;
  state.checkins[key] = { ...(state.checkins[key] || {}), ...clean, ts: Date.now() };
  save();
  return state.checkins[key];
}

/* ── fasting timer (v57) ──────────────────────────────────────────────────── */
export const FAST_PRESETS = [
  { id: '12h', label: '12h', sub: 'Overnight', hours: 12 },
  { id: '16:8', label: '16:8', sub: 'Daily IF', hours: 16 },
  { id: 'omad', label: 'OMAD', sub: '23h · 1 meal', hours: 23 },
  { id: '24h', label: '24h', sub: 'Full day', hours: 24 },
  { id: '48h', label: '48h', sub: '2-day fast', hours: 48 },
  { id: '72h', label: '72h', sub: '3-day fast', hours: 72 },
];
export function getFasting() {
  state.fasting = state.fasting || { active: null, history: [] };
  if (!Array.isArray(state.fasting.history)) state.fasting.history = [];
  return state.fasting;
}
export function startFast(presetId, targetHours, startedAt = Date.now()) {
  const f = getFasting();
  const hrs = Math.max(1, Math.min(168, Number(targetHours) || 16));
  f.active = {
    preset: String(presetId || `${hrs}h`),
    targetHours: hrs,
    startedAt: Number(startedAt) || Date.now(),
  };
  save();
  return f.active;
}
export function endFast(endedAt = Date.now()) {
  const f = getFasting();
  if (!f.active) return null;
  const end = Math.max(f.active.startedAt, Number(endedAt) || Date.now());
  const rawHours = (end - f.active.startedAt) / 36e5;
  const actualHours = Math.round(rawHours * 10) / 10;
  const rec = {
    ...f.active,
    endedAt: end,
    actualHours,
    // complete = the UNROUNDED duration reached the target: a 15.96h fast
    // against a 16h target must not round to 16.0 and report complete
    completed: rawHours >= f.active.targetHours,
  };
  f.history.unshift(rec);
  if (f.history.length > 60) f.history.length = 60;
  f.active = null;
  save();
  return rec;
}
export function cancelFast() {
  const f = getFasting();
  f.active = null;
  save();
}
export function getCheckin(key = dayKey()) { return (state.checkins || {})[key] || null; }
export function checkinSeries(n = 14) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = daysAgoKey(i);
    const c = getCheckin(k);
    if (c) out.push({ key: k, ...c });
  }
  return out;
}
/** 1..5 readiness from energy + mood − soreness; null when nothing is logged */
export function readiness(checkin) {
  const c = checkin || getCheckin();
  if (!c) return null;
  const parts = [];
  if (c.energy) parts.push(c.energy);
  if (c.mood) parts.push(c.mood);
  if (c.soreness) parts.push(6 - c.soreness);
  if (!parts.length) return null;
  return Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 10) / 10;
}
export function avgFeeling(n = 7) {
  const rows = checkinSeries(n);
  const avg = (k) => {
    const vals = rows.map((r) => r[k]).filter((v) => v > 0);
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
  };
  const rdy = rows.map((r) => readiness(r)).filter((v) => v != null);
  return {
    days: rows.length,
    energy: avg('energy'), mood: avg('mood'), soreness: avg('soreness'), hunger: avg('hunger'),
    readiness: rdy.length ? Math.round((rdy.reduce((a, b) => a + b, 0) / rdy.length) * 10) / 10 : null,
  };
}

/* ── body measurements (cm) ── */
export const MEASURE_FIELDS = [['waist', 'Waist'], ['hips', 'Hips'], ['chest', 'Chest'], ['arm', 'Arm'], ['thigh', 'Thigh']];
export function logMeasure(key, obj) {
  state.measures = state.measures || {};
  const clean = {};
  for (const [k] of MEASURE_FIELDS) {
    const v = Number(obj && obj[k]);
    if (isFinite(v) && v > 0) clean[k] = Math.round(v * 10) / 10;
  }
  if (!Object.keys(clean).length) return null;
  state.measures[key] = { ...(state.measures[key] || {}), ...clean, ts: Date.now() };
  save();
  return state.measures[key];
}
export function getMeasure(key) { return (state.measures || {})[key] || null; }
export function measureSeries(field) {
  return Object.entries(state.measures || {})
    .filter(([, m]) => m && m[field] > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, m]) => ({ key, v: m[field] }));
}
export function latestMeasure() {
  const keys = Object.keys(state.measures || {}).sort();
  for (let i = keys.length - 1; i >= 0; i--) if (state.measures[keys[i]]) return { key: keys[i], ...state.measures[keys[i]] };
  return null;
}

export function weightSeries() {
  return Object.entries(state.weights || {})
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([key, kg]) => ({ key, kg }));
}
/* ── quick log: frequent foods + saved meal "usuals" ── */
export function frequentFoods(n = 6) {
  const agg = {};
  for (const logv of Object.values(state.logs || {})) {
    for (const m of MEALS) {
      for (const e of (logv.meals?.[m] || [])) {
        const k = String(e.name || '').toLowerCase().trim();
        if (!k || !e.kcal) continue;
        const a = agg[k] || (agg[k] = { name: e.name, qtyLabel: e.qtyLabel || '', kcal: e.kcal, p: e.p || 0, c: e.c || 0, f: e.f || 0, count: 0, ts: 0 });
        a.count++;
        if ((e.ts || 0) >= a.ts) { a.ts = e.ts || 0; a.name = e.name; a.qtyLabel = e.qtyLabel || ''; a.kcal = e.kcal; a.p = e.p || 0; a.c = e.c || 0; a.f = e.f || 0; a.basis = e.basis || null; a.qty = e.qty ?? null; a.per = e.per || null; }
      }
    }
  }
  return Object.values(agg).sort((a, b) => b.count - a.count || b.ts - a.ts).slice(0, n);
}
export function usuals() { return (state.settings || {}).usuals || []; }
export function saveUsual(name, meal, items) {
  state.settings = state.settings || {};
  // kcal whole, macros to 1 decimal — the old Math.round() stored p/c/f as
  // whole grams while the rest of the app works in tenths
  const sum = (f) => f === 'kcal'
    ? Math.round(items.reduce((a, e) => a + (e[f] || 0), 0))
    : Math.round(items.reduce((a, e) => a + (e[f] || 0), 0) * 10) / 10;
  const u = {
    id: 'u' + Date.now().toString(36),
    name: String(name || 'Usual meal').slice(0, 40),
    meal,
    items: items.map((e) => ({ name: e.name, kcal: e.kcal || 0, p: e.p || 0, c: e.c || 0, f: e.f || 0, qtyLabel: e.qtyLabel || '', basis: e.basis || null, qty: e.qty ?? null, per: e.per || null, src: e.src || null })),
    kcal: sum('kcal'), p: sum('p'), c: sum('c'), f: sum('f'),
    ts: Date.now(), uses: 0,
  };
  const list = state.settings.usuals || [];
  const dupe = list.findIndex((x) => x.name === u.name && x.meal === meal);
  if (dupe >= 0) list[dupe] = { ...u, id: list[dupe].id, uses: list[dupe].uses || 0 };
  else list.unshift(u);
  state.settings.usuals = list.slice(0, 20);
  save();
  return u;
}
export function removeUsual(id) {
  state.settings = state.settings || {};
  state.settings.usuals = (state.settings.usuals || []).filter((u) => u.id !== id);
  save();
}
/* ── favourite foods (starred from search) ── */
export function foodFavs() { return (state.settings || {}).foodFavs || []; }
export function isFoodFav(name) {
  const k = String(name || '').toLowerCase().trim();
  return foodFavs().some((f) => String(f.name || '').toLowerCase().trim() === k);
}
const favShape = (food) => ({
  name: food.name, brand: food.brand || '', basis: food.basis || '100g',
  kcal: food.kcal, p: food.p || 0, c: food.c || 0, f: food.f || 0,
  kcal100: food.kcal100 ?? null, servingLabel: food.servingLabel || '',
  servingGrams: food.servingGrams ?? null,
  barcode: food.barcode || null, image: food.image || null,
});
export function forceFoodFav(food, on) {
  if (!food || !food.name) return false;
  const k = String(food.name).toLowerCase().trim();
  state.settings = state.settings || {};
  const list = state.settings.foodFavs || [];
  const i = list.findIndex((f) => String(f.name || '').toLowerCase().trim() === k);
  if (on) {
    if (i >= 0) list[i] = { ...list[i], ...favShape(food) };
    else list.unshift(favShape(food));
    state.settings.foodUnstarred = (state.settings.foodUnstarred || []).filter((n) => String(n).toLowerCase().trim() !== k);
  } else {
    if (i >= 0) list.splice(i, 1);
    const un = (state.settings.foodUnstarred || []).filter((n) => String(n).toLowerCase().trim() !== k);
    un.unshift(food.name);
    state.settings.foodUnstarred = un.slice(0, 200);
  }
  state.settings.foodFavs = list.slice(0, 60);
  return on;
}
export function ensureFoodFav(food) {
  if (!food || !food.name) return false;
  const k = String(food.name).toLowerCase().trim();
  state.settings = state.settings || {};
  const list = state.settings.foodFavs || [];
  const i = list.findIndex((f) => String(f.name || '').toLowerCase().trim() === k);
  if (i >= 0) { list[i] = { ...list[i], ...favShape(food) }; state.settings.foodFavs = list; return false; }
  if ((state.settings.foodUnstarred || []).some((n) => String(n).toLowerCase().trim() === k)) return false;
  list.unshift(favShape(food));
  state.settings.foodFavs = list.slice(0, 60);
  return true;
}
export function toggleFoodFav(food) {
  state.settings = state.settings || {};
  const k = String(food.name || '').toLowerCase().trim();
  const list = state.settings.foodFavs || [];
  const i = list.findIndex((f) => String(f.name || '').toLowerCase().trim() === k);
  if (i >= 0) {
    list.splice(i, 1);
    // remember the choice so logging it again doesn't silently re-star it
    const un = (state.settings.foodUnstarred || []).filter((n) => String(n).toLowerCase().trim() !== k);
    un.unshift(food.name);
    state.settings.foodUnstarred = un.slice(0, 200);
  } else {
    list.unshift(favShape(food));
    state.settings.foodUnstarred = (state.settings.foodUnstarred || []).filter((n) => String(n).toLowerCase().trim() !== k);
  }
  state.settings.foodFavs = list.slice(0, 60);
  save();
  return i < 0; // true = now starred
}
export function logUsual(id, key) {
  const u = (state.settings?.usuals || []).find((x) => x.id === id);
  if (!u) return null;
  for (const it of u.items) addEntry(u.meal, { ...it }, key);
  u.uses = (u.uses || 0) + 1;
  u.ts = Date.now();
  save();
  return u;
}
/* ── personal bests (e1RM, Epley) ── */
export function bestE1RM(name, excludeKey) {
  let best = 0;
  for (const [k, s] of Object.entries(state.workouts || {})) {
    if (k === excludeKey || !s?.ex) continue;
    const ex = s.ex.find((e) => e.name === name);
    if (!ex) continue;
    for (const st of (ex.sets || [])) if (st.done && st.w && st.r) best = Math.max(best, st.w * (1 + st.r / 30));
  }
  return best;
}
export function checkPR(name, excludeKey, w, r) {
  if (!name || !w || !r) return null;
  const e1 = w * (1 + r / 30);
  const prev = bestE1RM(name, excludeKey);
  return prev > 0 && e1 > prev + 0.01 ? { prev: Math.round(prev * 10) / 10 } : null;
}
/* ── favourite exercises ── */
export function favExercises() { return (state.settings || {}).favs || []; }
export function isFavEx(name) { return favExercises().includes(name); }
export function toggleFavEx(name) {
  state.settings = state.settings || {};
  const set = new Set(state.settings.favs || []);
  if (set.has(name)) set.delete(name); else set.add(name);
  state.settings.favs = [...set];
  save();
  return set.has(name);
}
export function getSetting(k) { return (state.settings || {})[k]; }
export function setSetting(k, v) {
  state.settings = state.settings || {};
  state.settings[k] = v;
  save();
}

export function dailyFeel(date = dayKey()) {
  const v = (state.feel || {})[date];
  return Number.isInteger(v) && v >= 1 && v <= 10 ? v : null;
}
export function setDailyFeel(score, date = dayKey()) {
  const n = Math.max(1, Math.min(10, Math.round(Number(score) || 0)));
  if (!n) return;
  state.feel = state.feel || {};
  state.feel[date] = n;
  save();
}
export function recentDailyFeel(days = 14) {
  const out = [];
  const f = state.feel || {};
  for (let i = 0; i < days; i++) {
    const k = daysAgoKey(i);
    if (Number.isInteger(f[k])) out.push({ key: k, score: f[k] });
  }
  return out;
}
