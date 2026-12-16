// FUEL — app UI + flows.
import * as S from './store.js';
import * as OFF from './off.js';
import * as PLAIN from './plains.js';
import * as CH from './charts.js';
import * as SY from './sync.js';
import { dayIdFor, PROGRAMS, PROGRAM_LIST, EX_LIB, exGroup } from './programs.js';
import * as ABK from './autobak.js';
import * as NET from './net.js';
import { savePinCache, pinRecord } from './offlineauth.js';
import { FUEL_RECIPES } from './recipes.js';
import { fireEvent } from './analytics.js';
import { calcCalories, macroSplit, ACTIVITY_MULT, ACTIVITY_LABELS } from './calcalc.js';

const $ = (q, r = document) => r.querySelector(q);
const $$ = (q, r = document) => [...r.querySelectorAll(q)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const vib = (ms) => { try { navigator.vibrate?.(ms); } catch {} };
const fmt = (n, d = 0) => Number(n ?? 0).toLocaleString('en-AU', { maximumFractionDigits: d, minimumFractionDigits: 0 });
// parse a numeric input field: a genuine 0 stays 0 (a measured-zero macro must
// not be stored as null); empty/invalid is null
const pNum = (s) => { const n = parseFloat(s); return isFinite(n) ? n : null; };

const MEAL_META = {
  breakfast: { label: 'Breakfast', icon: 'i-sunrise' },
  lunch: { label: 'Lunch', icon: 'i-sun' },
  dinner: { label: 'Dinner', icon: 'i-moon' },
  snacks: { label: 'Snacks', icon: 'i-bolt' },
};

/* ══════════ init ══════════ */
let selDate = S.dayKey(); // the day being viewed/edited (day navigation)
let histMetric = 'kcal'; // history chart metric: kcal | protein
let quickCache = []; // quick-add chips resolve their food via this (frequent + fits)
let health = { tg: false, sync: false }; // server capabilities (/api/health) — read by Settings panels
const isToday = () => selDate === S.dayKey();

/* fruit & veg name dictionaries — MUST live above seedDemo()/renderToday()
   (module-load renders Today before later consts exist — TDZ crash otherwise) */
const VEG_NAMES = ['broccoli', 'cauliflower', 'cabbage', 'carrot', 'spinach', 'kale', 'lettuce', 'salad', 'greens',
  'tomato', 'zucchini', 'cucumber', 'capsicum', 'pepper', 'onion', 'garlic', 'pumpkin', 'potato', 'sweet potato',
  'bean', 'beans', 'pea', 'peas', 'corn', 'celery', 'mushroom', 'beetroot', 'silverbeet', 'asparagus', 'eggplant',
  'brussels', 'leek', 'snow pea', 'bok choy', 'choy', 'avocado', 'squash', 'radish', 'turnip', 'parsnip', 'chilli',
  'zoodles', 'coleslaw', 'kimchi', 'sauerkraut', 'pickle', 'olive', 'lentil', 'chickpea', 'tofu', 'edamame', 'tempeh'];
const FRUIT_NAMES = ['apple', 'banana', 'orange', 'mandarin', 'mango', 'strawberr', 'blueberr', 'raspberr', 'blackberr',
  'berr', 'grape', 'pineapple', 'watermelon', 'rockmelon', 'melon', 'peach', 'nectarine', 'plum', 'apricot', 'cherr',
  'pear', 'kiwi', 'passionfruit', 'lychee', 'papaya', 'pawpaw', 'lemon', 'lime', 'grapefruit', 'fig', 'date', 'prune',
  'raisin', 'sultana', 'cranberr', 'pomegranate', 'mangosteen', 'dragonfruit', 'durian', 'guava'];

let fastSelPreset = '16:8';
let fastTimer = null;
let foodCat = 'all'; // v59 — food section category filter

const APP_BUILD = 'v74';

/* ── FUEL Pro entitlement (v67) ─────────────────────────────────────────
   plan arrives on /api/auth/me + the login/register responses
   (window.__fuelUser.plan). Demo mode (?demo=1) has no account at all, so it
   is treated as Pro — the seeded demo suites must stay unaffected by gating. */
const planOf = () => (window.__fuelDemo ? 'pro' : (window.__fuelUser?.plan || 'free'));
const isPro = () => planOf() === 'pro';
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // false on a first-ever install: that worker's clients.claim() is not an "update"
  let swControlled = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // a NEW worker took over this open page — the page itself is still the old build
    if (!swControlled) { swControlled = true; return; }
    const bar = $('#update-bar');
    if (bar) { bar.hidden = false; }
  });
  const checkForUpdate = () => navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
  // returning to the app is the moment an update should land, not a day later
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  window.__fuelCheckUpdate = checkForUpdate;
}
const DEMO = new URLSearchParams(location.search).get('demo') === '1';
if (DEMO) seedDemo();

// data-safety boot: probe storage; if this device has NO data (fresh install / wiped
// storage / new phone) restore it from the on-device mirror or the automatic backup
// BEFORE the first render. Never overwrites a device that already has data.
ABK.bindState(() => S.getState());
ABK.boot({ demo: DEMO })
  .then((r) => {
    renderAll();
    fireEvent('app_open'); // privacy-safe usage event — name only
    if (NET.isOnline()) flushPendingBackups(); // pushes owed from an offline stint
    if (r && r.restoredFrom === 'cloud') toast('Welcome back — your data was restored from backup');
    else if (r && r.restoredFrom === 'device') toast('Data restored from this device\'s backup');
  })
  .catch((e) => { console.error('[app] boot failed', e && e.message); renderAll(); });

/* ── offline mode (v71): banner + flush-on-reconnect ──────────────────────
   Logging/training/History all work with no signal (state lives on this
   phone). The banner says so; when the network returns, any backup pushes
   that failed while offline are sent again. */
function setOfflineBar(show) { const b = $('#offline-bar'); if (b) b.hidden = !show; }
function flushPendingBackups() {
  const st = S.getState();
  const abkMeta = ABK.meta();
  if (abkMeta.pending || abkMeta.err) ABK.pushNow(st);
  const key = S.getSetting('syncKey');
  if (key && SY.syncMeta().pending) SY.pushBackup(st, key).catch(() => {});
}
window.addEventListener('offline', () => setOfflineBar(true));
window.addEventListener('online', () => {
  setOfflineBar(false);
  flushPendingBackups();
  toast('Back online — syncing your changes');
});
if (NET.isOffline()) setOfflineBar(true);

/* AI features need a server — say so instead of a confusing failure */
function aiFail(e, label) {
  if (NET.isOffline()) toast(`You're offline — ${label} needs a connection`, 'i-x');
  else toast(String(e.message || e).slice(0, 80), 'i-x');
}
$('#btn-fab').addEventListener('click', openAddSheet);
$('#btn-date').addEventListener('click', openDaySheet);
$('#daynav-pill').addEventListener('click', () => setDay(S.dayKey()));
$('#chip-weight').addEventListener('click', weightModal);
$('#week-panel').addEventListener('click', () => switchView('history'));
$('#nudge').addEventListener('click', () => {
  const a = $('#nudge').dataset.nact;
  if (a === 'train') switchView('train');
  else if (a === 'add') openAddSheet();
  else if (a === 'quick') { switchView('today'); $('#quick-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
});
$('#hist-metrics').addEventListener('click', (e) => {
  const b = e.target.closest('[data-metric]');
  if (!b) return;
  histMetric = b.dataset.metric;
  renderHistory();
  vib(5);
});
$('#history-list').addEventListener('click', (e) => {
  const row = e.target.closest('[data-day]');
  if (row) navigateToDay(row.dataset.day);
});
$$('.tab').forEach((t) => t.addEventListener('click', () => switchView(t.dataset.view)));

/* ── goals & AI coach ── */
let coachBusy = false;
let weeklyBusy = false;
let mpBusy = false;
let goalsFrom = 'settings';

$('#btn-open-goals').addEventListener('click', () => { goalsFrom = 'settings'; switchView('goals'); });
$('#btn-open-calcalc').addEventListener('click', () => openCalCalc());

$('#goals-body').addEventListener('click', (e) => {
  const t = e.target;
  const asp = t.closest('[data-aspir]');
  if (asp) {
    const a = asp.dataset.aspir;
    S.setProfile({ aspir: a, ...GOAL_DEFAULTS[a] });
    renderGoals(); vib(6); return;
  }
  if (t.closest('[data-goals-back]')) { renderSettings(); switchView(goalsFrom); return; }
  if (t.closest('#btn-set-cals')) {
    const inp = $('#goal-cals');
    const k = Math.round(Number(inp && inp.value) || 0);
    if (k < 800 || k > 8000) { toast('Enter a target between 800 and 8,000 kcal', 'i-x'); return; }
    S.setManualKcal(k);
    renderToday(); renderGoals(); vib(10);
    toast(`Calorie target locked — ${fmt(k)} kcal`);
    return;
  }
  if (t.closest('#btn-open-calcalc')) { openCalCalc(); return; }
  if (t.closest('#btn-clear-cals')) {
    S.clearKcalLock();
    const tt = S.computeTargets(S.getState().profile);
    S.setGoals({ kcal: tt.kcal, protein: tt.protein, carbs: tt.carbs, fat: tt.fat });
    renderToday(); renderGoals(); vib(6);
    toast(`Back to the calculator — ${fmt(tt.kcal)} kcal`);
    return;
  }
  if (t.closest('#btn-ask-coach')) { if (!isPro()) { showProUpsell(); return; } if (!coachBusy) askCoach(); return; }
  if (t.closest('#btn-apply-targets')) { applyCoachPlan(); return; }
  if (t.closest('#btn-apply-program')) { applyCoachProgram(); return; }
  if (t.closest('#btn-run-weekly') || t.closest('#btn-ask-weekly')) { if (!isPro()) { showProUpsell(); return; } if (!weeklyBusy) runWeekly(false); return; }
  if (t.closest('#btn-build-full')) { if (!isPro()) { showProUpsell(); return; } if (!mpBusy) runMealPlan(S.getSetting('mealPlan')?.mode && t.closest('.plan-foot') ? S.getSetting('mealPlan').mode : 'full'); return; }
  if (t.closest('#btn-build-left')) { if (!isPro()) { showProUpsell(); return; } if (!mpBusy) runMealPlan('left'); return; }
  const mpAdd = t.closest('[data-mp-add]');
  if (mpAdd) { addMealPlan(mpAdd.dataset.mpAdd); return; }
  if (t.closest('#btn-mp-add-all')) { addMealPlan('all'); return; }
  const wt = t.closest('[data-wtweak]');
  if (wt) { applyWeeklyTweak(+wt.dataset.wtweak); return; }
});

$('#goals-body').addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'goal-target') S.setProfile({ targetWeight: t.value ? Math.round(+t.value * 10) / 10 : null });
  else if (t.id === 'goal-rate') S.setProfile({ rate: +t.value || 0.5 });
  else if (t.id === 'goal-cals') return; // applied by the Set button — a re-render here would wipe what you typed
  else if (t.id === 'goal-notes') S.setProfile({ notes: t.value.slice(0, 400) });
  else return;
  renderGoals();
});

maybeWeeklyCheckin();

/* ══════════ day navigation ══════════ */
const DAY_MS = 864e5;

function setDay(key, opts = {}) {
  const today = S.dayKey();
  if (key > today) key = today; // ISO keys compare lexically — never navigate past today
  selDate = key;
  renderToday();
  if (!opts.silent) vib(6);
}

function navigateToDay(key) {
  setDay(key, { silent: true });
  switchView('today');
}

function shiftKey(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  return S.dayKey(new Date(y, m - 1, d + delta));
}

function openDaySheet() {
  const today = S.dayKey();
  const yest = S.daysAgoKey(1);
  const week = [];
  for (let i = 0; i < 7; i++) week.push(S.daysAgoKey(i));

  const strip = week
    .map((k) => {
      const [y, m, d] = k.split('-').map(Number);
      const wd = new Date(y, m - 1, d).toLocaleDateString('en-AU', { weekday: 'short' });
      const any = S.MEALS.some((mm) => (S.getState().logs[k]?.meals?.[mm] || []).length);
      return `<button class="daycell${k === selDate ? ' sel' : ''}" data-day="${k}" type="button" aria-label="${S.fmtDate(k)}">
        <span class="dc-wd">${wd}</span><span class="dc-d">${d}</span>${any ? '<span class="dc-dot"></span>' : ''}
      </button>`;
    })
    .join('');

  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Jump to a day</div>
    </div>
    <div class="daynav-row">
      <button class="daynav-arrow" data-prev type="button" aria-label="Previous day"><svg class="flip"><use href="#i-chev"/></svg></button>
      <div class="daynav-label" id="dn-label">${S.fmtDate(selDate)}</div>
      <button class="daynav-arrow" data-next type="button" aria-label="Next day" ${selDate >= today ? 'disabled' : ''}><svg><use href="#i-chev"/></svg></button>
    </div>
    <div class="day-strip">${strip}</div>
    <div class="daynav-quick">
      <button class="qty-preset${selDate === today ? ' sel' : ''}" data-today type="button">Today</button>
      <button class="qty-preset${selDate === yest ? ' sel' : ''}" data-yest type="button">Yesterday</button>
    </div>
    <label class="field"><span>Or pick a date</span><input id="dn-input" type="date" max="${today}" value="${selDate}"></label>
    <p class="nutri-note">Log or fix anything for that day — the ring and totals follow along.</p>
  `);

  const sync = (cur) => {
    $('#dn-label', wrap).textContent = S.fmtDate(cur);
    $$('[data-day]', wrap).forEach((b) => b.classList.toggle('sel', b.dataset.day === cur));
    $('[data-next]', wrap).disabled = cur >= today;
    $('#dn-input', wrap).value = cur;
    $('[data-today]', wrap).classList.toggle('sel', cur === today);
    $('[data-yest]', wrap).classList.toggle('sel', cur === yest);
  };

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-prev]')) { setDay(shiftKey(selDate, -1), { silent: true }); sync(selDate); vib(5); return; }
    if (e.target.closest('[data-next]')) { if (selDate < today) { setDay(shiftKey(selDate, 1), { silent: true }); sync(selDate); vib(5); } return; }
    const cell = e.target.closest('[data-day]');
    if (cell) { setDay(cell.dataset.day); close(); return; }
    if (e.target.closest('[data-today]')) { setDay(today); close(); return; }
    if (e.target.closest('[data-yest]')) { setDay(yest); close(); return; }
  });
  $('#dn-input', wrap).addEventListener('change', (e) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) { setDay(e.target.value); close(); }
  });
}

function switchView(v) {
  if (v === 'coach' && !isPro()) { showProUpsell(); return; } // FUEL Pro — v67
  $$('.view').forEach((s) => s.classList.toggle('active', s.id === 'view-' + v));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  vib(6);
  // privacy-safe usage event — tab names only (goals lives under Settings)
  const TAB_EV = { today: 'tab_today', train: 'tab_train', history: 'tab_history', recovery: 'tab_recovery', food: 'tab_food', settings: 'tab_settings', goals: 'tab_settings' };
  if (TAB_EV[v]) fireEvent(TAB_EV[v]);
  if (v === 'history') { renderHistory(); renderConsistency(); }
  if (v === 'settings') renderSettings();
  if (v === 'today') { renderWeek(); renderRecoveryChip(); }
  if (v === 'goals') renderGoals();
  if (v === 'coach') renderCoach();
  if (v === 'recovery') renderRecovery();
  if (v === 'food') renderFood();
}

/* ══════════ today render ══════════ */
function renderAll() {
  applyTheme(S.getSetting('theme') || 'classic');
  renderToday();
  renderSettings();
  renderCoachTeaser();
  renderCheckinCard();
}

function mealForNow() {
  const h = new Date().getHours();
  if (h < 10.5) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 21) return 'dinner';
  return 'snacks';
}

function renderToday() {
  const t = S.dayTotals(selDate);
  const g = S.getState().goals;
  const left = g.kcal - t.kcal;

  // day chip + past-day banner
  $('#topbar-date').textContent = S.fmtDate(selDate);
  $('#btn-date').classList.toggle('past', !isToday());
  $('#daynav-pill').hidden = isToday();
  $('#dayview-date').textContent = S.fmtDate(selDate);

  const n = isToday() ? buildNudge() : null;
  const nb = $('#nudge');
  nb.hidden = !n;
  if (n) { $('#nudge-ico').textContent = n.ico; $('#nudge-txt').textContent = n.txt; nb.dataset.nact = n.act; }

  countUp($('#kcal-eaten'), t.kcal);
  $('#kcal-left').textContent = left >= 0 ? fmt(left) : `+${fmt(-left)}`;
  $('#kcal-goal').textContent = fmt(g.kcal);

  const circ = 2 * Math.PI * 104;
  const frac = Math.min(t.kcal / g.kcal, 1);
  const ring = $('#ring-progress');
  ring.style.strokeDasharray = circ;
  ring.style.strokeDashoffset = circ * (1 - frac) + 0.001;
  ring.classList.toggle('over', t.kcal > g.kcal);

  const mset = [['prot', t.p, g.protein], ['carbs', t.c, g.carbs], ['fat', t.f, g.fat]];
  for (const [k, v, goal] of mset) {
    $('#m-' + k + '-val').textContent = fmt(Math.round(v));
    $('#m-' + k + '-bar').style.width = Math.min((v / goal) * 100, 100) + '%';
    const goalEl = $('#m-' + k + '-val').parentElement.querySelector('.macro-goal');
    if (goalEl) goalEl.textContent = ` / ${fmt(goal)}g`;
  }

  const st = S.streak();
  $('#streak-val').textContent = `${st} day${st === 1 ? '' : 's'} streak`;
  $('#weight-val').textContent = `${S.getState().profile.weight} kg`;

  const log = S.dayLog(selDate);
  const mealsEl = $('#meals');
  mealsEl.innerHTML = S.MEALS.map((m) => {
    const meta = MEAL_META[m];
    const items = log.meals[m];
    const mk = items.reduce((a, e) => a + (e.kcal || 0), 0);
    const rows = items
      .map(
        (e) => `<div class="mi" data-meal="${m}" data-id="${e.id}">
        <div class="mi-main"><div class="mi-name">${esc(e.name)}${e.est ? ' <span class="est-tag" title="Estimated from a photo — approximate only">≈</span>' : ''}</div><div class="mi-sub">${esc(e.qtyLabel || '')}${e.brand ? ' · ' + esc(e.brand) : ''}</div></div>
        <div class="mi-kcal">${e.est ? '≈' : ''}${fmt(e.kcal)}</div>
        <button class="mi-del" data-del type="button" aria-label="Remove"><svg><use href="#i-trash"/></svg></button>
      </div>`
      )
      .join('');
    return `<div class="meal">
      <div class="meal-head">
        <div class="meal-ico"><svg><use href="#${meta.icon}"/></svg></div>
        <div class="meal-info"><div class="meal-name">${meta.label}</div><div class="meal-sub">${items.length ? `${items.length} item${items.length > 1 ? 's' : ''} · ${fmt(mk)} kcal` : 'Nothing logged'}</div></div>
        <div class="meal-kcal">${mk ? fmt(mk) : ''}</div>
        ${items.length ? `<button class="meal-save" data-savecl="${m}" type="button" aria-label="Save as usual"><svg><use href="#i-bookmark"/></svg></button>` : ''}
        <button class="meal-add" data-add-meal="${m}" type="button"><svg><use href="#i-plus"/></svg></button>
      </div>
      ${items.length ? `<div class="meal-items">${rows}</div>` : ''}
    </div>`;
  }).join('');
  renderDailyFeel();
  renderFvTally();
  renderRecoveryChip();
  renderQuick();
  renderWeek();
}

let feelExpanded = false;
function feelTone(n) { return n <= 3 ? 'low' : n >= 7 ? 'high' : 'mid'; }
function renderDailyFeel() {
  const el = $('#daily-feel');
  if (!el) return;
  const val = S.dailyFeel(selDate);
  if (val != null && !feelExpanded) {
    el.innerHTML = `<button class="feel-chip ${feelTone(val)}" data-feel-open type="button">
      <span>${isToday() ? "Today's feel" : 'Day feel'}</span>
      <b>${val}/10</b>
      <span class="feel-edit muted">tap to change</span>
    </button>`;
    return;
  }
  const btns = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) =>
    `<button class="feel-btn ${feelTone(n)}${val === n ? ' on' : ''}" data-dfeel="${n}" type="button">${n}</button>`
  ).join('');
  el.innerHTML = `<div class="feel-card">
    <div class="feel-head"><span>${isToday() ? "How's today feeling?" : 'How did this day feel?'}</span><span class="muted">1 bad · 10 great</span></div>
    <div class="feel-scale">${btns}</div>
  </div>`;
}

$('#daily-feel')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-feel-open]')) { feelExpanded = true; renderDailyFeel(); return; }
  const b = e.target.closest('[data-dfeel]');
  if (!b) return;
  const n = +b.dataset.dfeel;
  S.setDailyFeel(n, selDate);
  feelExpanded = false;
  vib(8);
  renderDailyFeel();
  toast(`Daily feel logged: ${n}/10`);
});

/* ══════════ fruit & veg tally (deterministic, no AI) ══════════ */

function fvMatches(name) {
  const n = ` ${String(name || '').toLowerCase().replace(/[^a-z ]/g, ' ')} `;
  const has = (arr) => arr.some((k) => n.includes(` ${k}`));
  return { veg: has(VEG_NAMES), fruit: has(FRUIT_NAMES) };
}

function fvForDay(key) {
  const day = (S.getState().logs || {})[key];
  const meals = (day && day.meals) || {};
  let veg = 0, fruit = 0;
  const foods = [];
  for (const rows of Object.values(meals)) {
    for (const e of rows || []) {
      const m = fvMatches(e && e.name);
      if (!m.veg && !m.fruit) continue;
      if (m.veg) veg++;
      if (m.fruit) fruit++;
      foods.push(String(e.name));
    }
  }
  return { veg, fruit, foods };
}

function renderFvTally() {
  const el = $('#fv-tally');
  if (!el) return;
  const { veg, fruit, foods } = fvForDay(selDate);
  const pct = (n, goal) => Math.min(100, Math.round((n / goal) * 100));
  el.innerHTML = `
    <div class="fv-head"><b>Fruit &amp; veg</b><span class="muted sm">${veg}/5 serves veg · ${fruit}/2 fruit</span></div>
    <div class="fv-rows">
      <div class="fv-row"><span class="fv-name">🥦 Veg</span><div class="fv-bar"><i style="width:${pct(veg, 5)}%"></i></div><b class="fv-num">${veg}/5</b></div>
      <div class="fv-row"><span class="fv-name">🍓 Fruit</span><div class="fv-bar"><i style="width:${pct(fruit, 2)}%"></i></div><b class="fv-num">${fruit}/2</b></div>
    </div>
    ${foods.length
      ? `<p class="muted sm fv-list">Counted: ${foods.slice(0, 8).map(esc).join(' · ')}${foods.length > 8 ? ' …' : ''}</p>`
      : `<p class="muted sm">Nothing counted yet — log a veg or fruit serve and it shows up here.</p>`}`;
}

/* ══════════ quick feel (energy / mood / soreness / hunger) ══════════ */
function renderQuickFeel() {
  const el = $('#quick-feel');
  if (!el) return;
  const c = S.getCheckin(selDate) || {};
  el.innerHTML = `
    <div class="qf-head"><b>${isToday() ? "Today's feel" : 'Feel this day'}</b><span class="muted sm">tap to log · feeds Coach</span></div>
    <div class="qf-grid">
      ${S.CHECKIN_SCALES.map((sc) => `
        <div class="qf-scale" data-qscale="${sc.key}">
          <span class="qf-label">${sc.label}</span>
          <div class="qf-dots">${[1, 2, 3, 4, 5].map((n) => `<button class="qf-dot${c[sc.key] === n ? ' sel' : ''}" data-qscore="${n}" type="button" aria-label="${sc.label} ${n}">${n}</button>`).join('')}</div>
        </div>`).join('')}
    </div>`;
}

$('#quick-feel')?.addEventListener('click', (e) => {
  const dot = e.target.closest('[data-qscore]');
  if (!dot) return;
  const cell = dot.closest('[data-qscale]');
  const k = cell.dataset.qscale;
  const n = Number(dot.dataset.qscore);
  const c = S.getCheckin(selDate) || {};
  c[k] = n;
  S.logCheckin(selDate, c);
  vib(6);
  renderQuickFeel();
  renderCheckinCard();
  renderRecoveryChip();
  toast(`${cell.querySelector('.qf-label').textContent} ${n}/5 logged`);
});

/* ══════════ sleep tracking (v57) ══════════ */
function renderSleepPanel() {
  const el = $('#sleep-panel');
  if (!el) return;
  const c = S.getCheckin(selDate) || {};
  const hrs = typeof c.sleepHours === 'number' ? c.sleepHours : null;
  const qual = typeof c.sleepQuality === 'number' ? c.sleepQuality : null;
  el.innerHTML = `
    <div class="sl-head"><b>😴 ${isToday() ? "Last night's sleep" : 'Sleep'}</b><span class="muted sm">${hrs ? `${hrs} h logged` : 'tap to log · feeds Coach'}</span></div>
    <div class="sl-row">
      <div class="sl-step">
        <button class="sl-btn" data-sl-delta="-0.5" type="button" aria-label="Minus 30 min">−</button>
        <span class="sl-val">${hrs ? `${hrs}h` : '—'}</span>
        <button class="sl-btn" data-sl-delta="0.5" type="button" aria-label="Plus 30 min">+</button>
      </div>
      <div class="sl-chips">
        ${[6, 7, 7.5, 8, 9].map((v) => `<button class="sl-chip${hrs === v ? ' sel' : ''}" data-sl-set="${v}" type="button">${v}h</button>`).join('')}
      </div>
    </div>
    <div class="sl-qual">
      <span class="qf-label">Quality</span>
      <div class="qf-dots">${[1, 2, 3, 4, 5].map((n) => `<button class="qf-dot${qual === n ? ' sel' : ''}" data-sl-qual="${n}" type="button" aria-label="Sleep quality ${n}">${n}</button>`).join('')}</div>
    </div>`;
}

$('#sleep-panel')?.addEventListener('click', (e) => {
  const c = S.getCheckin(selDate) || {};
  const setB = e.target.closest('[data-sl-set]');
  if (setB) {
    const v = Number(setB.dataset.slSet);
    S.logCheckin(selDate, { ...c, sleepHours: v });
    vib(6);
    renderSleepPanel();
    renderRecoveryChip();
    toast(`Sleep ${v}h logged`);
    return;
  }
  const dB = e.target.closest('[data-sl-delta]');
  if (dB) {
    const cur = typeof c.sleepHours === 'number' ? c.sleepHours : 7;
    const next = Math.max(0.5, Math.min(16, Math.round((cur + Number(dB.dataset.slDelta)) * 2) / 2));
    S.logCheckin(selDate, { ...c, sleepHours: next });
    vib(6);
    renderSleepPanel();
    renderRecoveryChip();
    toast(`Sleep ${next}h logged`);
    return;
  }
  const qB = e.target.closest('[data-sl-qual]');
  if (qB) {
    const n = Number(qB.dataset.slQual);
    S.logCheckin(selDate, { ...c, sleepQuality: n });
    vib(6);
    renderSleepPanel();
    renderRecoveryChip();
    toast(`Sleep quality ${n}/5 logged`);
  }
});

/* ══════════ fasting timer (v57) ══════════ */
function fastStage(elapsedH) {
  if (elapsedH < 4) return 'Digesting';
  if (elapsedH < 12) return 'Blood sugar steady';
  if (elapsedH < 18) return 'Fat-burning';
  if (elapsedH < 24) return 'Ketosis';
  if (elapsedH < 48) return 'Autophagy';
  return 'Deep fast';
}

function fmtFastClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function renderFastPanel() {
  const el = $('#fast-panel');
  if (!el) return;
  if (fastTimer) { clearInterval(fastTimer); fastTimer = null; }
  const f = S.getFasting();
  const doneCount = (f.history || []).filter((h) => h.completed).length;

  if (!f.active) {
    const sel = S.FAST_PRESETS.find((p) => p.id === fastSelPreset) || S.FAST_PRESETS[1];
    el.innerHTML = `
      <div class="fp-head"><b>⏱️ Fasting</b><span class="muted sm">${doneCount ? `${doneCount} completed` : 'Pick a fast to start'}</span></div>
      <div class="fp-presets">
        ${S.FAST_PRESETS.map((p) => `<button class="fp-pre${p.id === sel.id ? ' sel' : ''}" data-fp-pre="${p.id}" type="button"><b>${p.label}</b><span>${p.sub}</span></button>`).join('')}
      </div>
      <button class="btn-primary wide" data-fp-start type="button">Start ${sel.label} fast (${sel.hours}h)</button>`;
    return;
  }

  const drawActive = () => {
    const a = S.getFasting().active;
    if (!a) { renderFastPanel(); renderRecoveryChip(); return; }
    const elapsedMs = Math.max(0, Date.now() - a.startedAt);
    const targetMs = a.targetHours * 36e5;
    const elapsedH = elapsedMs / 36e5;
    const pct = Math.min(100, Math.round((elapsedMs / targetMs) * 100));
    const remMs = Math.max(0, targetMs - elapsedMs);
    const hit = elapsedMs >= targetMs;
    const endDt = new Date(a.startedAt + targetMs);
    const endStr = endDt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    renderRecoveryChip();
    el.innerHTML = `
      <div class="fp-head"><b>⏱️ Fasting · ${esc(a.preset)}</b><span class="muted sm">${hit ? 'Goal reached! 🎉' : `Goal ${endStr}`}</span></div>
      <div class="fp-active">
        <div class="fp-clock">
          <span class="fp-time">${fmtFastClock(elapsedMs)}</span>
          <span class="fp-stage">${fastStage(elapsedH)}</span>
        </div>
        <div class="fp-bar"><i style="width:${pct}%"></i></div>
        <div class="fp-meta">
          <span>${pct}% of ${a.targetHours}h</span>
          <span>${hit ? `+${fmtFastClock(elapsedMs - targetMs)} over` : `${fmtFastClock(remMs)} left`}</span>
        </div>
        <div class="fp-actions">
          <button class="btn-primary sm" data-fp-end type="button">End &amp; save fast</button>
          <button class="btn ghost sm" data-fp-cancel type="button">Cancel</button>
        </div>
      </div>`;
  };
  drawActive();
  fastTimer = setInterval(drawActive, 1000);
}

$('#fast-panel')?.addEventListener('click', (e) => {
  const pre = e.target.closest('[data-fp-pre]');
  if (pre) {
    fastSelPreset = pre.dataset.fpPre;
    renderFastPanel();
    return;
  }
  if (e.target.closest('[data-fp-start]')) {
    const sel = S.FAST_PRESETS.find((p) => p.id === fastSelPreset) || S.FAST_PRESETS[1];
    S.startFast(sel.id, sel.hours);
    vib(8);
    renderFastPanel();
    renderRecoveryChip();
    toast(`${sel.label} fast started`);
    return;
  }
  if (e.target.closest('[data-fp-end]')) {
    const rec = S.endFast();
    vib([20, 40, 20]);
    renderFastPanel();
    renderRecoveryChip();
    if (rec) toast(`Fast saved: ${rec.actualHours}h (${rec.preset})`);
    return;
  }
  if (e.target.closest('[data-fp-cancel]')) {
    S.cancelFast();
    renderFastPanel();
    renderRecoveryChip();
    toast('Fast cancelled');
  }
});

/* ══════════ recovery view (v58) ══════════ */
function renderRecovery() {
  renderSleepPanel();
  renderFastPanel();
  renderQuickFeel();
  renderRecoveryChip();
}

function renderRecoveryChip() {
  const el = $('#recovery-chip');
  const sub = $('#recovery-chip-sub');
  if (!el || !sub) return;
  const c = S.getCheckin(selDate) || {};
  const hrs = typeof c.sleepHours === 'number' ? c.sleepHours : null;
  const f = S.getFasting();
  let fastTxt = 'No fast running';
  if (f.active) {
    const a = f.active;
    const elapsedMs = Math.max(0, Date.now() - a.startedAt);
    const remMs = Math.max(0, a.targetHours * 36e5 - elapsedMs);
    fastTxt = `${fmtFastClock(remMs)} left`;
  } else {
    const doneCount = (f.history || []).filter((h) => h.completed).length;
    if (doneCount) fastTxt = `${doneCount} fast${doneCount === 1 ? '' : 's'} done`;
  }
  sub.textContent = `😴 ${hrs != null ? `${hrs}h` : '—'} · ⏱️ ${fastTxt}`;
}

$('#recovery-chip')?.addEventListener('click', () => switchView('recovery'));

/* ══════════ recipes from ingredients (v55) ══════════ */
let recipePicks = [];
let recipeResults = [];

function recentFoodChips() {
  const map = new Map();
  for (const d of S.recentDays(7)) {
    const day = (S.getState().logs || {})[d.key];
    for (const rows of Object.values((day && day.meals) || {})) {
      for (const e of rows || []) {
        const name = String((e && e.name) || '').trim();
        if (name) map.set(name, (map.get(name) || 0) + 1);
      }
    }
  }
  return Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 16).map(([n]) => n);
}

function recipeModal() {
  recipePicks = [];
  recipeResults = [];
  const chips = recentFoodChips();
  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-rc-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Cook with what you've got</div>
    </div>
    <p class="muted sm" style="margin:2px 0 8px">Tap your ingredients — I'll suggest 2-3 quick recipes that fit your goals and the season.</p>
    <div class="rc-chips" id="rc-chips"></div>
    <form id="rc-add" style="display:flex;gap:6px;margin:10px 0 6px">
      <input id="rc-input" placeholder="Add another ingredient…" maxlength="40" autocomplete="off" style="flex:1">
      <button class="btn-primary sm" type="submit">+ Add</button>
    </form>
    <button class="btn-primary wide" id="rc-go" type="button">Suggest recipes</button>
    <div id="rc-out"></div>
  `);

  const renderChips = () => {
    const el = wrap.querySelector('#rc-chips');
    el.innerHTML = chips.map((c) => `<button class="rc-chip${recipePicks.includes(c) ? ' sel' : ''}" data-rc-chip="${esc(c)}" type="button">${esc(c)}</button>`).join('')
      + recipePicks.filter((p) => !chips.includes(p)).map((c) => `<button class="rc-chip sel" data-rc-chip="${esc(c)}" type="button">${esc(c)}</button>`).join('');
    if (!el.innerHTML) el.innerHTML = '<span class="muted sm">Nothing logged in the last 7 days — type ingredients below.</span>';
  };
  renderChips();

  wrap.querySelector('#rc-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rc-chip]');
    if (!b) return;
    const name = b.dataset.rcChip;
    recipePicks = recipePicks.includes(name) ? recipePicks.filter((p) => p !== name) : [...recipePicks, name];
    renderChips();
  });

  wrap.querySelector('#rc-add').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = wrap.querySelector('#rc-input');
    const v = inp.value.trim();
    if (!v) return;
    if (recipePicks.length >= 10) { toast('10 ingredients max'); return; }
    if (!recipePicks.includes(v)) recipePicks.push(v);
    inp.value = '';
    renderChips();
  });

  wrap.querySelector('#rc-go').addEventListener('click', async () => {
    const go = wrap.querySelector('#rc-go');
    const out = wrap.querySelector('#rc-out');
    if (!recipePicks.length) { toast('Pick at least one ingredient first'); return; }
    go.disabled = true;
    go.textContent = 'Cooking…';
    out.innerHTML = '<div class="rc-loading">Whipping up ideas…</div>';
    const st = S.getState();
    const { month, items: inSeason } = seasonalList();
    const payload = {
      ingredients: recipePicks,
      kcal: st.goals.kcal,
      protein: st.goals.protein,
      region: seasonalZone(),
      season: { month, inSeason },
    };
    try {
      const r = await fetch('/api/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok || !j.result) throw new Error(j.message || 'Recipe engine failed');
      recipeResults = j.result.recipes || [];
      if (!recipeResults.length) throw new Error('No recipes came back — try different ingredients');
      fireEvent('recipe_ideas');
      out.innerHTML = recipeResults.map((rec, i) => `
        <div class="rc-recipe">
          <div class="rc-r-head"><b>${esc(rec.title)}</b><span class="muted sm">serves ${rec.serves} · ${rec.kcal} kcal</span></div>
          <div class="rc-macros">P ${rec.p}g · C ${rec.c}g · F ${rec.f}g</div>
          <div class="rc-ing">${rec.ingredients.map(esc).join(' · ')}</div>
          <p class="rc-method">${esc(rec.method)}</p>
          <div class="rc-log-row">
            <select class="rc-meal" data-rc-meal="${i}">${S.MEALS.map((m) => `<option value="${m}"${m === 'dinner' ? ' selected' : ''}>${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}</select>
            <button class="btn-primary sm" data-rc-log="${i}" type="button">Log it</button>
          </div>
        </div>`).join('');
    } catch (err) {
      if (NET.isOffline()) out.innerHTML = '<p class="rc-err">You\'re offline — recipes need a connection.</p>';
      else out.innerHTML = `<p class="rc-err">${esc(err.message || 'Could not dream up recipes right now')}</p>`;
    } finally {
      go.disabled = false;
      go.textContent = 'Suggest recipes';
    }
  });

  wrap.querySelector('#rc-out').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rc-log]');
    if (!b) return;
    const i = Number(b.dataset.rcLog);
    const rec = recipeResults[i];
    if (!rec) return;
    const meal = wrap.querySelector(`[data-rc-meal="${i}"]`)?.value || 'dinner';
    // pass selDate — the old bare addEntry wrote to TODAY even while a past
    // day was on screen (and the past-day view was never re-rendered)
    S.addEntry(meal, { name: rec.title, kcal: rec.kcal, p: rec.p, c: rec.c, f: rec.f }, selDate);
    fireEvent('log_food');
    b.textContent = 'Logged ✓';
    b.disabled = true;
    vib(8);
    toast(`${rec.title} logged to ${meal}${isToday() ? '' : ' · ' + S.fmtDate(selDate)}`);
    if (isToday()) renderToday();
  });

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-rc-close]')) wrap.remove();
  });
}

$('#recipe-card')?.addEventListener('click', () => { if (!isPro()) { showProUpsell(); return; } recipeModal(); });

/* ══════════ food section: recipe pack (v59) ══════════ */
function renderFood() {
  const sec = $('#food-section');
  if (!sec) return;
  const cats = ['all', ...new Set(FUEL_RECIPES.map((r) => r.cat))];
  $('#food-cats').innerHTML = cats
    .map((c) => `<button class="food-cat${foodCat === c ? ' sel' : ''}" data-food-cat="${c}" type="button">${c === 'all' ? 'All' : c[0].toUpperCase() + c.slice(1)}</button>`)
    .join('');
  renderFoodGrid();
}

function renderFoodGrid() {
  const list = FUEL_RECIPES.filter((r) => foodCat === 'all' || r.cat === foodCat);
  const grid = $('#food-grid');
  if (!grid) return;
  grid.innerHTML = list
    .map(
      (r) => `<button class="food-card" data-food-id="${r.id}" data-food-cat="${r.cat}" type="button">
        <span class="food-emoji">${r.emoji}</span>
        <b class="food-name">${esc(r.name)}</b>
        <span class="food-mac">${r.kcal} kcal · P${r.p} C${r.c} F${r.f}</span>
        <span class="food-meta muted">${r.serves} serve${r.serves > 1 ? 's' : ''} · ${r.mins} min</span>
      </button>`
    )
    .join('');
}

function foodRecipeModal(r) {
  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-fr-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">${r.emoji} ${esc(r.name)}</div>
    </div>
    <div class="fr-macros"><span>${r.kcal} kcal</span><span>P ${r.p}g</span><span>C ${r.c}g</span><span>F ${r.f}g</span><span>${r.serves} serve${r.serves > 1 ? 's' : ''} · ${r.mins} min</span></div>
    <h3 class="fr-h">Ingredients</h3>
    <ul class="fr-list">${r.ingredients.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>
    <h3 class="fr-h">Method</h3>
    <ol class="fr-list">${r.method.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <div class="rc-log-row">
      <select class="rc-meal" id="fr-meal">${S.MEALS.map((m) => `<option value="${m}"${m === 'dinner' ? ' selected' : ''}>${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}</select>
      <button class="btn-primary sm" id="fr-log" type="button">Log it</button>
    </div>
  `);
  wrap.querySelector('#fr-log').addEventListener('click', () => {
    const meal = wrap.querySelector('#fr-meal').value;
    S.addEntry(meal, { name: r.name, kcal: r.kcal, p: r.p, c: r.c, f: r.f, qtyLabel: '1 serve' }, selDate);
    fireEvent('log_food');
    vib(8);
    toast(`${r.name} logged to ${meal}`);
    wrap.remove();
    if (isToday()) renderToday();
  });
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-fr-close]')) wrap.remove();
  });
}

$('#food-cats')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-food-cat]');
  if (!b) return;
  foodCat = b.dataset.foodCat;
  renderFood();
});

$('#food-grid')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-food-id]');
  if (!b) return;
  const r = FUEL_RECIPES.find((x) => x.id === b.dataset.foodId);
  if (r) foodRecipeModal(r);
});

$('#meals').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const row = del.closest('.mi');
    S.removeEntry(row.dataset.meal, row.dataset.id, selDate);
    vib(10);
    renderToday();
    return;
  }
  const savecl = e.target.closest('[data-savecl]');
  if (savecl) { saveUsualModal(savecl.dataset.savecl); return; }
  const add = e.target.closest('[data-add-meal]');
  if (add) { state.prefMeal = add.dataset.addMeal; openAddSheet(); return; }
  // tap a logged food → edit its portion / meal
  const row = e.target.closest('.mi');
  if (row) {
    const found = S.findEntry(row.dataset.id, selDate);
    if (!found) return;
    const f = S.foodFromEntry(found.entry);
    portionModal(f, { meal: found.meal, id: found.entry.id, qty: found.entry.qty || f.lastQty });
    vib(6);
  }
});

/* ══════════ quick add (usuals · frequent · fits-what's-left) ══════════ */
function renderQuick() {
  const panel = $('#quick-panel');
  if (!panel) return;
  const st = S.getState();
  const t = S.dayTotals(selDate);
  const left = st.goals.kcal - t.kcal;
  const leftP = st.goals.protein - t.p;
  $('#quick-sub').textContent = isToday() ? '' : `logging to ${S.fmtDate(selDate)}`;

  const us = S.usuals();
  $('#quick-usuals').innerHTML = us.length
    ? `<div class="q-label muted sm">Your usuals</div><div class="chip-row wrap" id="quick-usual-chips">${us
        .map((u) => `<span class="qchip usual" data-uid="${u.id}" role="button" tabindex="0"><b>${esc(u.name)}</b><i>${fmt(u.kcal)} kcal</i><span class="qdel" data-delusual="${u.id}" aria-label="Delete usual">✕</span></span>`)
        .join('')}</div>`
    : `<p class="hint muted" style="margin:0 0 10px">Save any meal as a “usual” (bookmark button on the meal card) → one-tap re-log next time.</p>`;

  const freq = S.frequentFoods(6);
  quickCache = freq;
  $('#q-freq-label').hidden = !freq.length;
  $('#quick-freq').innerHTML = freq
    .map((f, i) => `<button class="qchip" data-qi="${i}" type="button"><b>${esc(f.name)}</b><i>${fmt(f.kcal)} kcal${f.p >= 15 ? ` · ${Math.round(f.p)}g P` : ''}</i></button>`)
    .join('');

  const fit = freq.filter((f) => f.kcal && f.kcal <= Math.max(left, 0) + 40).sort((a, b) => (b.p || 0) - (a.p || 0)).slice(0, 3);
  const fitLabel = $('#q-fit-label');
  if (left <= 80) {
    fitLabel.hidden = false;
    fitLabel.textContent = 'Right at your goal for this day — nice 👍';
    $('#quick-fit').innerHTML = '';
  } else if (fit.length) {
    fitLabel.hidden = false;
    fitLabel.textContent = leftP > 30 ? `Fits what's left — ~${fmt(left)} kcal · ${Math.round(leftP)}g protein to go` : `Fits what's left — ~${fmt(left)} kcal to go`;
    $('#quick-fit').innerHTML = fit
      .map((f) => {
        quickCache.push(f);
        return `<button class="qchip fit" data-qi="${quickCache.length - 1}" type="button"><b>${esc(f.name)}${f.qtyLabel ? ` <i>${esc(f.qtyLabel)}</i>` : ''}</b><i>${fmt(f.kcal)} kcal · ${Math.round(f.p)}g P</i></button>`;
      })
      .join('');
  } else {
    fitLabel.hidden = true;
    $('#quick-fit').innerHTML = '';
  }
}

$('#quick-panel').addEventListener('click', (e) => {
  const del = e.target.closest('[data-delusual]');
  if (del) { S.removeUsual(del.dataset.delusual); renderQuick(); toast('Usual removed'); return; }
  const uid = e.target.closest('[data-uid]');
  if (uid) {
    const u = S.logUsual(uid.dataset.uid, selDate);
    if (u) { vib(10); renderToday(); toast(`${u.name} added — ${fmt(u.kcal)} kcal${isToday() ? '' : ' · ' + S.fmtDate(selDate)}`); }
    return;
  }
  const qi = e.target.closest('[data-qi]');
  if (qi) {
    const f = quickCache[+qi.dataset.qi];
    if (f) {
      S.addEntry(mealForNow(), { name: f.name, kcal: f.kcal, p: f.p, c: f.c, f: f.f, qtyLabel: f.qtyLabel || '', basis: f.basis || null, qty: f.qty ?? null, per: f.per || null }, selDate);
      vib(10);
      renderToday();
      toast(`${f.name} added${isToday() ? '' : ' · ' + S.fmtDate(selDate)}`);
    }
  }
});

function saveUsualModal(meal) {
  const logv = S.dayLog(selDate);
  const items = logv.meals[meal];
  if (!items.length) return;
  const mk = items.reduce((a, e) => a + (e.kcal || 0), 0);
  const label = MEAL_META[meal].label;
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Save as usual</div>
    </div>
    <div class="field"><span>Name it</span>
      <input id="usual-name" type="text" maxlength="40" value="My ${label.toLowerCase()}" /></div>
    <div class="usual-preview">${items.map((e) => `<div class="wt-row"><span>${esc(e.name)}</span><b>${fmt(e.kcal)} kcal</b></div>`).join('')}<div class="wt-row total"><span>Total</span><b>${fmt(mk)} kcal</b></div></div>
    <p class="nutri-note">One tap on Today re-logs all of it. Saving the same name again updates it.</p>
    <button class="btn primary" data-save-usual type="button">Save usual</button>
  `);
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-save-usual]')) {
      const name = ($('#usual-name', wrap).value || '').trim() || `My ${label.toLowerCase()}`;
      S.saveUsual(name, meal, items);
      close();
      renderToday();
      vib(12);
      toast(`Saved “${name}” — one-tap it from Quick add`);
    }
  });
}

/* ══════════ consistency heatmap ══════════ */
function renderConsistency() {
  const grid = $('#heat-grid');
  if (!grid) return;
  const goal = S.getState().goals.kcal;
  const todayK = S.dayKey();
  // calendar-anchored week grid: setDate arithmetic, never 864e5 (DST drift
  // would shift the Monday anchor and every cell by a day)
  const dow = (new Date().getDay() + 6) % 7; // Mon = 0
  const monday = new Date();
  monday.setDate(monday.getDate() - dow);
  monday.setHours(0, 0, 0, 0);
  const start = new Date(monday);
  start.setDate(start.getDate() - 13 * 7);
  const cells = [];
  for (let i = 0; i < 98; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const k = S.dayKey(d);
    if (k > todayK) { cells.push('<i class="hc empty"></i>'); continue; }
    const t = S.dayTotals(k);
    let style = '';
    if (t.kcal > 0) {
      const ratio = t.kcal / goal;
      const alpha = Math.min(1, Math.max(0.25, ratio)).toFixed(2);
      style = ` style="background:${ratio > 1.03 ? 'rgba(255,93,108,' : 'rgba(255,161,23,'}${alpha})"`;
    }
    cells.push(`<span class="hc${k === todayK ? ' today' : ''}" data-day="${k}"${style}></span>`);
  }
  grid.innerHTML = cells.join('');
  const streak = S.streak();
  $('#streak-line').textContent = streak >= 2 ? `🔥 ${streak}-day streak` : '';
}
$('#heat-grid').addEventListener('click', (e) => {
  const c = e.target.closest('[data-day]');
  if (c) navigateToDay(c.dataset.day);
});

/* count-up micro-animation */
function countUp(node, target) {
  const from = Number(String(node.dataset.v ?? node.textContent).replace(/[^\d.-]/g, '')) || 0;
  if (from === target) { node.textContent = fmt(target); node.dataset.v = target; return; }
  const t0 = performance.now(), dur = 600;
  const step = (t) => {
    const p = Math.min((t - t0) / dur, 1);
    const v = Math.round(from + (target - from) * (1 - Math.pow(1 - p, 3)));
    node.textContent = fmt(v);
    if (p < 1) requestAnimationFrame(step); else { node.textContent = fmt(target); node.dataset.v = target; }
  };
  requestAnimationFrame(step);
}

/* ══════════ add sheet ══════════ */
let state = { prefMeal: null };

function openAddSheet() {
  $('#sheet-add').hidden = false;
  $('#sheet-backdrop').hidden = false;
  renderRecents();
  vib(6);
}
function closeSheet() {
  $('#sheet-add').hidden = true;
  $('#sheet-backdrop').hidden = true;
  state.prefMeal = null; // never leak the last meal choice into the next sheet
}
$('#sheet-backdrop').addEventListener('click', closeSheet);

/* My foods — every scanned / saved food, newest first, de-duped. Re-logging is two taps. */
function renderRecents() {
  const rec = S.myFoods(12);
  const wrap = $('#recents-wrap');
  wrap.hidden = !rec.length;
  $('#recents-list').innerHTML = rec
    .map((f) => {
      const lastKcal = f.lastQty ? Math.round(((f.kcal || 0) * (f.basis === '100g' ? f.lastQty / 100 : f.lastQty))) : null;
      return `<div class="rec-item" data-food="${f.id}" role="button" tabindex="0">
      <div class="rec-main"><div class="rec-name">${esc(f.name)}</div><div class="rec-sub">${esc(f.brand || 'My food')} · ${f.basis === '100g' ? fmt(f.kcal) + ' kcal/100g' : fmt(f.kcal) + ' kcal/serve'}${f.lastQty ? ` · last ${f.basis === '100g' ? fmt(f.lastQty) + ' g' : fmt(f.lastQty, 1) + ' serve'}` : ''}</div></div>
      <div class="rec-kcal">${lastKcal != null ? fmt(lastKcal) : (f.basis === '100g' ? fmt(f.kcal) : '')}</div>
      <button class="rec-del" data-rmfood="${f.id}" type="button" aria-label="Remove from My foods"><svg><use href="#i-x"/></svg></button>
    </div>`;
    })
    .join('');
}
$('#recents-list').addEventListener('click', (e) => {
  const rm = e.target.closest('[data-rmfood]');
  if (rm) {
    S.removeFood(rm.dataset.rmfood);
    renderRecents();
    vib(8);
    toast('Removed from My foods');
    return;
  }
  const b = e.target.closest('[data-food]');
  if (!b) return;
  const f = S.getFood(b.dataset.food);
  if (f) { closeSheet(); portionModal(f); }
});

$('#btn-scan').addEventListener('click', () => { closeSheet(); scanBarcode(); });
$('#btn-photo').addEventListener('click', () => { closeSheet(); if (!isPro()) { showProUpsell(); return; } captureLabel(); });
$('#btn-plate').addEventListener('click', () => { closeSheet(); if (!isPro()) { showProUpsell(); return; } capturePlate(); });
$('#btn-search-food').addEventListener('click', () => { closeSheet(); searchModal(); });
$('#btn-manual').addEventListener('click', () => { closeSheet(); manualModal(); });

/* ══════════ modal helpers ══════════ */
function openModal(html, { onClose } = {}) {
  const root = $('#modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal">${html}</div>`;
  root.appendChild(wrap);
  const close = () => { wrap.remove(); onClose?.(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  return { wrap, close };
}

function toast(msg, icon = 'i-check') {
  const t = $('#toast');
  t.innerHTML = `<svg><use href="#${icon}"/></svg>${esc(msg)}`;
  t.hidden = false;
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.hidden = true; }, 2200);
}

/* ── FUEL Pro upsell (v67) — honest sheet, no fake urgency ────────────── */
function showProUpsell() {
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">FUEL Pro</div>
    </div>
    <div class="pro-upsell">
      <div class="pu-flame"><svg><use href="#i-flame"/></svg></div>
      <h2 class="pu-h">AI label scanning, plate scans, coach chat, meal plans &amp; recipes.</h2>
      <p class="pu-sub">Talk to the owner to upgrade (Play Store billing coming soon).</p>
      <button class="btn ghost" data-close type="button">Not now</button>
    </div>
  `);
  wrap.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
}

/* ══════════ calorie calculator (v68) — Mifflin-St Jeor, deterministic ══════════ */
function calTargetApply(kcal) {
  S.setManualKcal(kcal);
  renderToday();
  renderGoals();
  vib(10);
  toast(`Calorie target locked — ${fmt(kcal)} kcal`);
}

function openCalCalc() {
  const p = S.getState().profile;
  const startW = S.latestWeight()?.kg ?? p.weight ?? 85;
  // map the stored activity multiplier back to the nearest tier (1..5)
  const startTier = ACTIVITY_MULT.reduce(
    (best, mult, i) => (Math.abs(mult - (p.activity || 1.55)) < Math.abs(ACTIVITY_MULT[best] - (p.activity || 1.55)) ? i : best),
    2,
  );

  const card = ({ label, sub, kcal, m }) => `
    <button class="cc-card" data-cc-kcal="${kcal}" type="button">
      <div class="cc-top"><span class="cc-goal">${label}</span><span class="cc-sub">${sub}</span></div>
      <div class="cc-kcal">${fmt(kcal)}<span class="cc-unit">kcal</span></div>
      <div class="cc-macros"><span>P ${fmt(m.protein)} g</span><span>C ${fmt(m.carbs)} g</span><span>F ${fmt(m.fat)} g</span></div>
    </button>`;

  const paint = () => {
    const w = +$('#cc-weight').value || 85;
    const h = +$('#cc-height').value || 180;
    const a = +$('#cc-age').value || 38;
    const sex = $('#cc-sex').dataset.ccsex === 'female' ? 'female' : 'male';
    const tier = +$('#cc-activity').value || 3;
    const r = calcCalories({ weightKg: w, heightCm: h, age: a, sex, activity: tier });
    $('#cc-bmr').textContent = `${fmt(r.bmr)} kcal`;
    $('#cc-cards').innerHTML = [
      card({ label: 'Lose', sub: '~0.5 kg/week', kcal: r.deficit, m: macroSplit(r.deficit, w) }),
      card({ label: 'Maintain', sub: 'stay the same', kcal: r.tdee, m: macroSplit(r.tdee, w) }),
      card({ label: 'Gain', sub: '~0.25 kg/week', kcal: r.bulk, m: macroSplit(r.bulk, w) }),
    ].join('');
  };

  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Calorie calculator</div>
    </div>
    <div class="cc-body">
      <p class="hint muted" style="margin:0 0 14px">Your stats → maintenance, deficit and bulk targets (Mifflin-St Jeor). Tap a card to lock it as your daily calorie target.</p>

      <div class="cc-sex" id="cc-sex" data-ccsex="${p.sex === 'female' ? 'female' : 'male'}">
        <button class="seg${p.sex !== 'female' ? ' sel' : ''}" data-ccsex-btn="male" type="button">Male</button>
        <button class="seg${p.sex === 'female' ? ' sel' : ''}" data-ccsex-btn="female" type="button">Female</button>
      </div>

      <div class="field-2">
        <label class="field"><span>Weight (kg)</span><input id="cc-weight" type="number" inputmode="decimal" min="30" max="250" step="0.1" value="${startW}"></label>
        <label class="field"><span>Height (cm)</span><input id="cc-height" type="number" inputmode="numeric" min="100" max="250" value="${p.height || 180}"></label>
      </div>
      <div class="field-2">
        <label class="field"><span>Age</span><input id="cc-age" type="number" inputmode="numeric" min="10" max="100" value="${p.age || 38}"></label>
        <label class="field"><span>Activity</span>
          <select id="cc-activity">
            ${ACTIVITY_LABELS.map((l, i) => `<option value="${i + 1}"${i === startTier ? ' selected' : ''}>${l}</option>`).join('')}
          </select></label>
      </div>

      <div class="cc-bmr-line muted sm">Basal metabolic rate (BMR): <b id="cc-bmr">— kcal</b></div>
      <div class="cc-cards" id="cc-cards"></div>

      <button class="btn ghost" data-close type="button">Cancel</button>
    </div>
  `);

  wrap.querySelectorAll('[data-ccsex-btn]').forEach((b) => {
    b.addEventListener('click', () => {
      $('#cc-sex').dataset.ccsex = b.dataset.ccsexBtn;
      wrap.querySelectorAll('[data-ccsex-btn]').forEach((x) => x.classList.toggle('sel', x === b));
      paint();
    });
  });
  wrap.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  wrap.querySelectorAll('#cc-weight, #cc-height, #cc-age').forEach((i) => i.addEventListener('input', paint));
  wrap.querySelector('#cc-activity').addEventListener('change', paint);
  wrap.querySelector('#cc-cards').addEventListener('click', (e) => {
    const c = e.target.closest('[data-cc-kcal]');
    if (!c) return;
    close();
    calTargetApply(+c.dataset.ccKcal);
  });
  paint();
}

/* ══════════ portion modal (add · or edit an existing entry) ══════════ */
export function portionModal(food, edit = null) {
  const basis = food.basis || '100g';
  const editing = !!edit;
  const unitKcal = food.kcal || 0;
  let qty = editing && edit.qty > 0
    ? edit.qty
    : (food.lastQty > 0 && isFinite(food.lastQty) ? food.lastQty : (basis === '100g' ? 100 : 1));
  const startMeal = editing ? edit.meal : (state.prefMeal || mealForNow());
  let meal = startMeal;
  if (!editing) state.prefMeal = null;

  const presets = basis === '100g' ? [50, 100, 150, 200] : [0.5, 1, 2, 3];
  const unitLabel = basis === '100g' ? 'g' : '×';
  const step = basis === '100g' ? 25 : 0.5;
  const confirmLabel = () => (editing ? 'Save changes' : 'Add to ' + MEAL_META[meal].label);

  let isFav = !food.isRecipe && S.isFoodFav(food.name);
  const favBtnHtml = food.isRecipe ? '' : `<button class="fav-pill${isFav ? ' on' : ''}" data-pfav type="button" aria-pressed="${isFav ? 'true' : 'false'}">${isFav ? '★ Saved' : '☆ Favourite'}</button>`;

  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">${editing ? 'Edit food' : 'Add food'}</div>
      ${favBtnHtml}
    </div>
    <div class="portion-hero"><div class="portion-kcal" id="p-kcal">—</div></div>
    <div class="portion-name"><div class="n">${esc(food.name)}</div><div class="b">${esc(food.brand || (basis === '100g' ? 'per 100 g' : 'per serve'))}${basis === 'serve' && food.servingLabel ? ' · ' + esc(food.servingLabel) : ''}</div></div>
    <div class="qty-controls">
      <button class="qty-btn" data-minus type="button">−</button>
      <div class="qty-input-wrap"><input class="qty-input" id="p-qty" type="number" inputmode="decimal" value="${qty}" step="${step}"><span class="qty-unit">${unitLabel}</span></div>
      <button class="qty-btn" data-plus type="button">+</button>
    </div>
    <div class="qty-presets">${presets.map((p) => `<button class="qty-preset" data-preset="${p}" type="button">${p}${unitLabel === 'g' ? 'g' : ' serve' + (p > 1 ? 's' : '')}</button>`).join('')}</div>
    <div class="macro-preview">
      <div class="mp-cell"><div class="v" id="p-p">—</div><div class="k">Protein</div></div>
      <div class="mp-cell"><div class="v" id="p-c">—</div><div class="k">Carbs</div></div>
      <div class="mp-cell"><div class="v" id="p-f">—</div><div class="k">Fat</div></div>
    </div>
    <div class="meal-picker">${S.MEALS.map((m) => `<button class="meal-opt${m === meal ? ' sel' : ''}" data-meal="${m}" type="button"><svg><use href="#${MEAL_META[m].icon}"/></svg>${MEAL_META[m].label}</button>`).join('')}</div>
    <button class="btn primary" data-confirm type="button">${confirmLabel()}</button>
  `);

  const recalc = () => {
    const f = basis === '100g' ? qty / 100 : qty;
    $('#p-kcal', wrap).innerHTML = `${fmt(Math.round(unitKcal * f))}<span class="unit">kcal</span>`;
    $('#p-p', wrap).textContent = fmt((food.p || 0) * f, 1) + 'g';
    $('#p-c', wrap).textContent = fmt((food.c || 0) * f, 1) + 'g';
    $('#p-f', wrap).textContent = fmt((food.f || 0) * f, 1) + 'g';
    $('#p-qty', wrap).value = qty;
    $$('[data-preset]', wrap).forEach((b) => b.classList.toggle('sel', Number(b.dataset.preset) === qty));
  };
  recalc();

  wrap.addEventListener('click', (e) => {
    const pfav = e.target.closest('[data-pfav]');
    if (pfav) {
      isFav = !isFav;
      const fid = S.saveFood({ ...food, id: food.id, lastQty: qty }, { fav: isFav });
      if (fid) food.id = fid;
      pfav.classList.toggle('on', isFav);
      pfav.setAttribute('aria-pressed', isFav ? 'true' : 'false');
      pfav.textContent = isFav ? '★ Saved' : '☆ Favourite';
      vib(8);
      toast(isFav ? `${food.name} saved to Favourites ★` : `${food.name} removed from Favourites`);
      return;
    }
    if (e.target.closest('[data-minus]')) { qty = Math.max(step, +(qty - step).toFixed(2)); recalc(); vib(5); }
    if (e.target.closest('[data-plus]')) { qty = +(qty + step).toFixed(2); recalc(); vib(5); }
    const pre = e.target.closest('[data-preset]');
    if (pre) { qty = Number(pre.dataset.preset); recalc(); vib(5); }
    const m = e.target.closest('.meal-opt');
    if (m) { meal = m.dataset.meal; $$('.meal-opt', wrap).forEach((b) => b.classList.toggle('sel', b === m)); $('[data-confirm]', wrap).textContent = confirmLabel(); vib(5); }
    if (e.target.closest('[data-confirm]')) {
      const f = basis === '100g' ? qty / 100 : qty;
      const r1 = (v) => Math.round((v || 0) * 10) / 10;
      const entry = {
        foodId: food.id || null,
        name: food.name,
        brand: food.brand || null,
        kcal: Math.round(unitKcal * f),
        p: r1((food.p || 0) * f),
        c: r1((food.c || 0) * f),
        f: r1((food.f || 0) * f),
        qtyLabel: basis === '100g' ? `${fmt(qty)} g` : `${fmt(qty, 1)} × serve${food.servingGrams ? ` (${fmt(qty * food.servingGrams)} g)` : ''}`,
        src: food.source || 'manual',
        // kept so this entry can be re-edited exactly, and re-logged at the same portion
        basis, qty,
        per: { kcal: r1(unitKcal), p: r1(food.p), c: r1(food.c), f: r1(food.f) },
      };
      if (food.isRecipe) { entry.recipeId = food.recipeId; entry.foodId = null; }
      else entry.foodId = S.saveFood({ ...food, id: food.id, lastQty: qty }) || food.id || null;
      vib(14);
      if (editing) {
        const moved = S.updateEntry(edit.meal, edit.id, entry, selDate, meal);
        close();
        renderToday();
        if (moved) toast(`${food.name} updated — ${fmt(entry.kcal)} kcal${isToday() ? '' : ` · ${S.fmtDate(selDate)}`}`);
      } else {
        S.addEntry(meal, entry, selDate);
        fireEvent('log_food');
        close();
        renderToday();
        toast(`${food.name} added — ${fmt(entry.kcal)} kcal${isToday() ? '' : ` · ${S.fmtDate(selDate)}`}`);
      }
    }
    if (e.target.closest('[data-close]')) close();
  });
  const inp = $('#p-qty', wrap);
  inp.addEventListener('input', () => { const v = parseFloat(inp.value); if (isFinite(v) && v > 0) { qty = v; recalc(); } });
}

/* ══════════ search ══════════ */
function searchModal() {
  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Search foods</div>
      <button class="link-btn rc-head-btn" data-rclist type="button">Recipes${S.recipes().length ? ' · ' + S.recipes().length : ''}</button>
    </div>
    <div class="field"><input id="q" placeholder="e.g. weet-bix, greek yoghurt, bread…" autocomplete="off"></div>
    <div id="results"></div>
  `);
  const results = $('#results', wrap);
  const input = $('#q', wrap);
  setTimeout(() => input.focus(), 120);

  const cache = new Map();
  let seq = 0;
  let ctrl = null;
  let idleTimer = null;

  // every rendered row is { f, act:'open'|'quick', star:bool, sub?, note? }
  const starHTML = (i, on) => `<span class="food-star${on ? ' on' : ''}" data-star="${i}" role="button" aria-label="Favourite"><svg><use href="#i-star"/></svg></span>`;
  const rowHTML = (r, i) => `<button class="food-row" data-i="${i}" type="button">
        ${r.f.image ? `<img class="food-thumb" src="${esc(r.f.image)}" alt="" loading="lazy">` : `<span class="food-thumb ph${r.f.isRecipe ? ' amber' : ''}"><svg><use href="#${r.f.isRecipe ? 'i-flame' : 'i-search'}"/></svg></span>`}
        <div class="food-main"><div class="food-name">${esc(r.f.name)}</div><div class="food-brand">${esc(r.sub || r.f.brand || '')}</div></div>
        ${r.star ? starHTML(i, S.isFoodFav(r.f.name)) : ''}
        <div class="food-kcal">${fmt(r.f.kcal)} kcal<small>${esc(r.note || (r.f.basis === '100g' ? 'per 100 g' : 'per serve'))}</small></div>
      </button>`;

  const open  = (f) => ({ f, act: 'open', star: true });
  const quick = (f) => ({ f, act: 'quick', star: false, sub: `${f.count || 1}× logged${f.qtyLabel ? ' · ' + f.qtyLabel : ''}`, note: f.qtyLabel || 'last portion' });

  const paint = (parts, tail = '') => {
    const rows = [];
    let html = '';
    for (const p of parts) {
      if (!p.items.length) continue;
      html += `<div class="food-sec">${p.label}</div>`;
      for (const r of p.items) { html += rowHTML(r, rows.length); rows.push(r); }
    }
    results._rows = rows;
    results.innerHTML = (html + tail) || `<div class="empty-state">No matches.<br>Try a shorter or different word — or snap the label instead.</div>`;
  };

  // empty box → the user's own foods first, so most logging needs zero typing
  const showHome = () => {
    const favs = S.foodFavs().map(open);
    const mine = S.myFoods(8).map(open);
    const freq = S.frequentFoods(6).map(quick);
    const common = PLAIN.commonBasics(8).map(open);
    const myRecipes = S.recipes().slice(0, 4).map((r) => open(S.recipeFood(r)));
    const fresh = !favs.length && !freq.length;
    paint([
      { label: 'Your favourites <span>· starred — tap to log</span>', items: favs },
      { label: 'My recipes <span>· one tap, full meal</span>', items: myRecipes },
      { label: 'My foods <span>· scanned &amp; saved</span>', items: mine },
      { label: 'Often logged <span>· one tap re-logs it</span>', items: freq },
      { label: fresh ? 'Common foods <span>· star ✩ any food to pin it up here</span>' : 'Common foods', items: common },
    ]);
  };

  const showResults = (plain, off, errMsg, mine = [], rec = []) => {
    paint(
      [
        { label: 'My recipes <span>· one tap, full meal</span>', items: rec.map(open) },
        { label: 'My foods <span>· scanned &amp; saved</span>', items: mine.map(open) },
        { label: 'Plain foods <span>· typical values</span>', items: plain.map(open) },
        { label: 'Packaged &amp; branded', items: (off || []).map(open) },
      ],
      errMsg && (plain.length || (off || []).length) ? `<div class="empty-state">Packaged results are having a moment — the plain foods above still work.</div>` : ''
    );
    if (!results._rows.length && errMsg) {
      results.innerHTML = NET.isOffline()
        ? `<div class="empty-state">You're offline — packaged search needs a connection.<br>Your foods, favourites and plain foods still work — try "chicken breast" or "pumpkin".</div>`
        : `<div class="empty-state">Search is having a moment (${esc(errMsg)}).<br>Plain foods still work — try "chicken breast", "pumpkin" or "white rice".</div>`;
    }
  };

  const pending = (plain, mine = [], rec = []) => paint(
    [
      { label: 'My recipes <span>· one tap, full meal</span>', items: rec.map(open) },
      { label: 'My foods <span>· scanned &amp; saved</span>', items: mine.map(open) },
      { label: 'Plain foods <span>· typical values</span>', items: plain.map(open) },
    ],
    `<div class="loading-row"><div class="spinner"></div>Searching packaged foods…</div>`
  );

  const run = async () => {
    const q = input.value.trim();
    if (q.length < 2) return;
    const plain = PLAIN.searchBasics(q, 6);
    const mine = S.searchMyFoods(q, 5);
    const rec = S.searchRecipes(q, 3);
    const my = ++seq;
    if (ctrl) ctrl.abort();
    if (cache.has(q)) { showResults(plain, cache.get(q), null, mine, rec); return; }
    ctrl = new AbortController();
    pending(plain, mine, rec);
    try {
      const list = await OFF.searchFoods(q, 24, ctrl.signal);
      if (my !== seq) return; // a newer search is in flight
      cache.set(q, list);
      if (cache.size > 20) cache.delete(cache.keys().next().value);
      showResults(plain, list, null, mine, rec);
    } catch (err) {
      if (my !== seq || (err && err.name === 'AbortError')) return;
      showResults(plain, [], NET.isOffline() ? 'You\'re offline' : err.message, mine, rec);
    }
  };
  // live search as you type: plain foods filter instantly (local table),
  // packaged results fire 350ms after the last keystroke
  input.addEventListener('input', () => {
    const q = input.value.trim();
    clearTimeout(idleTimer);
    // bump the sequence counter on EVERY input, including clear/short — an
    // in-flight search for a deleted query must not paint stale rows over the
    // home/empty view when it resolves
    seq++;
    if (ctrl) ctrl.abort();
    if (!q) { showHome(); return; }
    if (q.length < 2) { results._rows = []; results.innerHTML = `<div class="empty-state">Keep typing…</div>`; return; }
    pending(PLAIN.searchBasics(q, 6), S.searchMyFoods(q, 5), S.searchRecipes(q, 3));
    idleTimer = setTimeout(run, 350);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(idleTimer); run(); } });
  const btn = document.createElement('button');
  btn.className = 'btn ghost';
  btn.textContent = 'Search';
  btn.addEventListener('click', () => { clearTimeout(idleTimer); run(); });
  results.after(btn);
  wrap.querySelector('[data-rclist]').addEventListener('click', () => { wrap.remove(); recipeListModal(); });
  showHome(); // his own foods + common foods the moment it opens

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { wrap.remove(); return; }
    const star = e.target.closest('[data-star]');
    if (star) {
      const r = results._rows?.[Number(star.dataset.star)];
      if (r) {
        const on = S.toggleFoodFav(r.f);
        star.classList.toggle('on', on);
        vib(8);
        toast(on ? `${r.f.name} starred — it'll be waiting here next time` : 'Removed from favourites');
      }
      return; // never open the sheet on a star tap
    }
    const row = e.target.closest('[data-i]');
    if (!row) return;
    const r = results._rows?.[Number(row.dataset.i)];
    if (!r) return;
    if (r.act === 'quick') {
      S.addEntry(mealForNow(), { name: r.f.name, kcal: r.f.kcal, p: r.f.p || 0, c: r.f.c || 0, f: r.f.f || 0, qtyLabel: r.f.qtyLabel || '', basis: r.f.basis || null, qty: r.f.qty ?? null, per: r.f.per || null }, selDate);
      fireEvent('log_food');
      wrap.remove();
      vib(10);
      renderToday();
      toast(`${r.f.name} added — ${fmt(r.f.kcal)} kcal${isToday() ? '' : ' · ' + S.fmtDate(selDate)}`);
      return;
    }
    wrap.remove();
    portionModal(r.f);
  });
}

/* ══════════ barcode scanner ══════════ */
async function scanBarcode() {
  if (!('BarcodeDetector' in window)) {
    openModal(`<div class="modal-head"><button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button><div class="modal-title">Scan barcode</div></div>
      <div class="empty-state">This browser can't use the camera to scan.<br><br>Type the number under the barcode instead — it's the same database lookup.</div>
      <button class="btn primary" data-bctype type="button">Type the barcode</button>
      <button class="btn ghost" data-man type="button">Enter the numbers by hand</button>`).wrap.addEventListener('click', (e) => {
      if (e.target.closest('[data-bctype]')) { e.target.closest('.modal-backdrop').remove(); barcodeEntryModal(); }
      if (e.target.closest('[data-man]')) { e.target.closest('.modal-backdrop').remove(); manualModal(); }
      if (e.target.closest('[data-close]')) e.target.closest('.modal-backdrop').remove();
    });
    return;
  }
  const view = document.createElement('div');
  view.className = 'scanner-view';
  view.innerHTML = `
    <video playsinline muted></video>
    <div class="scanner-ui">
      <div class="scanner-top">
        <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
        <div class="scanner-title">Scan barcode</div>
        <button class="icon-btn" data-torch type="button"><svg><use href="#i-flame"/></svg></button>
      </div>
      <div class="reticle"></div>
      <div class="scanner-hint" data-hint>Point at the barcode — it scans automatically</div>
      <div class="scanner-bottom">
        <button class="scanner-btn" data-bctype type="button"><svg><use href="#i-edit"/></svg>Type the barcode</button>
        <button class="scanner-btn" data-label type="button"><svg><use href="#i-cam"/></svg>Label photo instead</button>
      </div>
    </div>`;
  document.body.appendChild(view);
  const video = $('video', view);

  let stream, stop = false, torchOn = false, track;
  const cleanup = () => { stop = true; try { stream?.getTracks().forEach((t) => t.stop()); } catch {} view.remove(); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    video.srcObject = stream;
    await video.play();
    track = stream.getVideoTracks()[0];
  } catch {
    cleanup();
    toast('Camera unavailable', 'i-x');
    return;
  }

  const det = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
  const tick = async () => {
    if (stop) return;
    try {
      const codes = await det.detect(video);
      if (codes.length) {
        const code = codes[0].rawValue;
        vib(40);
        const hint = $('[data-hint]', view);
        hint.textContent = `Found ${code} — checking the database…`;
        const f = await OFF.getProduct(code);
        if (stop) return; // the user closed the scanner while we looked the code up
        cleanup();
        if (!f || f.noNutrition) { barcodeNotFoundModal(code, f); return; }
        // save the moment the barcode resolves — it lands in My foods even if he backs out
        { const fid = S.saveFood(f); if (fid) f.id = fid; }
        fireEvent('scan_barcode');
        portionModal(f);
        return;
      }
    } catch {}
    setTimeout(tick, 280);
  };
  tick();

  view.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) cleanup();
    if (e.target.closest('[data-label]')) { cleanup(); captureLabel(); }
    if (e.target.closest('[data-bctype]')) { cleanup(); barcodeEntryModal(); }
    if (e.target.closest('[data-torch]') && track) {
      try { torchOn = !torchOn; await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch {}
    }
  });
}

/* ══════════ label photo + AI ══════════ */
function captureLabel() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.capture = 'environment';
  inp.addEventListener('change', async () => {
    const file = inp.files?.[0];
    if (!file) return;
    const dataUrl = await downscale(file, 1400, 0.84);
    if (!dataUrl) { toast("That image didn't load — try another"); return; }
    // v74 — crop step: frame just the nutrition panel so the AI only reads it
    const picked = await cropImage(dataUrl, {
      title: 'Frame the nutrition panel',
      hint: "Drag the box to cover just the nutrition panel. I'll only read what's inside it.",
    });
    if (!picked) return; // cancelled the crop step
    labelReviewModal(picked.dataUrl);
  });
  inp.click();
}

function capturePlate() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.capture = 'environment';
  inp.addEventListener('change', async () => {
    const file = inp.files?.[0];
    if (!file) return;
    const dataUrl = await downscale(file, 1400, 0.84);
    if (!dataUrl) { toast("That image didn't load — try another"); return; }
    // v74 — crop step: frame just the plate so the AI only reads it
    const picked = await cropImage(dataUrl, {
      title: 'Frame the plate',
      hint: "Drag the box around your plate so I only read what's on it.",
    });
    if (!picked) return; // cancelled the crop step
    plateReviewModal(picked.dataUrl);
  });
  inp.click();
}

function plateReviewModal(dataUrl) {
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Scanning your plate…</div>
    </div>
    <div class="photo-frame"><img src="${dataUrl}" alt=""><div class="photo-scanline"></div></div>
    <div class="ai-status"><div class="spinner"></div><span>Estimating what's on the plate…</span></div>
  `);

  fetch('/api/plate-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: dataUrl }),
  })
    .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
    .then(({ ok, j }) => {
      if (!ok || !j.result) throw new Error(j.message || 'plate_scan_failed');
      const res = j.result;
      if (!res.found || !res.items.length) throw new Error('no_food');
      plateConfirmModal(dataUrl, res);
      fireEvent('plate_scan');
      close();
    })
    .catch((e) => {
      if (NET.isOffline()) {
        wrap.querySelector('.ai-status').outerHTML = `<div class="empty-state"><b>You're offline.</b><br>Plate scanning needs a connection. Search the food or add it by hand instead — both work without signal.</div>`;
        wrap.querySelector('.modal-title').textContent = "Offline — can't scan plates";
        const byHand = document.createElement('button');
        byHand.className = 'btn primary';
        byHand.textContent = 'Add the foods by hand';
        byHand.addEventListener('click', () => { close(); manualModal(); });
        wrap.querySelector('.modal').appendChild(byHand);
        return;
      }
      if (/ai_key_rejected|ai_quota|monthly AI allowance|offline/i.test(e.message || '')) {
        wrap.querySelector('.ai-status').outerHTML = `<div class="empty-state"><b>Plate scanning is paused right now.</b><br>The photo service has hit its monthly free allowance — nothing is wrong with your photo. Search the food or add it by hand instead; both work instantly.</div>`;
        wrap.querySelector('.modal-title').textContent = "Can't scan plates right now";
        const byHand = document.createElement('button');
        byHand.className = 'btn primary';
        byHand.textContent = 'Add the foods by hand';
        byHand.addEventListener('click', () => { close(); manualModal(); });
        wrap.querySelector('.modal').appendChild(byHand);
        return;
      }
      const msg = e.message === 'no_food'
        ? `Couldn't spot any food in that photo. Get the plate in frame, top-down, in good light.`
        : `Couldn't read the plate (${esc(e.message)}). Try again with a clearer, top-down photo.`;
      wrap.querySelector('.ai-status').outerHTML = `<div class="empty-state">${msg}</div>`;
      wrap.querySelector('.modal-title').textContent = "Couldn't read it";
    });
}

function plateConfirmModal(dataUrl, res) {
  const items = res.items;
  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">What I can see (rough)</div>
    </div>
    <div class="plate-frame"><img src="${dataUrl}" alt=""></div>
    <p class="plate-est-note">These are <b>visual estimates</b> — treat them as a guide, not gospel. Adjust portions in your log if needed.</p>
    ${res.overall_note ? `<p class="muted sm plate-note">${esc(res.overall_note)}</p>` : ''}
    <div class="plate-items">${items.map((it, i) => `
      <div class="plate-item" data-pitem="${i}">
        <div class="pi-main">
          <div class="pi-name">${esc(it.name)}${it.portion ? ` <span class="muted sm">(${esc(it.portion)})</span>` : ''}</div>
          ${it.note ? `<div class="pi-note">${esc(it.note)}</div>` : ''}
          <div class="pi-macros muted sm">≈ ${it.kcal} kcal · P ${it.p}g · C ${it.c}g · F ${it.f}g</div>
        </div>
        <button class="btn ghost sm" data-padd="${i}" type="button">Add</button>
      </div>`).join('')}
    </div>
    <div class="plate-foot">
      <select id="plate-meal">${S.MEALS.map((m) => `<option value="${m}"${m === 'dinner' ? ' selected' : ''}>${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}</select>
      <button class="btn-primary" id="plate-addall" type="button">Add all (${items.reduce((a, it) => a + it.kcal, 0)} kcal)</button>
    </div>
  `);
  const meal = () => wrap.querySelector('#plate-meal')?.value || 'dinner';
  const addOne = (i) => {
    const it = items[i];
    if (!it) return;
    // pass selDate — the old bare addEntry wrote plate-scan items to TODAY
    // even while a past day was on screen, with no day shown in the toast
    S.addEntry(meal(), { name: it.name, kcal: it.kcal, p: it.p, c: it.c, f: it.f, est: true }, selDate);
    const b = wrap.querySelector(`[data-padd="${i}"]`);
    if (b) { b.textContent = '✓'; b.disabled = true; }
    vib(6);
    toast(`${it.name} logged (estimate)${isToday() ? '' : ' · ' + S.fmtDate(selDate)}`);
    if (isToday()) renderToday();
  };
  wrap.addEventListener('click', (e) => {
    const one = e.target.closest('[data-padd]');
    if (one) { addOne(Number(one.dataset.padd)); return; }
    if (e.target.closest('#plate-addall')) {
      items.forEach((_, i) => addOne(i));
      toast('Plate logged as estimates');
      wrap.remove();
      return;
    }
    if (e.target.closest('[data-close]')) wrap.remove();
  });
}

function downscale(file, maxSide, quality) {
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url); // release the full-size blob — one per capture otherwise
      const s = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); }; // corrupt file: settle, don't hang the capture
    img.src = url;
  });
}

/* v74 — crop step between capture and AI read. The owner's photos kept
   capturing shelf noise around the nutrition panel, so the AI read the wrong
   things. This overlays a draggable/resizable amber box; the AI only sees
   what's inside it. Resolves null on X (flow ends), else {dataUrl, cropped}. */
function cropImage(dataUrl, opts = {}) {
  return new Promise((resolve) => {
    const { wrap, close } = openModal(`
      <div class="modal-head">
        <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
        <div class="modal-title">${opts.title || 'Frame what I should read'}</div>
      </div>
      <p class="muted sm crop-hint">${opts.hint || "Drag the box to frame what I should read. I'll only look inside it."}</p>
      <div class="crop-stage" data-stage>
        <img src="${dataUrl}" alt="" data-cropimg draggable="false">
        <div class="crop-box" data-box>
          <span class="crop-handle nw" data-h="nw"></span>
          <span class="crop-handle ne" data-h="ne"></span>
          <span class="crop-handle sw" data-h="sw"></span>
          <span class="crop-handle se" data-h="se"></span>
        </div>
      </div>
      <div class="label-actions crop-actions">
        <button class="btn primary" data-read type="button">Read cropped area</button>
        <button class="btn ghost" data-full type="button">Use whole photo</button>
      </div>
    `);

    const stage = $('[data-stage]', wrap);
    const img = $('[data-cropimg]', wrap);
    const box = $('[data-box]', wrap);
    const MIN = 48; // px minimum crop box

    // image display rect in stage coordinates
    const imgRect = () => {
      const ir = img.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      return { dx: ir.left - sr.left, dy: ir.top - sr.top, dw: ir.width, dh: ir.height };
    };

    let rect = { x: 0, y: 0, w: 0, h: 0 };
    const paint = () => {
      box.style.left = rect.x + 'px';
      box.style.top = rect.y + 'px';
      box.style.width = rect.w + 'px';
      box.style.height = rect.h + 'px';
    };
    const clamp = (r) => {
      const ib = imgRect();
      r.w = Math.min(r.w, ib.dw); r.h = Math.min(r.h, ib.dh);
      r.x = Math.max(ib.dx, Math.min(r.x, ib.dx + ib.dw - r.w));
      r.y = Math.max(ib.dy, Math.min(r.y, ib.dy + ib.dh - r.h));
      return r;
    };
    // default box = centred 60% × 70% once the image has laid out
    const setDefault = () => {
      const ib = imgRect();
      if (ib.dw < 10) { requestAnimationFrame(setDefault); return; }
      rect = clamp({
        x: ib.dx + ib.dw * 0.2, y: ib.dy + ib.dh * 0.15,
        w: ib.dw * 0.6, h: ib.dh * 0.7,
      });
      paint();
    };
    img.complete ? requestAnimationFrame(setDefault) : (img.onload = () => requestAnimationFrame(setDefault));

    // drag / resize with pointer events (touch + mouse)
    let drag = null; // {mode:'move'|'nw'|'ne'|'sw'|'se', px, py, r0}
    const startDrag = (e, mode) => {
      e.preventDefault();
      drag = { mode, px: e.clientX, py: e.clientY, r0: { ...rect } };
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const moveDrag = (e) => {
      if (!drag) return;
      const dxp = e.clientX - drag.px;
      const dyp = e.clientY - drag.py;
      if (drag.mode === 'move') {
        rect = clamp({ x: drag.r0.x + dxp, y: drag.r0.y + dyp, w: drag.r0.w, h: drag.r0.h });
      } else {
        const r = { ...drag.r0 };
        const right = r.x + r.w, bottom = r.y + r.h;
        if (drag.mode.includes('w')) { const nx = Math.min(drag.r0.x + dxp, right - MIN); r.w = right - nx; r.x = nx; }
        if (drag.mode.includes('e')) { r.w = Math.max(MIN, drag.r0.w + dxp); }
        if (drag.mode.includes('n')) { const ny = Math.min(drag.r0.y + dyp, bottom - MIN); r.h = bottom - ny; r.y = ny; }
        if (drag.mode.includes('s')) { r.h = Math.max(MIN, drag.r0.h + dyp); }
        rect = clamp(r);
      }
      paint();
    };
    const endDrag = () => { drag = null; };
    box.addEventListener('pointerdown', (e) => {
      if (e.target !== box) return; // presses on the corner handles resize, not move
      startDrag(e, 'move');
    });
    box.addEventListener('pointermove', moveDrag);
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);
    wrap.querySelectorAll('[data-h]').forEach((h) => {
      h.addEventListener('pointerdown', (e) => startDrag(e, h.dataset.h));
      h.addEventListener('pointermove', moveDrag);
      h.addEventListener('pointerup', endDrag);
      h.addEventListener('pointercancel', endDrag);
    });

    const read = (mode) => {
      if (mode === 'full') { close(); resolve({ dataUrl, cropped: false }); return; }
      const ib = imgRect();
      const scale = img.naturalWidth / ib.dw;
      const sx = Math.round((rect.x - ib.dx) * scale);
      const sy = Math.round((rect.y - ib.dy) * scale);
      const sw = Math.round(rect.w * scale);
      const sh = Math.round(rect.h * scale);
      if (sw < 8 || sh < 8) { close(); resolve({ dataUrl, cropped: false }); return; } // degenerate box → whole photo
      const c = document.createElement('canvas');
      c.width = sw; c.height = sh;
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      close();
      resolve({ dataUrl: c.toDataURL('image/jpeg', 0.9), cropped: true });
    };
    $('[data-read]', wrap).addEventListener('click', () => read('crop'));
    $('[data-full]', wrap).addEventListener('click', () => read('full'));
    // X closes the modal AND ends the flow (no AI call)
    $('[data-close]', wrap).addEventListener('click', () => { close(); resolve(null); });
  });
}

function labelReviewModal(dataUrl) {
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Reading the label…</div>
    </div>
    <div class="photo-frame"><img src="${dataUrl}" alt=""><div class="photo-scanline"></div></div>
    <div class="ai-status"><div class="spinner"></div><span>AI is reading the nutrition panel…</span></div>
  `);

  fetch('/api/parse-label', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: dataUrl }),
  })
    .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
    .then(({ ok, j }) => {
      if (!ok || !j.result) throw new Error(j.message || 'parse_failed');
      const res = j.result;
      if (!res.found) throw new Error('no_panel');
      labelConfirmModal(dataUrl, res);
      fireEvent('scan_label');
      close();
    })
    .catch((e) => {
      if (NET.isOffline()) {
        wrap.querySelector('.ai-status').outerHTML = `<div class="empty-state"><b>You're offline.</b><br>Label photos need a connection. Scan the barcode or type the numbers in — both work without signal.</div>`;
        wrap.querySelector('.modal-title').textContent = "Offline — can't read labels";
        const byHand = document.createElement('button');
        byHand.className = 'btn primary';
        byHand.textContent = 'Enter the numbers by hand';
        byHand.addEventListener('click', () => { close(); manualModal(); });
        const byCode = document.createElement('button');
        byCode.className = 'btn ghost';
        byCode.textContent = 'Type the barcode instead';
        byCode.addEventListener('click', () => { close(); barcodeEntryModal(); });
        wrap.querySelector('.modal').appendChild(byHand);
        wrap.querySelector('.modal').appendChild(byCode);
        return;
      }
      if (/ai_key_rejected|ai_quota|monthly AI allowance|Label reading is offline/i.test(e.message || '')) {
        wrap.querySelector('.ai-status').outerHTML = `<div class="empty-state"><b>Can't read labels right now.</b><br>Label photos need an AI service that's unavailable at the moment — nothing is wrong with your photo. Scan the barcode or type the numbers in; both work and take seconds.</div>`;
        wrap.querySelector('.modal-title').textContent = "Can't read labels right now";
        const byHand = document.createElement('button');
        byHand.className = 'btn primary';
        byHand.textContent = 'Enter the numbers by hand';
        byHand.addEventListener('click', () => { close(); manualModal(); });
        const byCode = document.createElement('button');
        byCode.className = 'btn ghost';
        byCode.textContent = 'Type the barcode instead';
        byCode.addEventListener('click', () => { close(); barcodeEntryModal(); });
        wrap.querySelector('.modal').appendChild(byHand);
        wrap.querySelector('.modal').appendChild(byCode);
        return;
      }
      const msg = e.message === 'no_panel'
        ? `Couldn't spot a nutrition panel in that photo. Get the <b>"NUTRITION INFORMATION"</b> box in frame, flat and in focus.`
        : e.message === 'parse_failed' || e.message?.includes('read')
          ? esc(e.message)
          : `Couldn't read the label (${esc(e.message)}). Try again with a flatter, closer photo.`;
      wrap.querySelector('.ai-status').outerHTML = `<div class="empty-state">${msg}</div>`;
      wrap.querySelector('.modal-title').textContent = "Couldn't read it";
      const retry = document.createElement('button');
      retry.className = 'btn primary';
      retry.textContent = 'Try another photo';
      retry.addEventListener('click', () => { close(); captureLabel(); });
      wrap.querySelector('.modal').appendChild(retry);
    });
}

function labelConfirmModal(dataUrl, res) {
  const use100 = res.has_per_100g && res.per_100g.energy_kcal !== null || (res.has_per_100g && res.per_100g.energy_kj !== null);
  const basis = use100 ? '100g' : 'serve';
  const src = basis === '100g' ? res.per_100g : res.per_serve;
  const kjToKcal = src.energy_kcal === null && src.energy_kj !== null;
  const kcalVal = src.energy_kcal ?? (kjToKcal ? Math.round(src.energy_kj / 4.184) : '');

  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Check what I read</div>
    </div>
    <div class="photo-frame" style="max-height:180px"><img src="${dataUrl}" alt=""></div>
    <div class="field"><span>Name</span><input id="l-name" value="${esc(res.product_name || '')}" placeholder="Product name"></div>
    <div class="field"><span>Brand</span><input id="l-brand" value="${esc(res.brand || '')}" placeholder="Brand"></div>
    <div class="qty-presets" style="justify-content:flex-start">
      <button class="qty-preset${basis === '100g' ? ' sel' : ''}" data-basis="100g" type="button">per 100 g</button>
      <button class="qty-preset${basis === 'serve' ? ' sel' : ''}" data-basis="serve" type="button">per serve</button>
    </div>
    <div class="nutri-grid">
      <label class="field"><span>Energy (kcal ${basis === '100g' ? '/100g' : '/serve'})</span><input id="l-kcal" type="number" inputmode="decimal" value="${kcalVal}"></label>
      <label class="field"><span>Protein (g)</span><input id="l-p" type="number" inputmode="decimal" value="${src.protein_g ?? ''}"></label>
      <label class="field"><span>Carbs (g)</span><input id="l-c" type="number" inputmode="decimal" value="${src.carbs_g ?? ''}"></label>
      <label class="field"><span>Fat (g)</span><input id="l-f" type="number" inputmode="decimal" value="${src.fat_g ?? ''}"></label>
    </div>
    <div class="field"><span>Serving size (optional)</span><input id="l-serving" value="${esc(res.serve_size_text || '')}" placeholder="e.g. 2 slices (78 g)"></div>
    <button class="fav-toggle-bar on" data-lfav type="button" aria-pressed="true">
      <span class="fav-toggle-star">★</span>
      <span class="fav-toggle-txt"><b>Save to Favourites &amp; My Foods</b><small>So you never have to scan this label again</small></span>
      <span class="fav-toggle-state">ON</span>
    </button>
    <p class="nutri-note">${kjToKcal ? '⚡ Energy was shown in kJ — converted to kcal (÷ 4.184). ' : ''}${res.notes ? esc(res.notes) + ' ' : ''}Fix anything the AI misread, then continue.</p>
    <div class="label-actions">
      <button class="btn primary" data-next type="button">Save &amp; log food</button>
      <button class="btn ghost" data-save-only type="button">★ Save to Favourites only</button>
    </div>
  `);

  let selBasis = basis;
  let saveToFavs = true;
  const get = (id) => $(id, wrap).value;
  const buildFood = () => {
    const serve = get('#l-serving');
    const grams = /([\d.]+)\s*g/i.exec(serve)?.[1];
    return {
      name: get('#l-name').trim() || 'Scanned food',
      brand: get('#l-brand').trim() || null,
      basis: selBasis,
      kcal: pNum(get('#l-kcal')),
      p: pNum(get('#l-p')),
      c: pNum(get('#l-c')),
      f: pNum(get('#l-f')),
      servingLabel: serve || null,
      servingGrams: grams ? parseFloat(grams) : null,
      source: 'ai',
    };
  };

  wrap.addEventListener('click', (e) => {
    const lfav = e.target.closest('[data-lfav]');
    if (lfav) {
      saveToFavs = !saveToFavs;
      lfav.classList.toggle('on', saveToFavs);
      lfav.setAttribute('aria-pressed', saveToFavs ? 'true' : 'false');
      $('.fav-toggle-star', lfav).textContent = saveToFavs ? '★' : '☆';
      $('.fav-toggle-state', lfav).textContent = saveToFavs ? 'ON' : 'OFF';
      vib(6);
      return;
    }
    const b = e.target.closest('[data-basis]');
    if (b && b.dataset.basis !== selBasis) {
      // switch basis: fill from the other column if we have it
      selBasis = b.dataset.basis;
      const d = selBasis === '100g' ? res.per_100g : res.per_serve;
      const kj = d.energy_kcal === null && d.energy_kj !== null;
      const kv = d.energy_kcal ?? (kj ? Math.round(d.energy_kj / 4.184) : '');
      if (kv !== '' && kv !== null) $('#l-kcal', wrap).value = kv;
      if (d.protein_g !== null) $('#l-p', wrap).value = d.protein_g;
      if (d.carbs_g !== null) $('#l-c', wrap).value = d.carbs_g;
      if (d.fat_g !== null) $('#l-f', wrap).value = d.fat_g;
      $$('[data-basis]', wrap).forEach((x) => x.classList.toggle('sel', x === b));
      return;
    }
    if (e.target.closest('[data-save-only]')) {
      const food = buildFood();
      if (!food.kcal) { toast('Energy value needed', 'i-x'); return; }
      S.saveFood(food, { fav: true });
      vib(12);
      close();
      toast(`${food.name} saved to Favourites & My Foods ★`);
      return;
    }
    if (e.target.closest('[data-next]')) {
      const food = buildFood();
      if (!food.kcal) { toast('Energy value needed', 'i-x'); return; }
      const fid = S.saveFood(food, { fav: saveToFavs });
      if (fid) food.id = fid;
      if (saveToFavs) toast(`${food.name} saved to Favourites ★`);
      close();
      portionModal(food);
    }
    if (e.target.closest('[data-close]')) close();
  });
}

/* ══════════ manual entry ══════════ */
function manualModal() {
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Enter manually</div>
    </div>
    <div class="field"><span>Name</span><input id="m-name" placeholder="e.g. Mum's lasagna"></div>
    <div class="qty-presets" style="justify-content:flex-start">
      <button class="qty-preset sel" data-basis="100g" type="button">per 100 g</button>
      <button class="qty-preset" data-basis="serve" type="button">per serve</button>
    </div>
    <div class="nutri-grid">
      <label class="field"><span>Energy (kcal)</span><input id="m-kcal" type="number" inputmode="decimal"></label>
      <label class="field"><span>Protein (g)</span><input id="m-p" type="number" inputmode="decimal"></label>
      <label class="field"><span>Carbs (g)</span><input id="m-c" type="number" inputmode="decimal"></label>
      <label class="field"><span>Fat (g)</span><input id="m-f" type="number" inputmode="decimal"></label>
    </div>
    <div class="field"><span>Serving size (optional, if per serve)</span><input id="m-serving" placeholder="e.g. 1 bowl (350 g)"></div>
    <button class="btn primary" data-next type="button">Next →</button>
  `);
  let selBasis = '100g';
  wrap.addEventListener('click', (e) => {
    const b = e.target.closest('[data-basis]');
    if (b) { selBasis = b.dataset.basis; $$('[data-basis]', wrap).forEach((x) => x.classList.toggle('sel', x === b)); return; }
    if (e.target.closest('[data-next]')) {
      const name = $('#m-name', wrap).value.trim();
      const kcal = parseFloat($('#m-kcal', wrap).value);
      if (!name || !isFinite(kcal)) { toast('Name and energy needed', 'i-x'); return; }
      const serve = $('#m-serving', wrap).value;
      const grams = /([\d.]+)\s*g/i.exec(serve)?.[1];
      const food = {
        name, brand: null, basis: selBasis, kcal,
        p: pNum($('#m-p', wrap).value),
        c: pNum($('#m-c', wrap).value),
        f: pNum($('#m-f', wrap).value),
        servingLabel: serve || null, servingGrams: grams ? parseFloat(grams) : null,
        source: 'manual',
      };
      const wasFav = S.isFoodFav(name);
      S.saveFood(food);
      if (!wasFav) toast('Saved to favourites ★');
      close();
      portionModal(food);
    }
    if (e.target.closest('[data-close]')) close();
  });
}

/* ══════════ 7-day nutrition balance & gaps ══════════ */
const GAPS_KEY = 'fuel_gaps_v1';
let gapsBusy = false;

/* ══════════ in-season produce (deterministic AU calendar) ══════════
   Broad monthly guide per climate zone — not AI numbers. Zone labels:
   qld = QLD/NT (tropical–subtropical) · nsw = NSW/ACT (temperate)
   vic = VIC/TAS (cool) · sawa = SA/WA (mediterranean) */
const SEASONAL_ZONES = [
  { id: 'qld', label: 'QLD/NT' },
  { id: 'nsw', label: 'NSW/ACT' },
  { id: 'vic', label: 'VIC/TAS' },
  { id: 'sawa', label: 'SA/WA' },
];
const SEASONAL_FOODS = {
  qld: {
    Jan: ['Mango', 'Pineapple', 'Papaya', 'Lychee', 'Banana', 'Avocado', 'Tomato', 'Zucchini', 'Sweet corn', 'Cucumber'],
    Feb: ['Mango', 'Pineapple', 'Papaya', 'Banana', 'Avocado', 'Tomato', 'Zucchini', 'Capsicum', 'Cucumber', 'Sweet potato'],
    Mar: ['Pineapple', 'Papaya', 'Banana', 'Avocado', 'Lime & lemon', 'Tomato', 'Zucchini', 'Sweet potato', 'Pumpkin', 'Green beans'],
    Apr: ['Banana', 'Avocado', 'Citrus', 'Papaya', 'Broccoli', 'Cauliflower', 'Pumpkin', 'Sweet potato', 'Green beans', 'Snow peas'],
    May: ['Banana', 'Avocado', 'Mandarin', 'Orange', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Sweet potato', 'Silverbeet', 'Leek'],
    Jun: ['Mandarin', 'Orange', 'Grapefruit', 'Avocado', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip'],
    Jul: ['Mandarin', 'Orange', 'Grapefruit', 'Avocado', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Sweet potato'],
    Aug: ['Citrus', 'Avocado', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Silverbeet', 'Leek', 'Sweet potato'],
    Sep: ['Strawberry', 'Banana', 'Avocado', 'Broccoli', 'Asparagus', 'Green beans', 'Zucchini', 'Capsicum', 'Lettuce', 'Spring onion'],
    Oct: ['Strawberry', 'Banana', 'Avocado', 'Asparagus', 'Green beans', 'Zucchini', 'Capsicum', 'Tomato', 'Lettuce', 'Sweet corn'],
    Nov: ['Strawberry', 'Mango (early)', 'Pineapple', 'Banana', 'Avocado', 'Green beans', 'Zucchini', 'Capsicum', 'Tomato', 'Sweet corn', 'Cucumber', 'Peas'],
    Dec: ['Mango', 'Pineapple', 'Banana', 'Avocado', 'Lychee', 'Tomato', 'Zucchini', 'Capsicum', 'Sweet corn', 'Cucumber', 'Green beans'],
  },
  nsw: {
    Jan: ['Peach', 'Nectarine', 'Berries', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Cucumber', 'Green beans', 'Watermelon', 'Rockmelon'],
    Feb: ['Peach', 'Nectarine', 'Berries', 'Grapes', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Cucumber', 'Green beans', 'Pumpkin'],
    Mar: ['Apple (early)', 'Pear', 'Grapes', 'Figs', 'Tomato', 'Zucchini', 'Pumpkin', 'Sweet potato', 'Beetroot', 'Broccoli'],
    Apr: ['Apple', 'Pear', 'Quince', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Sweet potato'],
    May: ['Apple', 'Pear', 'Quince', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Parsnip'],
    Jun: ['Apple', 'Pear', 'Orange', 'Mandarin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip', 'Leek'],
    Jul: ['Apple', 'Pear', 'Orange', 'Mandarin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip', 'Leek'],
    Aug: ['Apple', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Silverbeet'],
    Sep: ['Asparagus', 'Strawberry', 'Broccoli', 'Cauliflower', 'Green beans', 'Peas', 'Zucchini', 'Lettuce', 'Spring onion', 'Spinach'],
    Oct: ['Asparagus', 'Strawberry', 'Green beans', 'Peas', 'Zucchini', 'Capsicum', 'Tomato', 'Lettuce', 'Sweet corn', 'Spinach'],
    Nov: ['Strawberry', 'Cherries (late)', 'Asparagus', 'Green beans', 'Peas', 'Zucchini', 'Capsicum', 'Tomato', 'Sweet corn', 'Lettuce'],
    Dec: ['Cherries', 'Berries', 'Peach', 'Nectarine', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Cucumber', 'Green beans', 'Peas'],
  },
  vic: {
    Jan: ['Berries', 'Stone fruit', 'Cherries', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Green beans', 'Peas', 'Cucumber'],
    Feb: ['Berries', 'Stone fruit', 'Grapes', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Green beans', 'Pumpkin', 'Leek'],
    Mar: ['Apple', 'Pear', 'Berries', 'Tomato', 'Zucchini', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Beetroot', 'Leek'],
    Apr: ['Apple', 'Pear', 'Quince', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Parsnip'],
    May: ['Apple', 'Pear', 'Quince', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Parsnip', 'Brussels sprouts'],
    Jun: ['Apple', 'Pear', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip', 'Leek', 'Brussels sprouts'],
    Jul: ['Apple', 'Pear', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip', 'Leek'],
    Aug: ['Apple', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Silverbeet'],
    Sep: ['Asparagus', 'Strawberry', 'Broccoli', 'Cauliflower', 'Green beans', 'Peas', 'Spinach', 'Lettuce', 'Leek', 'Spring onion'],
    Oct: ['Asparagus', 'Strawberry', 'Green beans', 'Peas', 'Zucchini', 'Spinach', 'Lettuce', 'Broccoli', 'Cauliflower', 'Spring onion'],
    Nov: ['Strawberry', 'Asparagus', 'Green beans', 'Peas', 'Zucchini', 'Broccoli', 'Cauliflower', 'Lettuce', 'Spinach', 'Spring onion'],
    Dec: ['Cherries', 'Berries', 'Stone fruit', 'Tomato', 'Zucchini', 'Green beans', 'Peas', 'Broccoli', 'Cauliflower', 'Sweet corn'],
  },
  sawa: {
    Jan: ['Stone fruit', 'Grapes', 'Berries', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Cucumber', 'Green beans', 'Rockmelon'],
    Feb: ['Stone fruit', 'Grapes', 'Berries', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Cucumber', 'Green beans', 'Pumpkin'],
    Mar: ['Apple', 'Pear', 'Grapes', 'Figs', 'Tomato', 'Zucchini', 'Pumpkin', 'Broccoli', 'Cauliflower', 'Beetroot', 'Sweet potato'],
    Apr: ['Apple', 'Pear', 'Quince', 'Broccoli', 'Cauliflower', 'Cabbage', 'Pumpkin', 'Beetroot', 'Carrot', 'Leek', 'Sweet potato'],
    May: ['Apple', 'Pear', 'Quince', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Parsnip'],
    Jun: ['Apple', 'Pear', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip', 'Leek'],
    Jul: ['Apple', 'Pear', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Parsnip', 'Leek'],
    Aug: ['Apple', 'Citrus', 'Broccoli', 'Cauliflower', 'Cabbage', 'Beetroot', 'Carrot', 'Leek', 'Silverbeet'],
    Sep: ['Asparagus', 'Strawberry', 'Green beans', 'Peas', 'Zucchini', 'Broccoli', 'Cauliflower', 'Lettuce', 'Spinach', 'Spring onion'],
    Oct: ['Asparagus', 'Strawberry', 'Green beans', 'Peas', 'Zucchini', 'Capsicum', 'Tomato', 'Lettuce', 'Sweet corn', 'Spinach'],
    Nov: ['Strawberry', 'Cherries (late)', 'Asparagus', 'Green beans', 'Peas', 'Zucchini', 'Capsicum', 'Tomato', 'Sweet corn', 'Lettuce'],
    Dec: ['Cherries', 'Berries', 'Stone fruit', 'Tomato', 'Zucchini', 'Sweet corn', 'Capsicum', 'Cucumber', 'Green beans', 'Peas'],
  },
};
const SEASON_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function seasonalZone() {
  return S.getSetting('region') || 'qld';
}
function seasonalList() {
  const now = new Date();
  const month = SEASON_MONTHS[now.getMonth()];
  const zone = SEASONAL_FOODS[seasonalZone()] || SEASONAL_FOODS.qld;
  return { month, items: zone[month] || [] };
}

function renderSeasonal() {
  const host = $('#gaps-season');
  if (!host) return;
  const { month, items } = seasonalList();
  const zone = seasonalZone();
  host.innerHTML = `
    <div class="season-row">
      <span class="season-title">In season now · ${month}</span>
      <button class="season-region" id="btn-season-region" type="button">${esc(zone).toUpperCase()}</button>
    </div>
    <div class="season-chips">${items.map((f) => `<span class="season-chip">${esc(f)}</span>`).join('')}</div>
    <p class="season-note">Picked at the right time, in your region — fresher, cheaper, and no cold-storage gassing.</p>`;
}

function cycleSeasonZone() {
  const zones = SEASONAL_ZONES.map((z) => z.id);
  const cur = seasonalZone();
  const next = zones[(zones.indexOf(cur) + 1) % zones.length] || 'qld';
  S.setSetting('region', next);
  renderSeasonal();
}

$('#gaps-season')?.addEventListener('click', (e) => {
  if (e.target.closest('#btn-season-region')) cycleSeasonZone();
});

function readCachedGaps() {
  try { return JSON.parse(localStorage.getItem(GAPS_KEY) || 'null'); } catch { return null; }
}

function build7DayGapsPayload() {
  const days = S.recentDays(7);
  const st = S.getState();
  const map = new Map();
  let daysLogged = 0;
  for (const d of days) {
    const day = (st.logs && st.logs[d.key]) || null;
    const meals = day && day.meals ? day.meals : {};
    const entries = Object.values(meals).flat().filter((e) => e && typeof e.name === 'string' && e.name.trim());
    if (!entries.length) continue;
    daysLogged++;
    for (const e of entries) {
      const name = String(e.name).trim();
      const key = name.toLowerCase();
      const prev = map.get(key) || { name, count: 0, kcal: 0, p: 0, c: 0, f: 0 };
      prev.count += 1;
      prev.kcal += Math.round(Number(e.kcal) || 0);
      prev.p += Math.round(Number(e.p) || 0);
      prev.c += Math.round(Number(e.c) || 0);
      prev.f += Math.round(Number(e.f) || 0);
      map.set(key, prev);
    }
  }
  const items = Array.from(map.values()).sort((a, b) => b.count - a.count || b.kcal - a.kcal).slice(0, 40);
  const { month, items: inSeason } = seasonalList();
  let vegTotal = 0, fruitTotal = 0, fvDays = 0;
  for (const d of days) {
    const fv = fvForDay(d.key);
    if (fv.veg || fv.fruit) fvDays++;
    vegTotal += fv.veg;
    fruitTotal += fv.fruit;
  }
  return {
    daysLogged,
    goal: { kcal: st.goals.kcal, protein: st.goals.protein },
    region: seasonalZone(),
    season: { month, inSeason },
    fruitVeg: { avgVeg: Math.round((vegTotal / 7) * 10) / 10, avgFruit: Math.round((fruitTotal / 7) * 10) / 10, daysWith: fvDays },
    items,
  };
}

function renderNutritionGaps() {
  const body = $('#gaps-body');
  const btn = $('#btn-gaps-refresh');
  const sub = $('#gaps-sub');
  if (!body || !btn) return;
  const cached = readCachedGaps();
  if (gapsBusy) {
    btn.disabled = true;
    btn.textContent = 'Analysing…';
    body.innerHTML = `<p class="muted sm">Scanning your last 7 days of food logs…</p>`;
    return;
  }
  btn.disabled = false;
  btn.textContent = cached ? 'Refresh' : 'Analyse';
  if (!cached) {
    body.innerHTML = `<p class="muted sm">Tap <b>Analyse</b> to spot likely vitamin, mineral or fibre gaps from your last 7 days of logged foods.</p>`;
    return;
  }
  if (sub && cached.generatedAt) {
    const dt = new Date(cached.generatedAt);
    sub.textContent = `Updated ${dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}`;
  }
  const gapsHtml = (cached.gaps || []).map((g) => `
    <div class="gap-row">
      <div class="gap-nutr">${esc(g.nutrient)}</div>
      ${g.why ? `<div class="gap-why">${esc(g.why)}</div>` : ''}
      ${g.swap ? `<div class="gap-swap">${esc(g.swap)}</div>` : ''}
    </div>`).join('');
  const foodsHtml = (cached.next3Days || []).map((x, idx) => `
    <div class="gap-food">
      <div class="gap-food-info">
        <div class="gap-food-name">${esc(x.food)}</div>
        <div class="gap-food-reason">${esc(x.reason)} · ${x.kcal} kcal · ${x.p}g P</div>
      </div>
      <button class="gap-save-btn" data-gap-save="${idx}" type="button">☆ Save</button>
    </div>`).join('');
  body.innerHTML = `
    <div class="gaps-headline">${esc(cached.headline || '')}</div>
    ${gapsHtml ? `<div class="gaps-chips">${gapsHtml}</div>` : ''}
    ${foodsHtml ? `<div class="gaps-foods-title">Eat over the next 3 days</div><div class="gaps-foods">${foodsHtml}</div>` : ''}`;
}

async function runNutritionGaps() {
  if (gapsBusy) return;
  const payload = build7DayGapsPayload();
  if (!payload.items.length) {
    toast('Log a few foods first so I can spot your 7-day patterns');
    return;
  }
  gapsBusy = true;
  renderNutritionGaps();
  try {
    const r = await fetch('/api/nutrition-gaps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok || !j.result) throw new Error(j.message || 'Analysis failed');
    localStorage.setItem(GAPS_KEY, JSON.stringify(j.result));
    toast('7-day balance updated');
  } catch (e) {
    if (NET.isOffline()) toast("You're offline — the 7-day balance check needs a connection", 'i-x');
    else toast(e.message || 'Could not analyse your last 7 days');
  } finally {
    gapsBusy = false;
    renderNutritionGaps();
  }
}

$('#btn-gaps-refresh')?.addEventListener('click', runNutritionGaps);
$('#gaps-body')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-gap-save]');
  if (!b) return;
  const cached = readCachedGaps();
  const item = cached?.next3Days?.[Number(b.dataset.gapSave)];
  if (!item) return;
  S.saveFood({
    name: item.food,
    brand: 'FUEL Balance',
    kcal: item.kcal,
    p: item.p,
    c: item.c,
    f: item.f,
    unit: 'serve',
    servingGrams: 100,
  }, { fav: true });
  b.classList.add('saved');
  b.textContent = '★ Saved';
  toast(`Saved "${item.food}" to Favourites`);
});

/* ══════════ history ══════════ */
const METRIC_META = {
  kcal: { legend: 'Daily kcal vs goal', unit: 'kcal' },
  protein: { legend: 'Daily protein vs goal', unit: 'g' },
};

function renderHistory() {
  renderSeasonal();
  renderNutritionGaps();
  const days = S.recentDays(14);
  const st = S.getState();
  const meta = METRIC_META[histMetric] || METRIC_META.kcal;
  const goal = histMetric === 'protein' ? st.goals.protein : st.goals.kcal;
  const val = (d) => (histMetric === 'protein' ? d.totals.p : d.totals.kcal);

  $('#hist-legend').textContent = meta.legend;
  $$('#hist-metrics .chip').forEach((c) => c.classList.toggle('sel', c.dataset.metric === histMetric));

  const logged = days.filter((d) => d.any);
  const avg = logged.length ? Math.round(logged.reduce((a, d) => a + val(d), 0) / logged.length) : 0;
  $('#hist-avg').textContent = logged.length ? `avg ${fmt(avg)} ${meta.unit} · goal ${fmt(goal)} ${meta.unit}` : '';

  CH.bars($('#hist-chart'), {
    data: days.slice().reverse().map((d) => ({ label: d.key.slice(8), value: val(d) })),
    goal,
    cssH: 120,
    labelEvery: 3,
    overColor: histMetric === 'kcal', // over-goal red only means something for calories
  });

  const list = $('#history-list');
  if (!logged.length) {
    list.innerHTML = `<div class="empty-state">No days logged yet.<br>Once you start logging, your history lands here.</div>`;
    return;
  }
  list.innerHTML = logged
    .map((d) => {
      const t = d.totals;
      const under = histMetric === 'protein' ? t.p >= st.goals.protein : t.kcal <= st.goals.kcal;
      const num = histMetric === 'protein' ? fmt(Math.round(t.p)) + 'g' : fmt(t.kcal);
      return `<button class="hrow" data-day="${d.key}" type="button">
      <div class="hrow-day"><div class="hrow-date">${S.fmtDate(d.key)}</div><div class="hrow-sub">P ${fmt(Math.round(t.p))}g · C ${fmt(Math.round(t.c))}g · F ${fmt(Math.round(t.f))}g</div></div>
      <div class="hrow-kcal ${under ? 'under' : 'over'}">${num}</div>
      <svg class="hrow-chev"><use href="#i-chev"/></svg>
    </button>`;
    })
    .join('');
}

/* ══════════ this week (mini chart on Today) ══════════ */
function renderWeek() {
  const panel = $('#week-panel');
  if (!panel) return;
  const days = S.recentDays(7).slice().reverse(); // oldest → newest
  const goal = S.getState().goals.kcal;
  const logged = days.filter((d) => d.any);
  const avg = logged.length ? Math.round(logged.reduce((a, d) => a + d.totals.kcal, 0) / logged.length) : 0;
  $('#week-sub').textContent = logged.length ? `avg ${fmt(avg)} kcal · ${logged.length}/7 logged` : 'nothing logged yet';
  const hi = days.findIndex((d) => d.key === selDate);
  CH.bars($('#week-chart'), {
    data: days.map((d) => {
      const [y, m, dd] = d.key.split('-').map(Number);
      const wd = new Date(y, m - 1, dd).toLocaleDateString('en-AU', { weekday: 'narrow' });
      return { label: wd, value: d.totals.kcal };
    }),
    goal,
    cssH: 64,
    labelEvery: 1,
    highlight: hi,
    padB: 16,
    padT: 10,
  });
}

/* ══════════ body weight log ══════════ */
function weightModal() {
  const latest = S.latestWeight();
  const cur = S.getWeight(selDate) ?? latest?.kg ?? S.getState().profile.weight;
  const recent = S.weightSeries().slice(-5).reverse();
  const rows = recent
    .map((w) => `<div class="wt-row"><span>${S.fmtDate(w.key)}</span><b>${fmt(w.kg, 1)} kg</b></div>`)
    .join('');
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Log weight</div>
    </div>
    <div class="field"><span>Weight for ${S.fmtDate(selDate)} (kg)</span>
      <input id="w-val" type="number" inputmode="decimal" step="0.1" min="30" max="250" value="${fmt(cur, 1)}"></div>
    ${rows ? `<div class="wt-list">${rows}</div>` : ''}
    <p class="nutri-note">Recent check-ins above. Your latest entry keeps the calorie target in sync — the date chip decides which day it lands on.</p>
    <button class="btn primary" data-save type="button">Save weight</button>
  `);
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-save]')) {
      const v = parseFloat($('#w-val', wrap).value);
      if (!(v >= 30 && v <= 250)) { toast('Enter a weight between 30–250 kg', 'i-x'); return; }
      S.logWeight(selDate, Math.round(v * 10) / 10);
      close();
      renderToday();
      vib(12);
      toast(`Weight logged — ${fmt(Math.round(v * 10) / 10, 1)} kg`);
    }
  });
}

/* ══════════ goals & AI coach (screen) ══════════ */
const GOAL_DEFAULTS = {
  lose: { goalType: 'lose', rate: 0.5 },
  muscle: { goalType: 'gain', rate: 0.5 },
  strength: { goalType: 'gain', rate: 0.25 },
  maintain: { goalType: 'maintain', rate: 0.5 },
};
const ASPIR_LABELS = { lose: 'Lose fat', muscle: 'Build muscle', strength: 'Get stronger', maintain: 'Maintain' };
const PROGRAM_NAMES = { strength: 'Foundation Strength 5×5', muscle: 'Muscle Builder', lean: 'Lean & Athletic' };

function aspirOf(p) {
  if (p.aspir) return p.aspir;
  return p.goalType === 'lose' ? 'lose' : p.goalType === 'gain' ? 'muscle' : 'maintain';
}

function renderGoals() {
  const body = $('#goals-body');
  if (!body) return;
  const st = S.getState();
  const p = st.profile;
  const aspir = aspirOf(p);
  const t0 = S.computeTargets(p);
  const cand = {
    lose: S.computeTargets({ ...p, goalType: 'lose' }),
    maintain: S.computeTargets({ ...p, goalType: 'maintain' }),
    gain: S.computeTargets({ ...p, goalType: 'gain' }),
  };
  const chips = Object.entries(ASPIR_LABELS)
    .map(([id, label]) => `<button class="chip${aspir === id ? ' sel' : ''}" data-aspir="${id}" type="button">${label}</button>`)
    .join('');

  const err = S.getSetting('coachPlanError');
  const plan = S.getSetting('coachPlan');
  let planHTML;
  if (coachBusy) {
    planHTML = `<div class="panel"><div class="loading-row">The coach is reading your stats, meals and workouts…</div></div>`;
  } else if (plan) {
    const r = plan.result || {};
    const t2 = S.computeTargets({ ...p, goalType: r.strategy || 'maintain', rate: r.rateRecommend || p.rate });
    const rateTxt = r.strategy === 'maintain' ? 'maintain your weight' : `${r.strategy === 'lose' ? 'lose' : 'gain'} ~${r.rateRecommend || 0.5} kg/week`;
    const curPid = S.getSetting('programId');
    const progRow = r.program && r.program !== 'keep'
      ? (r.program === curPid
        ? `<p class="muted sm plan-prog-line">Training: stay on <b>${PROGRAM_NAMES[r.program] || r.program}</b> — ${esc(r.programWhy || '')}</p>`
        : `<div class="plan-prog"><div><b>Switch to ${PROGRAM_NAMES[r.program] || r.program}?</b><div class="muted sm">${esc(r.programWhy || '')}</div></div><button class="btn ghost sm-btn" id="btn-apply-program" type="button">Switch</button></div>`)
      : `<p class="muted sm plan-prog-line">Training: ${esc(r.programWhy || 'Stay on your current program — it fits your goal.')}</p>`;
    planHTML = `
    <div class="panel plan-panel">
      <div class="plan-head"><svg class="plan-spark"><use href="#i-spark"/></svg><h2 class="ph2">The coach's plan</h2></div>
      <p class="plan-sum">${esc(r.summary || '')}</p>
      <div class="plan-targets">
        <div class="pt-big"><span>${fmt(t2.kcal)}</span><span class="unit">kcal / day</span></div>
        <div class="pt-sub">to ${rateTxt} · P ${t2.protein} g · C ${t2.carbs} g · F ${t2.fat} g</div>
        ${r.targetNote ? `<div class="pt-note muted">${esc(r.targetNote)}</div>` : ''}
      </div>
      ${r.strategyWhy ? `<p class="plan-why muted">${esc(r.strategyWhy)}</p>` : ''}
      <button class="btn primary" id="btn-apply-targets" type="button">Use these targets</button>
      ${progRow}
      ${(r.focusExercises || []).length ? `<div class="plan-focus"><span class="muted sm">Focus lifts</span>${r.focusExercises.map((x) => `<span class="mini-chip">${esc(x)}</span>`).join('')}</div>` : ''}
      ${(r.tips || []).length ? `<ul class="plan-tips">${r.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <div class="plan-foot"><span class="muted sm">Asked ${new Date(plan.ts).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${plan.basisDays ? ` · from ${plan.basisDays} logged day${plan.basisDays === 1 ? '' : 's'}` : ''}</span>
        <button class="link-btn" id="btn-ask-coach" type="button">Ask again</button></div>
    </div>`;
  } else {
    planHTML = `
    <div class="panel coach-cta">
      ${err ? `<p class="coach-err">${esc(err)}</p>` : ''}
      <button class="btn primary" id="btn-ask-coach" type="button">Ask the AI coach</button>
      ${isPro() ? '' : '<span class="pro-pill">FUEL Pro</span>'}
      <p class="hint muted">Reads your stats, the last 2 weeks of eating, your weigh-ins and your workouts — then recommends your calories, macros and training.</p>
    </div>`;
  }

  body.innerHTML = `
    <button class="link-btn" data-goals-back type="button">← Back</button>

    <div class="panel">
      <h2 class="ph2">What do you want?</h2>
      <div class="chip-row wrap" id="goal-aspir">${chips}</div>
      <div class="field-2">
        <label class="field"><span>Target weight (kg — optional)</span>
          <input id="goal-target" type="number" inputmode="decimal" step="0.1" min="30" max="250" placeholder="${fmt(p.weight, 1)}" value="${p.targetWeight ?? ''}"></label>
        <label class="field"><span>Pace (kg / week)</span>
          <select id="goal-rate">
            <option value="0.25"${+p.rate === 0.25 ? ' selected' : ''}>0.25 — slow &amp; steady</option>
            <option value="0.5"${+p.rate === 0.5 ? ' selected' : ''}>0.5 — standard</option>
            <option value="0.75"${+p.rate === 0.75 ? ' selected' : ''}>0.75 — ambitious</option>
          </select></label>
      </div>
      <label class="field"><span>Daily calorie target — set it yourself (optional)</span>
        <input id="goal-cals" type="number" inputmode="numeric" min="800" max="8000" placeholder="leave blank — the calculator sets it" value="${st.goals.kcalLock ? st.goals.kcal : ''}"></label>
      <div class="chip-row wrap" style="margin-top:6px">
        <button class="btn ghost sm-btn" id="btn-set-cals" type="button">Set my calorie target</button>
        <button class="btn ghost sm-btn" id="btn-open-calcalc" type="button">Calorie calculator</button>
        ${st.goals.kcalLock ? '<button class="link-btn" id="btn-clear-cals" type="button">Back to the calculator</button>' : ''}
      </div>
      <p class="hint muted">${st.goals.kcalLock
        ? `Locked to your own number — <b>${fmt(st.goals.kcal)} kcal</b>. Weigh-ins and profile changes won't overwrite it until you go back to the calculator.`
        : `Currently ${fmt(st.goals.kcal)} kcal from your stats. Type a number here to lock your own target (e.g. a short cut).`}</p>
      <label class="field"><span>Anything I should know? (optional)</span>
        <input id="goal-notes" type="text" maxlength="400" placeholder="injuries, what you enjoy, foods you avoid…" value="${esc(p.notes || '')}"></label>
    </div>

    <div class="panel">
      <h2 class="ph2">Your numbers</h2>
      <div class="goal-stats">
        <div><b>${fmt(t0.bdee)}</b><span>burn / day</span></div>
        <div><b>${fmt(cand.lose.kcal)}</b><span>lose fat</span></div>
        <div><b>${fmt(cand.maintain.kcal)}</b><span>maintain</span></div>
        <div><b>${fmt(cand.gain.kcal)}</b><span>gain muscle</span></div>
      </div>
      <p class="hint muted">Calculated from your age, height, weight and activity (Mifflin-St Jeor). The coach picks one of these — it never invents numbers.</p>
    </div>

    ${planHTML}
    ${mealHTML()}
    ${weeklyHTML()}
  `;
}

function coachPayload() {
  const st = S.getState();
  const p = st.profile, g = st.goals;
  const days = S.recentDays(14).filter((d) => d.any);
  const avg = (f) => (days.length ? Math.round(days.reduce((a, d) => a + f(d.totals), 0) / days.length) : 0);
  const fin = S.sessionHistory(90).filter((h) => h.finishedAt);
  const cutoff = S.dayKey(new Date(Date.now() - 28 * 864e5));
  const ws = S.weightSeries().filter((w) => w.key >= cutoff);
  const dW = ws.length > 1 ? Math.round((ws[ws.length - 1].kg - ws[0].kg) * 10) / 10 : null;
  const exAgg = {};
  for (const h of fin) for (const ex of h.ex || []) {
    const done = (ex.sets || []).filter((s2) => s2.done);
    if (!done.length) continue;
    const top = done.reduce((a, b) => ((b.w || 0) > (a.w || 0) ? b : a), done[0]);
    exAgg[ex.name] = exAgg[ex.name] || { name: ex.name, bestW: 0, sessions: 0 };
    exAgg[ex.name].bestW = Math.max(exAgg[ex.name].bestW, top.w || 0);
    exAgg[ex.name].sessions++;
  }
  return {
    profile: {
      sex: p.sex, age: p.age, height: p.height, weight: p.weight, activity: p.activity,
      aspiration: aspirOf(p), goalType: p.goalType, rate: p.rate,
      targetWeight: p.targetWeight || null, noteFromUser: (p.notes || '').slice(0, 400), caloriePreference: p.calPref || null,
    },
    currentTargets: { kcal: g.kcal, protein: g.protein, carbs: g.carbs, fat: g.fat },
    calorieCandidates: { lose: S.computeTargets({ ...p, goalType: 'lose' }).kcal, maintain: S.computeTargets({ ...p, goalType: 'maintain' }).kcal, gain: S.computeTargets({ ...p, goalType: 'gain' }).kcal },
    intake: { daysLogged: days.length, avgKcal: avg((t) => t.kcal), avgProtein: avg((t) => t.p), avgCarbs: avg((t) => t.c), avgFat: avg((t) => t.f) },
    weight: { latestKg: S.latestWeight()?.kg ?? null, change28dKg: dW },
    training: {
      programId: S.getSetting('programId') || null,
      sessionsTotal: fin.length,
      sessionsLast28d: fin.filter((h) => h.key >= cutoff).length,
      avgSessionFeel: (() => { const sf = fin.filter((h) => Number.isInteger(h.feel)); return sf.length ? Math.round((sf.reduce((a, h) => a + h.feel, 0) / sf.length) * 10) / 10 : null; })(),
      topExercises: Object.values(exAgg).sort((a, b) => b.sessions - a.sessions).slice(0, 10).map((e2) => ({ name: e2.name, bestKg: e2.bestW, sessions: e2.sessions })),
    },
    dailyFeel: (() => { const df = S.recentDailyFeel(14); return { today: S.dailyFeel(), daysRated: df.length, avg14d: df.length ? Math.round((df.reduce((a, x) => a + x.score, 0) / df.length) * 10) / 10 : null }; })(),
  };
}

async function askCoach() {
  coachBusy = true;
  renderGoals();
  const payload = coachPayload();
  try {
    const r = await fetch('/api/coach', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || 'The coach is unavailable right now. Try again in a minute.');
    S.setSetting('coachPlanError', null);
    S.setSetting('coachPlan', { ts: Date.now(), result: j.result, basisDays: payload.intake.daysLogged });
    fireEvent('coach_call');
    toast('Coach plan ready');
  } catch (e) {
    if (NET.isOffline()) { S.setSetting('coachPlanError', 'offline'); toast("You're offline — the coach needs a connection", 'i-x'); }
    else { S.setSetting('coachPlanError', String(e.message || e).slice(0, 200)); toast('Coach unavailable right now', 'i-x'); }
  }
  coachBusy = false;
  renderGoals();
}

function applyCoachPlan() {
  const plan = S.getSetting('coachPlan');
  if (!plan?.result) return;
  const r = plan.result;
  const p = S.getState().profile;
  const patch = { goalType: r.strategy || 'maintain', aspir: r.strategy === 'lose' ? 'lose' : r.strategy === 'maintain' ? 'maintain' : aspirOf(p) === 'strength' ? 'strength' : 'muscle' };
  if ((r.strategy === 'lose' || r.strategy === 'gain') && r.rateRecommend) patch.rate = r.rateRecommend;
  S.setProfile(patch);
  const t = S.computeTargets({ ...p, ...patch });
  S.setGoals({ kcal: t.kcal, protein: t.protein, carbs: t.carbs, fat: t.fat, kcalLock: false });
  renderToday();
  renderGoals();
  vib(12);
  toast(`Targets applied — ${fmt(t.kcal)} kcal`);
}

function applyCoachProgram() {
  const plan = S.getSetting('coachPlan');
  const pid = plan?.result?.program;
  if (!pid || pid === 'keep' || pid === S.getSetting('programId')) { toast('Program unchanged'); return; }
  S.setSetting('programId', pid);
  window.dispatchEvent(new Event('fuel:refresh-train'));
  toast(`Program switched — ${PROGRAM_NAMES[pid] || pid}`);
  renderGoals();
  vib(12);
}

/* ══════════ weekly check-in ══════════ */
const TW_LABEL = { kcal: 'Calories', protein: 'Protein', rate: 'Pace', program: 'Program', deload: 'Deload week' };

function weeklyHTML() {
  const w = S.getSetting('weeklyReview');
  const err = S.getSetting('weeklyError');
  if (weeklyBusy) return `<div class="panel"><div class="loading-row">Your coach is reviewing the week…</div></div>`;
  if (!w) {
    return `<div class="panel coach-cta">
      ${err ? `<p class="coach-err">${esc(err)}</p>` : ''}
      <h2 class="ph2">Weekly check-in ${isPro() ? '' : '<span class="pro-pill">FUEL Pro</span>'}</h2>
      <p class="hint muted">Runs by itself once a week — it reviews your weight trend, eating and training, then suggests small tweaks (nothing changes without your tap).</p>
      <button class="btn ghost" id="btn-run-weekly" type="button">Run this week's check-in</button>
    </div>`;
  }
  const r = w.result || {};
  const tweaks = (r.tweaks || [])
    .map((t, i) => `<div class="tw-row"><div><b>${TW_LABEL[t.kind] || t.kind}</b>${t.suggest !== '' && t.suggest != null ? ` → <span class="tw-val">${typeof t.suggest === 'number' ? fmt(t.suggest) : esc(String(t.suggest))}</span>` : ''}<div class="muted sm">${esc(t.why || '')}</div></div><button class="btn ghost sm-btn" data-wtweak="${i}" type="button">Apply</button></div>`)
    .join('');
  return `<div class="panel plan-panel">
    <div class="plan-head"><svg class="plan-spark"><use href="#i-spark"/></svg><h2 class="ph2">This week's check-in</h2></div>
    ${r.headline ? `<p class="plan-sum">${esc(r.headline)}</p>` : ''}
    ${r.summary ? `<p class="plan-why muted">${esc(r.summary)}</p>` : ''}
    ${(r.wins || []).length ? `<ul class="plan-tips wins">${r.wins.map((x) => `<li>✓ ${esc(x)}</li>`).join('')}</ul>` : ''}
    ${(r.watch || []).length ? `<ul class="plan-tips watch">${r.watch.map((x) => `<li>→ ${esc(x)}</li>`).join('')}</ul>` : ''}
    ${tweaks ? `<div class="tw-list">${tweaks}</div>` : ''}
    <div class="plan-foot"><span class="muted sm">Reviewed ${new Date(w.ts).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      <button class="link-btn" id="btn-ask-weekly" type="button">Run again</button></div>
  </div>`;
}

function weeklyPayload() {
  const base = coachPayload();
  const g = S.getState().goals;
  const d7 = S.recentDays(7).filter((d) => d.any);
  const prev7 = [];
  for (let i = 7; i < 14; i++) {
    const k = S.dayKey(new Date(Date.now() - i * 864e5));
    const logv = S.getState().logs[k];
    if (logv && S.MEALS.some((m) => (logv.meals?.[m] || []).length)) prev7.push(S.dayTotals(k));
  }
  const avgOf = (arr, f) => (arr.length ? Math.round(arr.reduce((a, t) => a + f(t), 0) / arr.length) : 0);
  const wk = {};
  for (const h of S.sessionHistory(98).filter((x) => x.finishedAt)) {
    const wcut = S.dayKey(new Date(Date.now() - 12 * 7 * 864e5));
    if (h.key < wcut) continue;
    const d = new Date(h.key);
    const mon = S.dayKey(new Date(d.getTime() - ((d.getDay() + 6) % 7) * 864e5));
    wk[mon] = (wk[mon] || 0) + 1;
  }
  const weeksActive = Object.values(wk).filter((n2) => n2 >= 2).length;
  const deloadAt = S.getSetting('deloadAt');
  return {
    ...base,
    training: { ...base.training, weeksActive, deloadRecent: !!(deloadAt && Date.now() - deloadAt < 8 * 7 * 864e5) },
    week: {
      logged: d7.length, avgKcal: avgOf(d7, (t) => t.kcal), avgProtein: avgOf(d7, (t) => t.p),
      prevLogged: prev7.length, prevAvgKcal: avgOf(prev7, (t) => t.kcal), prevAvgProtein: avgOf(prev7, (t) => t.p),
    },
    tweakOptions: { kcal: [g.kcal - 150, g.kcal, g.kcal + 150], protein: [Math.max(60, g.protein - 20), g.protein, g.protein + 20], rate: [0.25, 0.5, 0.75] },
  };
}

async function runWeekly(silent) {
  weeklyBusy = true;
  if (!silent) renderGoals();
  try {
    const r = await fetch('/api/weekly', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: weeklyPayload() }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || 'The check-in is unavailable right now — try again in a minute.');
    S.setSetting('weeklyError', null);
    S.setSetting('weeklyReview', { ts: Date.now(), result: j.result });
    fireEvent('weekly_checkin');
    maybeSendDigest(j.result);
    if (!silent) toast('Weekly check-in ready');
  } catch (e) {
    if (NET.isOffline()) { S.setSetting('weeklyError', 'offline'); if (!silent) toast("You're offline — the check-in needs a connection", 'i-x'); }
    else { S.setSetting('weeklyError', String(e.message || e).slice(0, 200)); if (!silent) toast('Check-in unavailable right now', 'i-x'); }
  }
  weeklyBusy = false;
  if (!silent) renderGoals();
}

function applyWeeklyTweak(i) {
  const w = S.getSetting('weeklyReview');
  const tw = w?.result?.tweaks?.[i];
  if (!tw) return;
  const g = S.getState().goals;
  if (tw.kind === 'kcal') {
    const kcal = +tw.suggest;
    const fat = Math.round((kcal * 0.25) / 9);
    const carbs = Math.max(0, Math.round((kcal - g.protein * 4 - fat * 9) / 4));
    S.setGoals({ kcal, fat, carbs });
    toast(`Calories → ${fmt(kcal)} kcal`);
  } else if (tw.kind === 'protein') {
    const protein = +tw.suggest;
    const carbs = Math.max(0, Math.round((g.kcal - protein * 4 - g.fat * 9) / 4));
    S.setGoals({ protein, carbs });
    toast(`Protein → ${protein} g`);
  } else if (tw.kind === 'rate') {
    S.setProfile({ rate: +tw.suggest });
    toast(`Pace → ${tw.suggest} kg/week`);
  } else if (tw.kind === 'program') {
    S.setSetting('programId', tw.suggest);
    window.dispatchEvent(new Event('fuel:refresh-train'));
    toast(`Program → ${PROGRAM_NAMES[tw.suggest] || tw.suggest}`);
  } else if (tw.kind === 'deload') {
    S.setSetting('deloadAt', Date.now());
    toast('Deload marked — go lighter for a week 🧘');
  }
  w.result.tweaks.splice(i, 1); // consume it — no double-applying
  S.setSetting('weeklyReview', w);
  renderToday();
  renderGoals();
  vib(12);
}

async function maybeWeeklyCheckin() {
  try {
    if (new URLSearchParams(location.search).get('demo') === '1') return; // QA runs it by hand
    if (!isPro()) return; // FUEL Pro — free plans keep the silent auto-run off (v67)
    const last = S.getSetting('weeklyReview');
    if (last && Date.now() - last.ts < 6 * 864e5) return;
    if (S.recentDays(7).filter((d) => d.any).length < 3) return;
    await runWeekly(true);
  } catch {}
}

/* ══════════ meal planner ══════════ */
function mealHTML() {
  const mp = S.getSetting('mealPlan');
  const g = S.getState().goals;
  const t = S.dayTotals();
  const left = g.kcal - t.kcal;
  if (mpBusy) return `<div class="panel"><div class="loading-row">Building your day…</div></div>`;
  if (!mp) {
    return `<div class="panel coach-cta">
      <h2 class="ph2">Build my day ${isPro() ? '' : '<span class="pro-pill">FUEL Pro</span>'}</h2>
      <p class="hint muted">The coach drafts breakfast, lunch, dinner and snacks hitting your targets — from foods you actually eat. Add any meal to today with one tap.</p>
      <button class="btn primary" id="btn-build-full" type="button">Build a full day (${fmt(g.kcal)} kcal)</button>
      ${left > 300 ? `<button class="btn ghost" id="btn-build-left" type="button">Just what's left today (${fmt(left)} kcal)</button>` : ''}
    </div>`;
  }
  const r = mp.result || {};
  const added = mp.added || [];
  const meals = (r.meals || []).map((m) => {
    const isAdded = added.includes(m.slot);
    return `<div class="mp-meal"><div class="mp-head"><b>${esc(m.label || m.slot)}</b><span class="muted sm">${fmt(m.totals?.kcal || 0)} kcal · ${Math.round(m.totals?.p || 0)}g P</span>
      <button class="btn ghost sm-btn" data-mp-add="${m.slot}" type="button" ${isAdded ? 'disabled' : ''}>${isAdded ? 'Added ✓' : 'Add'}</button></div>
      ${m.why ? `<div class="muted sm" style="margin:2px 0 6px">${esc(m.why)}</div>` : ''}
      <div class="mp-items">${(m.items || []).map((it) => `<div class="mp-item${isAdded ? ' done' : ''}"><span>${esc(it.name)}</span><i>${it.qty && it.qty !== 1 ? it.qty + '× ' : ''}${esc(it.serve || '')}</i><b>${fmt(it.kcal)}</b></div>`).join('')}</div></div>`;
  }).join('');
  const pending = (r.meals || []).some((m) => !added.includes(m.slot));
  return `<div class="panel plan-panel">
    <div class="plan-head"><svg class="plan-spark"><use href="#i-spark"/></svg><h2 class="ph2">${esc(r.title || 'Your day')}</h2></div>
    ${r.summary ? `<p class="plan-why muted">${esc(r.summary)}</p>` : ''}
    <div class="mp-totals muted sm">Plan total: ${fmt(r.totals?.kcal || 0)} kcal · ${Math.round(r.totals?.p || 0)}g P · ${Math.round(r.totals?.c || 0)}g C · ${Math.round(r.totals?.f || 0)}g F</div>
    ${meals}
    ${(r.tips || []).length ? `<ul class="plan-tips">${r.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${pending ? `<button class="btn primary" id="btn-mp-add-all" type="button">Add the whole day to today</button>` : ''}
    <div class="plan-foot"><span class="muted sm">Built ${new Date(mp.ts).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      <span><button class="link-btn" id="btn-build-full" type="button">Rebuild (${mp.mode === 'left' ? 'what\u2019s left' : 'full day'})</button></span></div>
  </div>`;
}

async function runMealPlan(mode) {
  mpBusy = true;
  renderGoals();
  const st = S.getState();
  const g = st.goals, p = st.profile;
  const t = S.dayTotals();
  const payload = {
    mode,
    targets: { kcal: g.kcal, protein: g.protein, carbs: g.carbs, fat: g.fat },
    remain: { kcal: Math.max(0, g.kcal - t.kcal), p: Math.max(0, g.protein - t.p) },
    aspiration: aspirOf(p),
    notes: (p.notes || '').slice(0, 400),
    frequent: S.frequentFoods(12).map((f, i) => ({ id: 'my' + i, name: f.name, serve: f.qtyLabel || 'serve', kcal: Math.round(f.kcal), p: Math.round(f.p), c: Math.round(f.c), f: Math.round(f.f) })),
  };
  try {
    const r = await fetch('/api/mealplan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || 'The meal planner is unavailable right now — try again in a minute.');
    S.setSetting('mealPlan', { ts: Date.now(), mode, result: j.result, added: [] });
    fireEvent('mealplan');
    toast('Meal plan ready');
  } catch (e) {
    aiFail(e, 'the meal planner');
  }
  mpBusy = false;
  renderGoals();
}

function addMealPlan(which) {
  const mp = S.getSetting('mealPlan');
  if (!mp?.result?.meals) return;
  const added = mp.added || [];
  let n = 0;
  let kcal = 0;
  for (const m of mp.result.meals) {
    if (which !== 'all' && m.slot !== which) continue;
    if (added.includes(m.slot)) continue;
    for (const it of m.items || []) {
      S.addEntry(m.slot, {
        name: `${it.name}${it.qty && it.qty !== 1 ? ` ×${it.qty}` : ''}`,
        kcal: it.kcal, p: it.p, c: it.c, f: it.f, qtyLabel: it.serve || '',
        basis: 'serve', qty: 1, per: { kcal: it.kcal || 0, p: it.p || 0, c: it.c || 0, f: it.f || 0 },
      }, S.dayKey());
      n++;
      kcal += it.kcal || 0;
    }
    if (!added.includes(m.slot)) added.push(m.slot);
  }
  mp.added = added;
  S.setSetting('mealPlan', mp);
  renderToday();
  renderGoals();
  vib(12);
  if (n) toast(`${which === 'all' ? 'Whole day' : (mp.result.meals.find((x) => x.slot === which)?.label || 'Meal')} added to today — ${fmt(kcal)} kcal`);
}

/* ══════════ gentle nudges ══════════ */
function buildNudge(now = new Date()) {
  const h = now.getHours();
  const key = S.dayKey(now);
  const st = S.getState();
  const t = S.dayTotals(key);
  const g = st.goals;
  const sess = st.workouts[key];
  const dayId = dayIdFor(now);
  if (dayId && h >= 16 && (!sess || sess.finishedAt)) {
    const pid = S.getSetting('programId') || 'muscle';
    // custom programs live in settings.customPrograms — PROGRAMS[pid] alone
    // missed them, so the nudge fell back to the wrong day label
    const custom = S.getSetting('customPrograms') || {};
    const day = (({ ...PROGRAMS, ...custom })[pid] || PROGRAMS.muscle)?.days?.[dayId];
    return { ico: '💪', txt: `${day ? day.label : 'Training'} day — your session is waiting`, act: 'train' };
  }
  if (h >= 14 && t.kcal < 400) return { ico: '🍽️', txt: t.kcal > 0 ? `Only ${fmt(t.kcal)} kcal logged today — keep it rolling` : 'Nothing logged yet today — quick add a meal', act: 'add' };
  if (h >= 19 && t.kcal > 0 && t.p < g.protein * 0.6) return { ico: '🥛', txt: `Protein at ${Math.round(t.p)}g of ${g.protein}g — a shake or yoghurt closes the gap`, act: 'quick' };
  return null;
}
window.__fuelNudge = (iso) => { try { const n = buildNudge(new Date(iso)); return n ? n.txt : null; } catch { return null; } };

/* ══════════ cloud backup (Settings) ══════════ */
fetch('/api/health').then((r) => r.json()).then((h) => { health = h || health; paintAppFoot(); }).catch(() => {});

function renderSyncPanel() {
  const el = $('#sync-body');
  if (!el) return;
  const key = S.getSetting('syncKey');
  const meta = SY.syncMeta();
  if (!key) {
    el.innerHTML = `<p class="hint muted" style="margin-top:0">Your logs live only on this phone. Turn on backup and an encrypted copy is kept in your private cloud slot — a new phone can restore everything in seconds. Only a phone holding your key can read it.</p>
      <button class="btn primary" id="btn-sync-on" type="button">Turn on cloud backup</button>
      <button class="btn ghost" id="btn-sync-restore" type="button">Restore from a backup instead…</button>`;
    return;
  }
  const last = meta.last
    ? `Last backup: ${new Date(meta.last).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${meta.err ? ` · last error: ${esc(meta.err)}` : ''}`
    : 'Not backed up yet — tap “Back up now”.';
  el.innerHTML = `<p class="hint muted" style="margin-top:0">${last}</p>
    <button class="btn primary" id="btn-sync-now" type="button">Back up now</button>
    <button class="btn ghost" id="btn-sync-key" type="button">Show my sync key</button>
    <button class="btn ghost" id="btn-sync-restore" type="button">Restore from backup…</button>
    <button class="btn ghost" id="btn-sync-off" type="button">Turn off backup</button>`;
}

function renderTgPanel() {
  const panel = $('#tg-panel');
  if (!panel) return;
  panel.hidden = !health.tg;
  if (panel.hidden) return;
  $('#tg-body').innerHTML = `<label class="switch-row"><span>Send each weekly check-in to my Telegram</span>
      <input type="checkbox" id="tg-toggle" ${S.getSetting('telegramDigest') !== false ? 'checked' : ''}></label>
    <button class="btn ghost" id="btn-tg-test" type="button">Send a test message</button>`;
}

async function syncNow(manual) {
  const key = S.getSetting('syncKey');
  if (!key) return false;
  try {
    await SY.pushBackup(S.getState(), key);
    if (manual) { toast('Backed up ✓'); renderSettings(); }
    return true;
  } catch (err) {
    SY.setMeta({ err: String(err.message || err).slice(0, 120) });
    if (manual) { toast(String(err.message || err).slice(0, 80), 'i-x'); renderSettings(); }
    return false;
  }
}

function syncEnable() {
  const parked = SY.syncMeta().parkedKey;
  if (parked) {
    S.setSetting('syncKey', parked);
    SY.setMeta({ parkedKey: null });
    toast('Backup resumed with your existing key');
    syncNow(true);
    renderSettings();
    return;
  }
  const key = SY.genSyncKey();
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Your sync key</div>
    </div>
    <p class="nutri-note">This key unlocks your backup. Keep it somewhere safe — a password manager, or a note you'd still have if this phone died. Anyone with the key can read the backup, so don't post it.</p>
    <div class="sync-key-box" id="sync-key-show">${esc(key)}</div>
    <button class="btn ghost" data-copy type="button">Copy key</button>
    <button class="btn primary" data-arm type="button">I've saved it — turn on backup</button>
  `);
  wrap.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(key); toast('Key copied'); } catch { toast('Copy failed — screenshot it instead', 'i-x'); }
      return;
    }
    if (e.target.closest('[data-arm]')) {
      S.setSetting('syncKey', key);
      close();
      renderSettings();
      const okp = await syncNow(false);
      toast(okp ? 'Cloud backup on — first backup saved' : 'Cloud backup on — first backup failed, check Settings', okp ? 'i-check' : 'i-x');
      renderSettings();
    }
  });
}

function syncShowKey() {
  const key = S.getSetting('syncKey');
  if (!key) return;
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">My sync key</div>
    </div>
    <p class="nutri-note">The key that unlocks your backup. Keep it somewhere safe.</p>
    <div class="sync-key-box">${esc(key)}</div>
    <button class="btn ghost" data-copy type="button">Copy key</button>
  `);
  wrap.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(key); toast('Key copied'); } catch { toast('Copy failed — screenshot it instead', 'i-x'); }
    }
  });
}

function syncRestore() {
  let pulled = null;
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Restore from backup</div>
    </div>
    <label class="field"><span>Your sync key</span>
      <input id="sync-key-in" type="text" placeholder="FUEL-XXXXXX-…" autocapitalize="characters" autocomplete="off"></label>
    <button class="btn primary" data-sync-pull type="button">Find my backup</button>
    <div id="sync-pull-msg" class="muted sm" style="margin-top:8px"></div>
  `);
  wrap.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-sync-pull]')) {
      const key = ($('#sync-key-in', wrap).value || '').trim().toUpperCase();
      const msg = $('#sync-pull-msg', wrap);
      if (!key) { msg.textContent = 'Type your sync key first.'; return; }
      msg.textContent = 'Looking for your backup…';
      try {
        const out = await SY.pullBackup(key);
        pulled = { ...out, key }; // remember the key that actually fetched it
        const st = out.state || {};
        const days = Object.keys(st.logs || {}).length;
        const wkt = Object.keys(st.workouts || {}).length;
        msg.innerHTML = `Found a backup from ${new Date(out.updatedAt).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} — ${days} logged day${days === 1 ? '' : 's'}, ${wkt} workout${wkt === 1 ? '' : 's'}, goal ${fmt(st.goals?.kcal || 0)} kcal.<br>
          <button class="btn danger sm-btn" data-sync-replace type="button" style="margin-top:8px">Replace everything on this phone with it</button>`;
      } catch (err) {
        msg.textContent = String(err.message || err);
      }
      return;
    }
    if (e.target.closest('[data-sync-replace]')) {
      if (!pulled) return;
      S.importJSON(JSON.stringify(pulled.state));
      // store the key the backup was PULLED with — re-reading the input here
      // let a post-pull edit point future pushes at the wrong slot
      S.setSetting('syncKey', pulled.key);
      selDate = S.dayKey();
      renderAll();
      renderToday();
      close();
      toast('Backup restored');
    }
  });
}

function syncOff() {
  const key = S.getSetting('syncKey');
  if (!key) return;
  const { wrap, close } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Turn off backup?</div>
    </div>
    <p class="nutri-note">Your cloud copy stays put — the sync key still restores it later. Keep the key safe before turning off.</p>
    <button class="btn danger" data-sync-off-arm type="button">Turn off backup</button>
  `);
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    if (e.target.closest('[data-sync-off-arm]')) {
      SY.setMeta({ parkedKey: key });
      S.setSetting('syncKey', null);
      close();
      renderSettings();
      toast('Backup off — your key was kept for easy re-enable');
    }
  });
}

async function tgTest() {
  try {
    const r = await fetch('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '🏋️ FUEL test — your weekly check-in will arrive here. ✅' }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || 'Could not send');
    toast('Test message sent to your Telegram');
  } catch (e) { toast(String(e.message || e).slice(0, 80), 'i-x'); }
}

async function maybeSendDigest(result) {
  try {
    if (new URLSearchParams(location.search).get('demo') === '1') return;
    if (!health.tg) return;
    if (S.getSetting('telegramDigest') === false) return;
    const lines = ['🏋️ FUEL — weekly check-in', ''];
    if (result.headline) lines.push(`*${result.headline}*`);
    if (result.summary) lines.push(result.summary);
    if ((result.wins || []).length) lines.push('', ...result.wins.map((w) => `✓ ${w}`));
    if ((result.watch || []).length) lines.push('', ...result.watch.map((w) => `→ ${w}`));
    if ((result.tweaks || []).length) lines.push('', `Suggested: ${result.tweaks.map((t) => `${TW_LABEL[t.kind] || t.kind}${t.suggest ? ' → ' + t.suggest : ''}`).join(' · ')} — open FUEL to apply.`);
    await fetch('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: lines.join('\n') }) });
  } catch { /* digest is best-effort */ }
}

/* ══════════ settings ══════════ */
function renderAccountPanel() {
  const el = $('#slot-body');
  if (!el) return;
  const u = window.__fuelUser || null;
  if (!u) { el.innerHTML = '<p class="hint muted">Not signed in.</p>'; return; }
  const pro = u.plan === 'pro';
  el.innerHTML = `
    <p class="sm" style="margin-bottom:4px"><b>${esc(u.name)}</b></p>
    <p class="muted sm" style="margin-bottom:12px">${esc(u.email)} · ${u.emailVerified ? '<span class="cb-good">email verified ✓</span>' : '<span class="cb-bad">email not verified</span>'}</p>
    <div class="plan-row">
      <span class="plan-badge${pro ? ' pro' : ''}">${pro ? 'FUEL Pro' : 'Free'}</span>
      ${pro ? '<span class="muted sm">All AI features unlocked</span>' : '<button class="link-btn" id="btn-pro-info" type="button">AI features need FUEL Pro</button>'}
    </div>
    <div id="acc-verify">${u.emailVerified ? '' : `
      <label class="field"><span>Verification code</span><input id="acc-vcode" type="text" inputmode="numeric" maxlength="6" placeholder="123456" autocomplete="one-time-code"></label>
      <button class="btn ghost" id="btn-verify-mail" type="button">Verify email</button>
      <button class="link-btn" id="btn-resend-verify" type="button" style="display:block;margin-top:8px">Send a new code</button>`}</div>
    <label class="field"><span>${u.hasPin ? 'Change PIN' : 'Set a 4–6 digit PIN'}</span>
      <input id="acc-pin" type="tel" inputmode="numeric" maxlength="6" placeholder="••••" autocomplete="off"></label>
    <button class="btn ghost" id="btn-save-pin" type="button">Save PIN</button>
    <p class="hint muted">The PIN unlocks this device. Your password protects the account everywhere else.</p>
    <details class="acc-more">
      <summary>Change password</summary>
      <label class="field"><span>Current password</span><input id="acc-cur" type="password" autocomplete="current-password"></label>
      <label class="field"><span>New password</span><input id="acc-new" type="password" minlength="8" autocomplete="new-password"></label>
      <button class="btn ghost" id="btn-change-pw" type="button">Update password</button>
      <p class="hint muted">Changing it signs out every other device.</p>
    </details>
    <button class="link-btn" id="btn-new-recovery" type="button" style="display:block;margin-top:12px">Get a new recovery code</button>
    <div id="acc-newrec" class="sm" style="margin-top:8px"></div>
    <button class="link-btn danger-text" id="btn-delete-account" type="button" style="display:block;margin-top:14px">Delete my account</button>
    <div class="acc-legal" style="margin-top:18px;padding-top:12px;border-top:1px solid var(--line)">
      <a href="/privacy" target="_blank" rel="noopener">Privacy policy</a>
      <span class="muted" style="margin:0 6px">·</span>
      <a href="/terms" target="_blank" rel="noopener">Terms of service</a>
    </div>
    <button class="btn danger" id="btn-signout" type="button" style="margin-top:14px">Sign out</button>`;
}
document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.closest('#btn-save-pin')) {
    const pin = ($('#acc-pin')?.value || '').trim();
    if (!/^[0-9]{4,6}$/.test(pin)) { toast('PIN must be 4 to 6 digits', 'i-x'); return; }
    try {
      const r = await fetch('/api/auth/pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ pin }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || 'Could not save the PIN');
      if (window.__fuelUser) window.__fuelUser.hasPin = true;
      if (window.__fuelUser?.id) savePinCache(window.__fuelUser.id, await pinRecord(pin)); // offline unlock verifier (salted hash, never the PIN itself)
      renderSettings(); vib(10); toast('PIN saved — it will be asked for next time');
    } catch (ex) { toast(String(ex.message || ex).slice(0, 60), 'i-x'); }
    return;
  }
  if (t.closest('#btn-change-pw')) {
    const current = ($('#acc-cur')?.value || '');
    const next = ($('#acc-new')?.value || '');
    if (next.length < 8) { toast('New password needs 8+ characters', 'i-x'); return; }
    try {
      const r = await fetch('/api/auth/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ current, next }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || 'Could not change it');
      $('#acc-cur').value = ''; $('#acc-new').value = '';
      toast('Password updated — other devices signed out');
    } catch (ex) { toast(String(ex.message || ex).slice(0, 60), 'i-x'); }
    return;
  }
  if (t.closest('#btn-new-recovery')) {
    try {
      const r = await fetch('/api/auth/recovery', { method: 'POST', credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.recoveryCode) throw new Error(j.message || 'Could not make one');
      const box = $('#acc-newrec');
      if (box) box.innerHTML = `<div class="recovery-code">${esc(j.recoveryCode)}</div><p class="hint muted">Save it now — it replaces the old code and is only shown once.</p>`;
    } catch (ex) { toast(String(ex.message || ex).slice(0, 60), 'i-x'); }
    return;
  }
  if (t.closest('#btn-resend-verify')) {
    try {
      const r = await fetch('/api/auth/verify/send', { method: 'POST', credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      toast(j.mailed ? 'Code sent — check your inbox' : 'Could not send it right now', j.mailed ? undefined : 'i-x');
    } catch { toast('Could not send it right now', 'i-x'); }
    return;
  }
  if (t.closest('#btn-verify-mail')) {
    const code = ($('#acc-vcode')?.value || '').trim();
    if (!/^[0-9]{6}$/.test(code)) { toast('Enter the 6-digit code', 'i-x'); return; }
    try {
      const r = await fetch('/api/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ code }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || 'Could not verify');
      if (window.__fuelUser) window.__fuelUser.emailVerified = true;
      renderSettings();
      toast('Email verified ✓');
    } catch (ex) { toast(String(ex.message || ex).slice(0, 60), 'i-x'); }
    return;
  }
  if (t.closest('#btn-delete-account')) {
    const sure = confirm('Delete your FUEL account? Your data and encrypted backups will be permanently destroyed — this cannot be undone. We will email you a confirmation link.');
    if (!sure) return;
    try {
      const r = await fetch('/api/auth/delete-account/request', { method: 'POST', credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.mailed) toast('Check your email — we sent you a deletion link (valid for 60 minutes)');
      else if (r.ok) toast('Could not email the link right now — try again in a minute', 'i-x');
      else toast(j.message || 'Could not send the link right now', 'i-x');
    } catch { toast('Could not send the link right now', 'i-x'); }
    return;
  }
  if (t.closest('#btn-pro-info')) { showProUpsell(); return; }
  if (t.closest('#btn-signout')) {
    try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
    location.reload();
    return;
  }
});

const THEMES = [
  { id: 'classic',   name: 'FUEL Classic',   tag: 'Default',  bg: '#07090F', panel: '#10151F', a1: '#FFA117', a2: '#FF7A00' },
  { id: 'tron',      name: 'Tron Grid',      tag: 'Cyber',    bg: '#02060D', panel: '#071324', a1: '#00F0FF', a2: '#0088FF' },
  { id: 'matrix',    name: 'Matrix',         tag: 'Terminal', bg: '#020804', panel: '#07160C', a1: '#00FF66', a2: '#00B84D' },
  { id: 'light',     name: 'Daylight',       tag: 'Light',    bg: '#F4F6FA', panel: '#FFFFFF', a1: '#EA580C', a2: '#F97316' },
  { id: 'crimson',   name: 'Crimson Iron',   tag: 'Gym',      bg: '#0B0708', panel: '#170E10', a1: '#FF3B4E', a2: '#C81D32' },
  { id: 'synthwave', name: 'Synthwave',      tag: 'Retro',    bg: '#0D061A', panel: '#180D2E', a1: '#FF2E93', a2: '#9D4EDD' },
  { id: 'emerald',   name: 'Emerald Forest', tag: 'Calm',     bg: '#050E0B', panel: '#0C1C16', a1: '#10B981', a2: '#059669' },
  { id: 'gold',      name: 'Gold Luxe',      tag: 'Clean',    bg: '#08080A', panel: '#141418', a1: '#E5B84B', a2: '#B8860B' },
  { id: 'arctic',    name: 'Arctic Ice',     tag: 'Cool',     bg: '#071018', panel: '#0E1D2B', a1: '#38BDF8', a2: '#0284C7' },
  { id: 'olive',     name: 'Tactical Olive', tag: 'Stealth',  bg: '#0B0D0A', panel: '#151913', a1: '#C9A86A', a2: '#8F7542' },
];

function applyTheme(id) {
  const th = THEMES.find((x) => x.id === id) || THEMES[0];
  if (th.id === 'classic') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = th.id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', th.bg);
  try { localStorage.setItem('fuel-theme', th.id); } catch {}
}

function renderThemePanel() {
  const b = $('#theme-body');
  if (!b) return;
  const cur = S.getSetting('theme') || 'classic';
  b.innerHTML = `<div class="theme-grid">${THEMES.map((t) => `
    <button class="theme-card${cur === t.id ? ' on' : ''}" data-theme-pick="${t.id}" type="button">
      <div class="theme-top">
        <span class="theme-name">${esc(t.name)}</span>
        ${cur === t.id ? '<span class="theme-chk">✓</span>' : ''}
      </div>
      <div class="theme-dots">
        <i style="background:${t.bg}"></i>
        <i style="background:${t.panel}"></i>
        <i style="background:${t.a1}"></i>
        <i style="background:${t.a2}"></i>
        <span class="theme-tag">${esc(t.tag)}</span>
      </div>
    </button>`).join('')}</div>`;
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-theme-pick]');
  if (!btn) return;
  const id = btn.dataset.themePick;
  const th = THEMES.find((x) => x.id === id);
  if (!th) return;
  S.setSetting('theme', th.id);
  applyTheme(th.id);
  renderThemePanel();
  vib(8);
  toast(`Theme: ${th.name}`);
});

function renderSettings() {
  const st = S.getState();
  renderAccountPanel();
  renderThemePanel();
  const p = st.profile, g = st.goals;
  $('#set-sex').value = p.sex;
  $('#set-age').value = p.age;
  $('#set-height').value = p.height;
  $('#set-weight').value = p.weight;
  $('#set-activity').value = String(p.activity);
  $('#set-goal-type').value = p.goalType;
  $('#set-rate').value = String(p.rate);
  $('#set-target-display').textContent = fmt(g.kcal);
  $('#set-prot').value = g.protein;
  $('#set-carbs').value = g.carbs;
  $('#set-fat').value = g.fat;
  const t = S.computeTargets(p);
  $('#tdee-hint').textContent = `Estimated burn (TDEE): ${fmt(t.bdee)} kcal/day — targets recalculated from this.`;
  renderSyncPanel();
  renderTgPanel();
  renderSafety();
}

/* ── data safety panel (storage health + automatic backup) ── */
function ago(ts) {
  const sec = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return min + ' min ago';
  const hr = Math.round(min / 60);
  if (hr < 24) return hr + ' h ago';
  return Math.round(hr / 24) + ' d ago';
}

function renderSafety() {
  const b = $('#safety-body');
  if (!b) return;
  const ok = ABK.storageOk();
  const m = ABK.meta();
  b.innerHTML = `
    <div class="wt-row"><span>On-device storage</span><b class="${ok ? 'ok-txt' : 'bad-txt'}">${ok ? 'Working' : 'Blocked'}</b></div>
    <div class="wt-row"><span>Automatic backup</span><b class="${m.err ? 'bad-txt' : 'ok-txt'}">${m.err ? 'Retrying — ' + esc(String(m.err).slice(0, 40)) : m.last ? 'On · ' + ago(m.last) : 'On — first save pending'}</b></div>
    ${ok ? '' : `<p class="hint muted">This device is blocking app storage (often an iPhone/Safari privacy setting like “Block All Cookies”). FUEL keeps working and everything still goes to your automatic backup — but switching that setting off keeps a copy on the phone too.</p>`}
    <p class="hint muted">Every change is backed up automatically to your server, and comes back on its own if a phone ever loses its data.</p>
    <button class="btn ghost" data-abk-now type="button">Back up now</button>
    <button class="btn ghost" data-abk-restore type="button">Restore from automatic backup</button>`;
}

async function abkRestore() {
  const r = await ABK.autoPull();
  if (!r || !r.state || !S.hasAnyData(r.state)) { toast('No automatic backup found yet', 'i-x'); return; }
  const when = r.updatedAt ? ago(r.updatedAt) : 'recently';
  if (!confirm(`Replace this device's data with the automatic backup from ${when}?`)) return;
  if (!S.adoptState(r.state)) { toast('That backup looked damaged', 'i-x'); return; }
  selDate = S.dayKey();
  renderAll();
  renderToday();
  vib(12);
  toast('Restored from your automatic backup');
}

$('#btn-save-profile').addEventListener('click', () => {
  const p = {
    sex: $('#set-sex').value,
    age: +$('#set-age').value || 38,
    height: +$('#set-height').value || 180,
    weight: +$('#set-weight').value || 85,
    activity: +$('#set-activity').value || 1.55,
    goalType: $('#set-goal-type').value,
    rate: +$('#set-rate').value || 0.5,
  };
  S.setProfile(p);
  const t = S.computeTargets(p);
  // A manual calorie target survives profile/weight edits until it is cleared.
  if (!S.getState().goals.kcalLock) S.setGoals({ kcal: t.kcal, protein: t.protein, carbs: t.carbs, fat: t.fat });
  renderSettings();
  renderToday();
  vib(12);
  toast(S.getState().goals.kcalLock ? `Profile saved — calorie target stays locked at ${fmt(S.getState().goals.kcal)} kcal` : `Targets updated — ${fmt(t.kcal)} kcal`);
});

$('#btn-save-macros').addEventListener('click', () => {
  S.setGoals({
    protein: +$('#set-prot').value || 0,
    carbs: +$('#set-carbs').value || 0,
    fat: +$('#set-fat').value || 0,
  });
  renderToday();
  vib(10);
  toast('Macros saved');
});

$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([S.exportJSON()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `fuel-backup-${S.dayKey()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Backup downloaded');
});

$('#btn-import').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  e.target.value = ''; // reset so selecting the SAME file again fires change
  try {
    S.importJSON(await f.text());
    selDate = S.dayKey();
    renderAll();
    renderToday();
    toast('Backup restored');
  } catch {
    toast('That file didn\'t look right', 'i-x');
  }
});

$('#btn-reset').addEventListener('click', () => {
  if (confirm('Erase ALL logged data, foods and settings?')) {
    S.resetAll();
    ABK.onReset(); // clear the on-device mirror too, so a deliberate reset actually sticks
    selDate = S.dayKey();
    renderAll();
    renderToday();
    toast('Fresh start');
  }
});

/* ── cloud backup + telegram wiring ── */
$('#view-settings').addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('#btn-sync-on')) { syncEnable(); return; }
  if (t.closest('#btn-sync-now')) { syncNow(true); return; }
  if (t.closest('#btn-sync-key')) { syncShowKey(); return; }
  if (t.closest('#btn-sync-restore')) { syncRestore(); return; }
  if (t.closest('#btn-sync-off')) { syncOff(); return; }
  if (t.closest('[data-abk-now]')) {
    ABK.pushNow(S.getState()).then((r) => toast(r.ok ? 'Backed up just now' : r.skipped === 'empty' ? 'Nothing logged yet to back up' : 'Backup failed — it will retry automatically', r.ok || r.skipped === 'empty' ? undefined : 'i-x'));
    return;
  }
  if (t.closest('[data-abk-restore]')) { abkRestore(); return; }
  if (t.closest('#btn-tg-test')) { tgTest(); return; }
});
$('#view-settings').addEventListener('change', (e) => {
  if (e.target.id === 'tg-toggle') {
    S.setSetting('telegramDigest', e.target.checked);
    toast(e.target.checked ? 'Weekly digest on' : 'Weekly digest off');
  }
});

/* ── data-safety wiring ── */
let storageWarned = false;
window.addEventListener('fuel:storage-error', () => {
  if (storageWarned) return;
  storageWarned = true;
  toast('This device is blocking app storage — your data is going to the server backup instead', 'i-x');
});
window.addEventListener('fuel:autobak', () => { renderSafety(); });

/* ── auto cloud backup (debounced) + toast bridge ── */
let syncTimer = null, syncInFlight = false, syncPending = false;
window.addEventListener('fuel:state-saved', () => {
  ABK.onSave(); // automatic safety backup (self-guarded for demo)
  if (new URLSearchParams(location.search).get('demo') === '1' && !window.__syncAllowDemo) return;
  if (!S.getSetting('syncKey')) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    if (syncInFlight) { syncPending = true; return; } // a push is running — the latest state goes after it
    syncInFlight = true;
    syncPending = false;
    try { await SY.pushBackup(S.getState(), S.getSetting('syncKey')); } catch (e2) { SY.setMeta({ err: String(e2.message || e2).slice(0, 120) }); }
    syncInFlight = false;
    if (syncPending) { syncPending = false; syncTimer = setTimeout(async () => {
      if (syncInFlight) return;
      syncInFlight = true;
      try { await SY.pushBackup(S.getState(), S.getSetting('syncKey')); } catch (e2) { SY.setMeta({ err: String(e2.message || e2).slice(0, 120) }); }
      syncInFlight = false;
    }, 2000); }
  }, 12000);
});
window.addEventListener('fuel:toast', (e) => toast(e.detail));

/* ══════════ demo seed (only with ?demo=1) ══════════ */
function seedDemo() {
  const st = S.getState();
  if (Object.keys(st.logs).length) return;
  const demo = [
    ['breakfast', { name: 'Uncle Tobys Oats', brand: 'Uncle Tobys', kcal: 302, p: 11, c: 50, f: 6, qtyLabel: '75 g' }],
    ['breakfast', { name: 'Greek Yoghurt', brand: 'Chobani', kcal: 129, p: 17, c: 8, f: 4, qtyLabel: '170 g' }],
    ['lunch', { name: 'Chicken Breast (grilled)', kcal: 396, p: 66, c: 0, f: 14, qtyLabel: '210 g' }],
    ['lunch', { name: 'White Rice (cooked)', kcal: 232, p: 5, c: 50, f: 0.6, qtyLabel: '180 g' }],
    ['snacks', { name: 'Protein Shake', brand: 'Optimum Nutrition', kcal: 120, p: 24, c: 3, f: 1.5, qtyLabel: '30 g + water' }],
  ];
  for (const [meal, e] of demo) S.addEntry(meal, e);

  // two weeks of believable history — drives the History chart, This-week strip and day dots
  const hist = [
    [13, 2240, 172, 214, 76], [12, 2610, 188, 268, 88], [11, 2380, 181, 232, 80],
    [10, 2120, 163, 205, 71], [8, 2520, 196, 246, 82], [7, 2780, 175, 295, 92],
    [6, 2310, 188, 218, 74], [4, 2460, 190, 240, 79], [3, 2190, 171, 208, 72],
    [1, 2350, 182, 226, 77],
  ];
  const split = [
    ['breakfast', 'Oats & berries', 0.25],
    ['lunch', 'Chicken rice bowl', 0.4],
    ['dinner', 'Salmon & greens', 0.35],
  ];
  for (const [ago, kcal, p, c, f] of hist) {
    const key = S.dayKey(new Date(Date.now() - ago * 864e5));
    for (const [meal, name, part] of split) {
      S.addEntry(meal, {
        name, kcal: Math.round(kcal * part), p: Math.round(p * part), c: Math.round(c * part), f: Math.round(f * part),
        qtyLabel: '1 serve',
      }, key);
    }
  }

  // weight check-ins trending gently down (drives Progress → Weight)
  const ws = [[45, 87.2], [42, 87.0], [38, 86.7], [34, 86.9], [31, 86.3], [27, 86.0], [24, 85.8], [20, 85.9], [17, 85.3], [13, 85.1], [10, 84.9], [7, 84.8], [4, 84.7], [2, 84.6]];
  for (const [ago, kg] of ws) S.logWeight(S.dayKey(new Date(Date.now() - ago * 864e5)), kg);

  // water + daily check-ins across the last week
  const waterMl = [2400, 1800, 2600, 2100, 2900, 1500, 900];
  const feels = [
    { energy: 4, mood: 4, soreness: 2, hunger: 3 },
    { energy: 3, mood: 3, soreness: 4, hunger: 4 },
    { energy: 5, mood: 4, soreness: 1, hunger: 2 },
    { energy: 2, mood: 3, soreness: 4, hunger: 5 },
    { energy: 4, mood: 5, soreness: 2, hunger: 2 },
    { energy: 3, mood: 4, soreness: 3, hunger: 3 },
  ];
  for (let i = 6; i >= 1; i--) {
    const k = S.dayKey(new Date(Date.now() - i * 864e5));
    S.logWater(k, waterMl[6 - i]);
    if (i <= 6) S.logCheckin(k, feels[6 - i]);
  }
  S.logWater(S.dayKey(), 900);

  // one recipe so the builder has something to show in a demo
  S.saveRecipe({
    name: 'Spag bol',
    serves: 4,
    ing: [
      { name: 'Beef mince, cooked', basis: '100g', qty: 500, unit: { kcal: 250, p: 25, c: 0, f: 16 } },
      { name: 'Pasta, cooked', basis: '100g', qty: 400, unit: { kcal: 158, p: 5.8, c: 30.9, f: 0.9 } },
      { name: 'Tomato passata', basis: '100g', qty: 500, unit: { kcal: 35, p: 1.5, c: 6, f: 0.2 } },
      { name: 'Onion', basis: '100g', qty: 150, unit: { kcal: 40, p: 1.1, c: 9, f: 0.1 } },
      { name: 'Olive oil', basis: '100g', qty: 20, unit: { kcal: 884, p: 0, c: 0, f: 100 } },
    ],
  });

  renderToday();
}

/* ══════════ recipes: list + builder ══════════
   A recipe is a named list of foods with quantities and a serve count.
   Logging one is the same portion sheet as any food — the macros are per serve,
   derived from the ingredients, never typed in by hand. */
function recipeListModal() {
  const list = S.recipes();
  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">My recipes</div>
    </div>
    ${list.length ? `<div class="rc-list">${list.map((r) => {
      const t = S.recipeTotals(r);
      return `<div class="rc-row">
        <button class="rc-main" data-rcedit="${r.id}" type="button">
          <div class="rc-name">${esc(r.name)}</div>
          <div class="rc-sub">${r.serves} serve${r.serves > 1 ? 's' : ''} · ${fmt(t.per.kcal)} kcal a serve · ${fmt(t.total.kcal)} kcal total</div>
        </button>
        <button class="icon-btn rc-del" data-rcdel="${r.id}" type="button" aria-label="Delete recipe"><svg><use href="#i-x"/></svg></button>
      </div>`;
    }).join('')}</div>` : `<div class="empty-state">No recipes yet.<br>Build one from the foods you cook with — then it logs in a single tap.</div>`}
    <button class="btn primary" data-rcnew type="button">＋ New recipe</button>
  `);
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { wrap.remove(); return; }
    if (e.target.closest('[data-rcnew]')) { wrap.remove(); recipeEditor(null); return; }
    const edit = e.target.closest('[data-rcedit]');
    if (edit) { wrap.remove(); recipeEditor(edit.dataset.rcedit); return; }
    const del = e.target.closest('[data-rcdel]');
    if (del) {
      if (!del.dataset.armed) {
        del.dataset.armed = '1';
        del.classList.add('armed');
        toast('Tap the × again to delete it');
        return;
      }
      const r = S.getRecipe(del.dataset.rcdel);
      S.removeRecipe(del.dataset.rcdel);
      wrap.remove();
      recipeListModal();
      if (r) toast(`${r.name} deleted — days you already logged keep their numbers`);
    }
  });
}

function recipeEditor(id = null) {
  const r = id ? S.getRecipe(id) : null;
  const ing = r ? r.ing.map((x) => ({ ...x, unit: { ...x.unit } })) : [];
  const unitLabel = (x) => (x.basis === '100g' ? 'g' : '× serve');
  const factorOf = (x) => (x.basis === '100g' ? (Number(x.qty) || 0) / 100 : (Number(x.qty) || 0));

  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">${r ? 'Edit recipe' : 'New recipe'}</div>
    </div>
    <div class="field"><span>Name</span><input id="rc-name" placeholder="e.g. Spag bol" autocomplete="off" value="${esc(r ? r.name : '')}"></div>
    <div class="field"><span>Makes how many serves?</span><input id="rc-serves" type="number" inputmode="numeric" min="1" max="24" step="1" value="${r ? r.serves : 2}"></div>
    <div class="rc-ing-head"><span>Ingredients</span><span id="rc-count">${ing.length}</span></div>
    <div id="rc-ings"></div>
    <div class="field rc-search"><span>Add an ingredient</span><input id="rc-q" placeholder="search your foods and plain foods…" autocomplete="off"></div>
    <div id="rc-hits"></div>
    <div class="rc-totals" id="rc-totals"></div>
    <button class="btn primary" data-rcsave type="button">${r ? 'Save changes' : 'Create recipe'}</button>
    ${r ? '<button class="link-btn rc-remove" data-rcdel type="button">Delete this recipe</button>' : ''}
    <p class="muted sm">Per-serve numbers come from the ingredients — nothing to type. Editing a recipe only changes future logs; days already logged keep what they had.</p>
  `);
  const ingsEl = wrap.querySelector('#rc-ings');
  const totEl = wrap.querySelector('#rc-totals');
  const qEl = wrap.querySelector('#rc-q');
  const hitsEl = wrap.querySelector('#rc-hits');
  const nameEl = wrap.querySelector('#rc-name');
  const servesEl = wrap.querySelector('#rc-serves');

  const paintTotals = () => {
    const t = S.recipeTotals({ serves: Number(servesEl.value) || 1, ing });
    totEl.innerHTML = `<div class="rc-tot"><b>${fmt(t.total.kcal)}</b><span>kcal total</span></div>
      <div class="rc-tot"><b>${fmt(t.per.kcal)}</b><span>kcal a serve</span></div>
      <div class="rc-tot"><b>${fmt(t.per.p, 0)}P · ${fmt(t.per.c, 0)}C · ${fmt(t.per.f, 0)}F</b><span>per serve</span></div>`;
  };
  const paintIngs = () => {
    ingsEl.innerHTML = ing.length ? ing.map((x, i) => `<div class="rc-ing">
        <div class="rc-ing-main"><div class="rc-ing-name">${esc(x.name)}</div><div class="rc-ing-kcal" data-kcal="${i}">${fmt(Math.round((x.unit.kcal || 0) * factorOf(x)))} kcal</div></div>
        <input class="rc-ing-qty" data-q="${i}" type="number" inputmode="decimal" min="0" step="${x.basis === '100g' ? 10 : 0.5}" value="${x.qty}">
        <span class="rc-ing-unit">${unitLabel(x)}</span>
        <button class="icon-btn rc-ing-del" data-del="${i}" type="button" aria-label="Remove"><svg><use href="#i-x"/></svg></button>
      </div>`).join('') : '<div class="empty-state">Search below and tap a food to add it.</div>';
    wrap.querySelector('#rc-count').textContent = ing.length;
    paintTotals();
  };
  paintIngs();

  // typing a quantity updates that line + the totals without re-rendering (keeps the caret)
  ingsEl.addEventListener('input', (e) => {
    const q = e.target.closest('[data-q]');
    if (!q) return;
    const i = Number(q.dataset.q);
    const v = parseFloat(q.value);
    if (!ing[i] || !isFinite(v) || v < 0) return;
    ing[i].qty = v;
    const kcalEl = ingsEl.querySelector(`[data-kcal="${i}"]`);
    if (kcalEl) kcalEl.textContent = `${fmt(Math.round((ing[i].unit.kcal || 0) * factorOf(ing[i])))} kcal`;
    paintTotals();
  });
  ingsEl.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (!del) return;
    ing.splice(Number(del.dataset.del), 1);
    paintIngs();
    vib(6);
  });
  servesEl.addEventListener('input', paintTotals);

  qEl.addEventListener('input', () => {
    const q = qEl.value.trim();
    if (q.length < 2) { hitsEl.innerHTML = ''; hitsEl._list = []; return; }
    const list = [...S.searchMyFoods(q, 5), ...PLAIN.searchBasics(q, 4)];
    hitsEl._list = list;
    hitsEl.innerHTML = list.length ? list.map((f, i) => `<button class="food-row" data-hit="${i}" type="button">
        <div class="food-main"><div class="food-name">${esc(f.name)}</div><div class="food-brand">${esc(f.brand || (f.basis === '100g' ? 'per 100 g' : 'per serve'))}</div></div>
        <div class="food-kcal">${fmt(f.kcal)} kcal<small>${f.basis === '100g' ? 'per 100 g' : 'per serve'}</small></div>
      </button>`).join('') : '<div class="empty-state">No foods match that.</div>';
  });
  hitsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-hit]');
    if (!b) return;
    const f = (hitsEl._list || [])[Number(b.dataset.hit)];
    if (!f) return;
    const basis = f.basis === 'serve' ? 'serve' : '100g';
    ing.push({ name: f.name, basis, qty: basis === '100g' ? 100 : 1, unit: { kcal: f.kcal || 0, p: f.p || 0, c: f.c || 0, f: f.f || 0 } });
    qEl.value = '';
    hitsEl.innerHTML = '';
    hitsEl._list = [];
    paintIngs();
    vib(8);
  });

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { wrap.remove(); return; }
    if (e.target.closest('[data-rcsave]')) {
      const nm = nameEl.value.trim();
      if (!nm) { toast('Give the recipe a name first'); nameEl.focus(); return; }
      if (!ing.length) { toast('Add at least one ingredient'); return; }
      const saved = S.saveRecipe({ id: r ? r.id : null, name: nm, serves: Number(servesEl.value) || 1, ing });
      if (!saved) { toast('Could not save that recipe'); return; }
      wrap.remove();
      const t = S.recipeTotals(saved);
      toast(`${saved.name} saved — ${fmt(t.per.kcal)} kcal a serve`);
      renderToday();
      return;
    }
    const del = e.target.closest('[data-rcdel]');
    if (del) {
      if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = 'Tap again to delete it'; return; }
      S.removeRecipe(r.id);
      wrap.remove();
      toast('Recipe deleted — days you already logged keep their numbers');
      renderToday();
    }
  });
  setTimeout(() => nameEl.focus(), 120);
}

/* ══════════ coach: conversation grounded in the user's own numbers ══════════
   The client computes every figure it will let the coach talk about, then the server
   fills the evidence chips from that context — so a number on screen is always one
   the app calculated, never one the model made up. */
const COACH_THREAD_MAX = 30;
const coachThread = () => S.getSetting('coachThread') || [];
const saveCoachThread = (t) => S.setSetting('coachThread', t.slice(-COACH_THREAD_MAX));
let coachSending = false;

function coachContext() {
  const st = S.getState();
  const p = st.profile, g = st.goals;
  const rd = S.recentDays(14);                 // newest first
  const logged = rd.filter((d) => d.any);
  const last7 = rd.slice(0, 7).filter((d) => d.any);
  const avg = (list, f) => (list.length ? Math.round(list.reduce((a, d) => a + (f(d) || 0), 0) / list.length) : null);
  const target = g.kcal || 0;
  const isWeekend = (key) => { const d = new Date(key + 'T12:00:00').getDay(); return d === 0 || d === 6; };
  const we = logged.filter((d) => isWeekend(d.key));
  const wd = logged.filter((d) => !isWeekend(d.key));

  const byMeal = {};
  for (const d of logged) {
    const log = S.dayLog(d.key);
    for (const m of S.MEALS) {
      const items = log.meals[m] || [];
      if (!items.length) continue;
      byMeal[m] = byMeal[m] || { kcal: 0, n: 0 };
      byMeal[m].kcal += items.reduce((a, e) => a + (e.kcal || 0), 0);
      byMeal[m].n++;
    }
  }
  for (const k of Object.keys(byMeal)) byMeal[k] = { kcal: Math.round(byMeal[k].kcal / byMeal[k].n) };

  const ws = S.weightSeries();
  const now = ws.length ? ws[ws.length - 1].kg : (p.weight || null);
  const ago = (days) => { const cut = S.dayKey(new Date(Date.now() - days * 864e5)); const f = ws.filter((x) => x.key >= cut); return f.length ? f[0].kg : null; };
  const chg = (days) => (now != null && ago(days) != null ? Math.round((now - ago(days)) * 10) / 10 : null);

  const waistSeries = S.measureSeries('waist');
  const waist = waistSeries.length ? waistSeries[waistSeries.length - 1].v : null;
  const waistOld = waistSeries.find((x) => x.key >= S.dayKey(new Date(Date.now() - 28 * 864e5)));
  const waist28 = waist != null && waistOld ? Math.round((waist - waistOld.v) * 10) / 10 : null;

  const fin = S.sessionHistory(90).filter((h) => h.finishedAt);
  const cut28 = S.dayKey(new Date(Date.now() - 28 * 864e5));
  const s28 = fin.filter((h) => h.key >= cut28).length;

  // weekly sets per muscle — mirrors the Muscles tab in Train
  const monday = (offsetWeeks) => {
    const x = new Date(); x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7) - offsetWeeks * 7);
    return S.dayKey(x);
  };
  const setsIn = (fromWeek) => {
    const start = monday(fromWeek);
    const endD = new Date(start + 'T12:00:00'); endD.setDate(endD.getDate() + 7);
    const end = S.dayKey(endD);
    const out = {};
    for (const [key, ses] of Object.entries(st.workouts || {})) {
      if (key < start || key >= end) continue;
      for (const ex of ses.ex || []) {
        const n = (ex.sets || []).filter((x) => x.done).length;
        if (!n) continue;
        out[exGroup(ex.name)] = (out[exGroup(ex.name)] || 0) + n;
      }
    }
    return out;
  };
  const thisWeek = setsIn(0), lastWeek = setsIn(1);
  const muscles = Object.keys({ ...thisWeek, ...lastWeek })
    .map((group) => ({ group, sets: thisWeek[group] || 0, lastSets: lastWeek[group] || 0 }))
    .sort((a, b) => b.sets - a.sets);

  const liftAgg = {};
  for (const h of fin) for (const ex of h.ex || []) {
    const done = (ex.sets || []).filter((x) => x.done);
    if (!done.length) continue;
    const top = done.reduce((a, b) => ((b.w || 0) > (a.w || 0) ? b : a), done[0]);
    liftAgg[ex.name] = liftAgg[ex.name] || { name: ex.name, bestKg: 0, sessions: 0 };
    liftAgg[ex.name].bestKg = Math.max(liftAgg[ex.name].bestKg, top.w || 0);
    liftAgg[ex.name].sessions++;
  }
  const lifts = Object.values(liftAgg).sort((a, b) => b.sessions - a.sessions).slice(0, 8)
    .map((l) => ({ name: l.name, bestKg: l.bestKg, sessions: l.sessions }));

  const round10 = (v) => Math.max(1200, Math.round(v / 10) * 10);
  // days define `exercises` (not `ex`) — the old lookup read d.ex, saw nothing,
  // and let the coach offer swaps already in the user's program
  const progId = S.getSetting('programId') || 'muscle';
  const activeProg = { ...PROGRAMS, ...(S.getSetting('customPrograms') || {}) }[progId];
  const inProgram = new Set(Object.values(activeProg?.days || {}).flatMap((d) => (d.exercises || []).map((x) => x.name)));

  return {
    today: S.dayKey(),
    profile: { sex: p.sex, age: p.age, height: p.height, weight: p.weight, activity: p.activity, aspiration: aspirOf(p), goalType: p.goalType, rate: p.rate, targetWeight: p.targetWeight || null, note: (p.notes || '').slice(0, 300) },
    targets: { kcal: g.kcal, protein: g.protein, carbs: g.carbs, fat: g.fat },
    intake: {
      days14: logged.length,
      kcal7: avg(last7, (d) => d.totals.kcal), kcal14: avg(logged, (d) => d.totals.kcal),
      protein7: avg(last7, (d) => d.totals.p), protein14: avg(logged, (d) => d.totals.p),
      carbs14: avg(logged, (d) => d.totals.c), fat14: avg(logged, (d) => d.totals.f),
      adherencePct: logged.length && target ? Math.round((logged.filter((d) => Math.abs(d.totals.kcal - target) <= 100).length / logged.length) * 100) : null,
      proteinHitDays: logged.length ? logged.filter((d) => d.totals.p >= (g.protein || 0) - 10).length : null,
      weekendKcal: avg(we, (d) => d.totals.kcal), weekdayKcal: avg(wd, (d) => d.totals.kcal),
      byMeal,
    },
    weight: { now, change7d: chg(7), change28d: chg(28), target: p.targetWeight || null },
    measures: { waist, change28d: waist28 },
    training: { programId: S.getSetting('programId') || 'muscle', sessions28d: s28, perWeek: Math.round((s28 / 4) * 10) / 10, muscles, lifts },
    recipes: S.recipes().slice(0, 6).map((r) => ({ name: r.name, perServeKcal: S.recipeTotals(r).per.kcal })),
    water: {
      todayMl: S.waterFor(S.dayKey()),
      goalMl: S.waterGoal(),
      avg7Ml: (() => { const w = S.waterSeries(7).filter((d) => d.ml > 0); return w.length ? Math.round(w.reduce((a, d) => a + d.ml, 0) / w.length) : null; })(),
    },
    feel: (() => {
      const f = S.avgFeeling(7);
      const df = S.recentDailyFeel(7);
      const sf = fin.slice(0, 8).filter((h) => Number.isInteger(h.feel));
      return {
        days: f.days, energy: f.energy, mood: f.mood, soreness: f.soreness, hunger: f.hunger, readiness: f.readiness,
        dailyToday: S.dailyFeel(),
        dailyAvg7d: df.length ? Math.round((df.reduce((a, x) => a + x.score, 0) / df.length) * 10) / 10 : null,
        sessionAvg: sf.length ? Math.round((sf.reduce((a, h) => a + h.feel, 0) / sf.length) * 10) / 10 : null,
      };
    })(),
    last7: rd.slice(0, 7).map((d) => ({ key: d.key, kcal: d.totals.kcal, protein: Math.round(d.totals.p), logged: d.any })),
    allowed: {
      kcal: [round10(g.kcal * 0.9), round10(g.kcal * 0.95), g.kcal, round10(g.kcal * 1.05)].filter((v, i, a) => a.indexOf(v) === i),
      protein: [g.protein - 20, g.protein - 10, g.protein, g.protein + 10].filter((v) => v >= 80),
      rate: [0.25, 0.5, 0.75],
      programs: PROGRAM_LIST,
      swaps: EX_LIB.map((e) => e.name).filter((n) => !inProgram.has(n)).slice(0, 40),
    },
  };
}

function coachEvChip(e) {
  const one = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
  const isChange = /_(7d|28d|14d)$/.test(e.metric) && /change|weight_|waist_/.test(e.metric) && !/^weight_now/.test(e.metric);
  const sign = isChange && e.value > 0 ? '+' : '';
  const tgt = e.target == null ? '' : `<i> / ${one(e.target)}${e.unit ? ' ' + e.unit : ''}</i>`;
  return `<span class="ev-chip"><b>${sign}${one(e.value)}${e.unit ? ' ' + e.unit : ''}</b>${tgt}<span>${esc(e.label)}</span></span>`;
}

/* ── weekly brief: show, then ask ── */
function mondayKeyApp() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return S.dayKey(d);
}
function coachBrief() {
  const st = S.getState();
  const since = S.dayKey(new Date(Date.now() - 13 * 864e5));
  const days = S.recentDays(14).filter((d) => d.key >= since);
  const logged = days.filter((d) => d.any).length;
  const ws = S.weightSeries().filter((w) => w.key >= since);
  const p = st.profile, g = st.goals;

  // weight trend, kg/week across the window
  let trend = null;
  if (ws.length >= 2) {
    const span = (new Date(ws[ws.length - 1].key) - new Date(ws[0].key)) / 864e5;
    if (span >= 4) trend = Math.round(((ws[ws.length - 1].kg - ws[0].kg) / (span / 7)) * 10) / 10;
  }

  // protein average over the last 7 logged days
  const d7 = S.recentDays(7).filter((d) => d.any);
  const pAvg = d7.length ? Math.round(d7.reduce((a, d) => a + d.totals.p, 0) / d7.length) : null;

  // training this week + weakest muscle group
  const wk = S.sessionHistory(30).filter((h) => h && h.finishedAt && h.key >= mondayKeyApp());
  const prog = PROGRAMS[S.getSetting('programId')];
  const plannedSessions = prog ? Object.keys(prog.days).length : 4;
  let weakest = null;
  if (prog) {
    const done = {}, target = {};
    for (const h of wk) for (const ex of h.ex || []) {
      const grp = exGroup(ex.name); if (!grp) continue;
      done[grp] = (done[grp] || 0) + (ex.sets || []).filter((s2) => s2.done).length;
    }
    for (const dayId of Object.keys(prog.days)) for (const x of S.planFor(prog.id, dayId, prog.days[dayId].exercises)) {
      const grp = exGroup(x.name); if (!grp) continue;
      target[grp] = (target[grp] || 0) + (x.sets || 0);
    }
    const rows = Object.keys(target).map((grp) => ({ grp, done: done[grp] || 0, target: target[grp] }));
    weakest = rows.sort((a, b) => a.done / a.target - b.done / b.target)[0] || null;
  }

  // one priority, chosen from the numbers — never invented
  let prio;
  if (pAvg !== null && g.protein && pAvg < g.protein * 0.85) {
    prio = {
      kind: 'protein',
      title: `Lift protein from ${pAvg} g to ${g.protein} g — one 30 g snack does half of it.`,
      why: `${logged} of 14 days logged, averaging ${pAvg} g protein against a ${g.protein} g target. Protein is what protects muscle in a deficit; it is the first thing to fix.`,
      act: 'Show me a snack',
    };
  } else if (weakest && weakest.done < weakest.target * 0.75) {
    const short = weakest.target - weakest.done;
    prio = {
      kind: 'volume',
      title: `Add ${Math.min(4, short)} ${weakest.grp.toLowerCase()} sets this week — you're ${short} short.`,
      why: `${weakest.grp} has ${weakest.done} of ${weakest.target} planned sets done this week. Everything else is closer to target, so this is the highest-value change.`,
      act: 'Open Train',
    };
  } else if (trend !== null && p.goalType === 'lose' && trend >= 0) {
    prio = {
      kind: 'calories',
      title: `Weight is flat at ${trend >= 0 ? '+' : ''}${trend} kg/week — tighten the target by 150 kcal.`,
      why: `Over the last two weeks your weigh-ins show no loss against a ${g.kcal} kcal target. A small cut beats a big one.`,
      act: 'Open targets',
    };
  } else {
    prio = {
      kind: 'ok',
      title: 'Nothing needs changing this week — hold the current plan.',
      why: 'Protein, training volume and weight trend are all inside range. Consistency is the win.',
      act: null,
    };
  }

  const trendTxt = trend === null ? 'no trend yet' : `${trend > 0 ? '+' : ''}${trend} kg/wk`;
  const trendOk = trend === null ? null : p.goalType === 'lose' ? trend < 0 : p.goalType === 'gain' ? trend > 0 : Math.abs(trend) < 0.25;
  return {
    logged, wi: ws.length, sessions: wk.length, plannedSessions, pAvg, g, trend, trendTxt, trendOk,
    weakest, prio,
  };
}

function coachBriefHTML() {
  const b = coachBrief();
  const row = (label, val, cls) => `<div class="cb-row"><span class="muted">${label}</span><span class="${cls || ''}">${val}</span></div>`;
  const trendCls = b.trendOk === null ? 'muted' : b.trendOk ? 'cb-good' : 'cb-bad';
  const protCls = b.pAvg === null ? 'muted' : b.pAvg >= b.g.protein * 0.9 ? 'cb-good' : 'cb-bad';
  const volCls = !b.weakest ? 'muted' : b.weakest.done >= b.weakest.target * 0.75 ? 'cb-good' : 'cb-bad';
  return `<div class="panel cb-panel">
    <div class="cb-head"><h2 class="ph2">This week</h2><span class="muted sm">${S.fmtDate(S.dayKey())}</span></div>
    ${row('Weight trend', b.trendTxt, trendCls)}
    ${row('Protein average', b.pAvg === null ? '—' : `${b.pAvg} / ${b.g.protein} g`, protCls)}
    ${row('Training', `${b.sessions} of ${b.plannedSessions} sessions`)}
    ${b.weakest ? row('Weakest group', `${b.weakest.grp} · ${b.weakest.done}/${b.weakest.target} sets`, volCls) : ''}
    <div class="cb-conf muted sm">Based on ${b.logged} of 14 days logged · ${b.wi} weigh-in${b.wi === 1 ? '' : 's'} · ${b.sessions} session${b.sessions === 1 ? '' : 's'}</div>
  </div>
  <div class="cb-prio">
    <div class="cb-eyebrow">Priority this week</div>
    <div class="cb-title">${esc(b.prio.title)}</div>
    <div class="cb-why muted sm" id="cb-why" hidden>${esc(b.prio.why)}</div>
    <div class="cb-actions">
      ${b.prio.act ? `<button class="btn primary sm-btn" data-brief-act="${b.prio.kind}" type="button">${esc(b.prio.act)}</button>` : ''}
      <button class="chip" data-brief-why type="button">Why?</button>
    </div>
  </div>`;
}

function bindBriefActions() {
  document.querySelectorAll('[data-brief-why]').forEach((el) => el.addEventListener('click', () => {
    const w = $('#cb-why'); if (w) w.hidden = !w.hidden;
  }));
  document.querySelectorAll('[data-brief-act]').forEach((el) => el.addEventListener('click', () => {
    const kind = el.dataset.briefAct;
    if (kind === 'volume') switchView('train');
    else if (kind === 'calories') { goalsFrom = 'coach'; switchView('goals'); }
    else if (kind === 'protein') { switchView('today'); toast('A 30 g whey shake or 200 g Greek yoghurt gets you most of the way'); }
    renderCoach();
  }));
}

function renderCoach() {
  const el = $('#coach-body');
  if (!el) return;
  const thread = coachThread();
  const starters = ['What should I change this week?', 'How is my protein tracking?', 'Am I training shoulders enough?', 'Should I cut or maintain?'];
  const empty = !thread.length;
  el.innerHTML = `
    ${coachBriefHTML()}
    <div class="co-thread" id="co-thread">
      ${empty ? `<div class="co-intro panel"><b>Ask me anything about your week.</b>
        <p class="muted sm">I can see your last 14 days of food, your weight and waist, every session and your muscle-group volume. Every number I quote comes from that — if there isn't enough data, I'll say so.</p></div>` : ''}
      ${thread.map((m) => (m.role === 'user'
        ? `<div class="co-msg co-user">${esc(m.text)}</div>`
        : `<div class="co-msg co-coach">
             <div class="co-who"><svg><use href="#i-spark"/></svg> Coach</div>
             <p class="co-text">${esc(m.text)}</p>
             ${(m.ev || []).length ? `<div class="co-ev">${m.ev.map(coachEvChip).join('')}</div>` : ''}
             ${(m.act || []).length ? `<div class="co-acts">${m.act.map((a, i) => `<button class="btn ghost sm-btn" data-cact="${i}" data-ci="${thread.indexOf(m)}" type="button">${esc(a.label)}</button>`).join('')}</div>` : ''}
           </div>`)).join('')}
      ${coachSending ? `<div class="co-msg co-coach co-typing"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>` : ''}
    </div>
    ${!coachSending && thread.length && thread[thread.length - 1].role === 'coach' && (thread[thread.length - 1].fu || []).length
      ? `<div class="chip-row wrap co-fu">${thread[thread.length - 1].fu.map((f) => `<button class="chip" data-cfu="${esc(f)}" type="button">${esc(f)}</button>`).join('')}</div>` : ''}
    ${empty ? `<div class="chip-row wrap co-start">${starters.map((q) => `<button class="chip" data-cfu="${esc(q)}" type="button">${esc(q)}</button>`).join('')}</div>` : ''}
    <form class="co-compose" id="coach-form">
      <input id="coach-q" placeholder="Ask about training, food or your weight…" autocomplete="off" ${coachSending ? 'disabled' : ''}>
      <button class="btn primary co-send" type="submit" ${coachSending ? 'disabled' : ''}>Send</button>
    </form>`;
  const th = $('#co-thread');
  if (th) th.scrollIntoView({ block: 'end' });
  bindBriefActions();
}

function renderCoachTeaser() {
  const t = $('#coach-teaser');
  if (!t) return;
  const thread = coachThread();
  const last = [...thread].reverse().find((m) => m.role === 'coach');
  if (last) {
    $('#ct-title').textContent = 'Your coach';
    $('#ct-sub').textContent = last.text.length > 96 ? last.text.slice(0, 96).trim() + '…' : last.text;
  }
}

async function coachSend(text) {
  if (!isPro()) { showProUpsell(); return; } // FUEL Pro — v67
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || coachSending) return;
  coachSending = true;
  const thread = coachThread().concat([{ role: 'user', text: t, ts: Date.now() }]);
  saveCoachThread(thread);
  renderCoach();
  try {
    const r = await fetch('/api/coach/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: coachContext(),
        messages: thread.slice(-10).map((m) => ({ role: m.role, text: m.text })),
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || 'The coach could not answer just now.');
    const res = j.result;
    saveCoachThread(thread.concat([{ role: 'coach', text: res.text, ev: res.evidence, act: res.actions, fu: res.followups, ts: Date.now() }]));
    fireEvent('coach_chat_msg');
  } catch (e) {
    if (NET.isOffline()) {
      saveCoachThread(thread.concat([{ role: 'coach', text: "I can't answer while you're offline — ask me again when you have signal.", ev: [], act: [], fu: [] }]));
      toast("You're offline — the coach needs a connection", 'i-x');
    } else {
      saveCoachThread(thread.concat([{ role: 'coach', text: `I couldn't answer that just now — ${String(e.message || e).slice(0, 80)}`, ev: [], act: [], fu: [] }]));
      toast('Coach unavailable — try again', 'i-x');
    }
  }
  coachSending = false;
  renderCoach();
  renderCoachTeaser();
}

function applyCoachAction(action) {
  if (!action) return;
  const g = S.getState().goals;
  const p = S.getState().profile;
  const retune = (patch) => {
    const kcal = patch.kcal ?? g.kcal;
    const protein = patch.protein ?? g.protein;
    const fat = Math.round((kcal * 0.25) / 9);
    const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
    S.setGoals({ ...patch, kcal, protein, fat, carbs });
  };
  if (action.kind === 'kcal') retune({ kcal: Number(action.value) });
  else if (action.kind === 'protein') retune({ protein: Number(action.value) });
  else if (action.kind === 'rate') {
    const rate = Number(action.value);
    S.setProfile({ rate });
    const t = S.computeTargets({ ...p, rate });
    S.setGoals({ kcal: t.kcal, protein: t.protein, carbs: t.carbs, fat: t.fat });
  } else if (action.kind === 'program') {
    S.setSetting('programId', action.value);
    switchView('train');
  } else if (action.kind === 'swap') {
    switchView('train');
    toast(`Swap in ${action.value} from the exercise sheet`);
    return;
  } else if (action.kind === 'deload') {
    switchView('train');
    toast('Deload week: drop one set per exercise, keep the weights');
    return;
  }
  vib(12);
  toast('Applied');
  renderToday();
  renderCoach();
}

$('#coach-teaser')?.addEventListener('click', () => { if (!isPro()) { showProUpsell(); return; } switchView('coach'); });
$('#coach-back')?.addEventListener('click', () => switchView('today'));
$('#coach-clear')?.addEventListener('click', () => { saveCoachThread([]); renderCoach(); renderCoachTeaser(); toast('Conversation cleared'); });
document.addEventListener('submit', (e) => {
  if (e.target && e.target.id === 'coach-form') {
    e.preventDefault();
    const inp = $('#coach-q');
    const v = inp ? inp.value : '';
    if (inp) inp.value = '';
    coachSend(v);
  }
});
document.addEventListener('click', (e) => {
  const fu = e.target.closest('[data-cfu]');
  if (fu) { coachSend(fu.dataset.cfu); return; }
  const act = e.target.closest('[data-cact]');
  if (act) {
    const thread = coachThread();
    const msg = thread[Number(act.dataset.ci)];
    const a = msg && msg.act ? msg.act[Number(act.dataset.cact)] : null;
    applyCoachAction(a);
  }
});

/* ══════════ version line + update bar ══════════ */
function paintAppFoot() {
  const el = $('#app-foot');
  if (!el) return;
  const build = health && health.build ? ` · ${health.build}` : '';
  el.textContent = `FUEL ${APP_BUILD}${build} · data stays on your device`;
}
$('#update-reload')?.addEventListener('click', () => location.reload());
$('#update-later')?.addEventListener('click', () => { const bar = $('#update-bar'); if (bar) bar.hidden = true; }); // the new version still lands next launch
$('#btn-check-update')?.addEventListener('click', async () => {
  const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration().catch(() => null) : null;
  if (!reg) { toast('This device has no cached copy to update'); return; }
  await reg.update().catch(() => {});
  toast('Checked for a new version');
});
paintAppFoot();

/* ══════════ daily check-in: weight · water · how you feel ══════════ */
function renderCheckinCard() {
  const card = $('#checkin-card');
  if (!card) return;
  const key = selDate;
  const c = S.getCheckin(key);
  const kg = (S.weightSeries().find((w) => w.key === key) || {}).kg;
  const ml = S.waterFor(key);
  const goal = S.waterGoal();
  const rdy = S.readiness(c);
  const bits = [];
  if (kg) bits.push(`${fmt(kg, 1)} kg`);
  if (ml) bits.push(`${fmt(ml / 1000, 2)} L`);
  if (rdy != null) bits.push(`feeling ${fmt(rdy, 1)}/5`);
  const done = bits.length > 0;
  $('#ci-title').textContent = done ? (isToday() ? 'Today’s check-in' : S.fmtDate(key)) : 'Daily check-in';
  $('#ci-sub').textContent = done ? bits.join(' · ') : 'Weight, water and how you feel — ten seconds';
  card.classList.toggle('done', done);
  const ico = $('#ci-ico');
  if (ico) ico.classList.toggle('ok', !!c && !!c.energy);
  card.dataset.done = done ? '1' : '0';
}

function checkinModal() {
  const key = selDate;
  const c = S.getCheckin(key) || {};
  const loggedKg = (S.weightSeries().find((w) => w.key === key) || {}).kg;
  const lastKg = S.latestWeight()?.kg ?? S.getState().profile.weight ?? '';
  const startKg = loggedKg || lastKg || '';
  const ratings = {};
  for (const sc of S.CHECKIN_SCALES) if (c[sc.key]) ratings[sc.key] = c[sc.key];
  const goal = S.waterGoal();
  let ml = S.waterFor(key);
  let wroteWater = false; // water tapped INSIDE this modal, not pre-existing

  const { wrap } = openModal(`
    <div class="modal-head">
      <button class="icon-btn" data-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">Check-in · ${esc(S.fmtDate(key))}</div>
    </div>

    <div class="field"><span>Weight (kg)</span><input id="ci-kg" type="number" inputmode="decimal" step="0.1" min="30" max="300" value="${startKg ?? ''}" placeholder="e.g. 88.2"></div>

    <div class="ci-water">
      <div class="ci-wrow"><span class="ci-wlabel">Water</span><span class="ci-wval" id="ci-wval">—</span></div>
      <div class="ci-wbar"><i id="ci-wbar" style="width:0%"></i><span class="ci-wgoal"></span></div>
      <div class="chip-row wrap ci-wbtns">
        <button class="chip" data-water="250" type="button">+250 ml</button>
        <button class="chip" data-water="500" type="button">+500 ml</button>
        <button class="chip" data-water="-250" type="button">−250 ml</button>
      </div>
    </div>

    <div class="ci-scales-head"><b>How you feel</b><span class="muted sm">tap 1–5 · all optional</span></div>
    <div class="ci-scales">
      ${S.CHECKIN_SCALES.map((sc) => `
        <div class="ci-scale" data-scale="${sc.key}">
          <div class="ci-slabel"><b>${sc.label}</b><span class="muted sm">${sc.low} → ${sc.high}</span></div>
          <div class="ci-dots">${[1, 2, 3, 4, 5].map((n) => `<button class="ci-dot${ratings[sc.key] === n ? ' sel' : ''}" data-score="${n}" type="button" aria-label="${sc.label} ${n}">${n}</button>`).join('')}</div>
        </div>`).join('')}
    </div>

    <label class="field"><span>Note (optional)</span><input id="ci-note" maxlength="300" placeholder="sore shoulder, big day at work…" value="${esc(c.note || '')}"></label>

    <button class="btn primary" data-cisave type="button">Save check-in</button>
  `);

  const paintWater = () => {
    const el = wrap.querySelector('#ci-wval');
    const bar = wrap.querySelector('#ci-wbar');
    if (el) el.textContent = ml ? `${fmt(ml / 1000, 2)} L of ${fmt(goal / 1000, 1)} L` : `0 L of ${fmt(goal / 1000, 1)} L`;
    if (bar) bar.style.width = `${Math.min(100, Math.round((ml / goal) * 100))}%`;
  };
  paintWater();

  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { wrap.remove(); return; }
    const w = e.target.closest('[data-water]');
    if (w) {
      ml = Math.max(0, S.addWater(Number(w.dataset.water), key));
      wroteWater = true;
      paintWater();
      vib(5);
      return;
    }
    const dot = e.target.closest('[data-score]');
    if (dot) {
      const row = dot.closest('[data-scale]');
      const k = row.dataset.scale;
      ratings[k] = Number(dot.dataset.score);
      row.querySelectorAll('.ci-dot').forEach((b) => b.classList.toggle('sel', b === dot));
      vib(5);
      return;
    }
    if (e.target.closest('[data-cisave]')) {
      const kgEl = wrap.querySelector('#ci-kg');
      const kg = parseFloat(kgEl.value);
      let wroteKg = false;
      if (isFinite(kg) && kg >= 30 && kg <= 300) { S.logWeight(key, Math.round(kg * 10) / 10); wroteKg = true; }
      const saved = S.logCheckin(key, { ...ratings, note: wrap.querySelector('#ci-note').value });
      // wroteWater, not ml: ml is the DAY's total, so an already-hydrated day
      // used to pass this guard and toast "saved" while storing nothing
      if (!saved && !wroteKg && !wroteWater) { toast('Log a weight, water or how you feel first'); return; }
      fireEvent('checkin_log');
      wrap.remove();
      vib(14);
      const rdy = S.readiness(S.getCheckin(key));
      toast(`Check-in saved${rdy != null ? ` — feeling ${fmt(rdy, 1)}/5` : ''}`);
      renderToday();
      renderCheckinCard();
    }
  });
  setTimeout(() => wrap.querySelector('#ci-kg')?.focus(), 120);
}

$('#checkin-card')?.addEventListener('click', checkinModal);

/* ══════════ fallbacks that don't need the AI ══════════ */
function barcodeNotFoundModal(code, f) {
  const known = f && f.name && f.name !== 'Unknown product';
  openModal(`<div class="modal-head"><button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button><div class="modal-title">${known ? 'No nutrition data' : 'Not in the database'}</div></div>
    <div class="empty-state">${known
      ? `The barcode <b>${esc(code)}</b> is <b>${esc(f.name)}</b>, but nobody has entered its nutrition yet.<br><br>Type the numbers off the pack and it's yours for good.`
      : `Barcode <b>${esc(code)}</b> isn't in Open Food Facts yet.<br><br>Type the numbers off the pack — that's the only exact source for this one.`}</div>
    <button class="btn primary" data-man type="button">Enter the numbers by hand</button>
    <button class="btn ghost" data-bctype type="button">Try a different code</button>`).wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-man]')) { e.target.closest('.modal-backdrop').remove(); manualModal(); }
    if (e.target.closest('[data-bctype]')) { e.target.closest('.modal-backdrop').remove(); barcodeEntryModal(); }
    if (e.target.closest('[data-close]')) e.target.closest('.modal-backdrop').remove();
  });
}

function barcodeEntryModal() {
  const { wrap } = openModal(`
    <div class="modal-head"><button class="icon-btn" data-close type="button"><svg><use href="#i-x"/></svg></button><div class="modal-title">Type the barcode</div></div>
    <div class="field"><span>Barcode number</span><input id="bc-q" inputmode="numeric" autocomplete="off" placeholder="e.g. 9300675024235"></div>
    <p class="muted sm" style="margin-top:0">It's the row of numbers printed under the bars, usually 12 or 13 digits.</p>
    <div class="ai-status" id="bc-status" hidden><div class="spinner"></div><span>Looking it up…</span></div>
    <button class="btn primary" data-bclook type="button">Look it up</button>
    <button class="btn ghost" data-man type="button">Enter the numbers by hand instead</button>
  `);
  const inp = wrap.querySelector('#bc-q');
  const status = wrap.querySelector('#bc-status');
  setTimeout(() => inp.focus(), 120);
  const look = async () => {
    const code = String(inp.value || '').replace(/\D/g, '');
    if (code.length < 8) { toast('That looks short — barcodes are usually 12 or 13 digits'); return; }
    status.hidden = false;
    try {
      const f = await OFF.getProduct(code);
      status.hidden = true;
      if (!f || f.noNutrition) { wrap.remove(); barcodeNotFoundModal(code, f); return; }
      { const fid = S.saveFood(f); if (fid) f.id = fid; }
      fireEvent('scan_barcode');
      wrap.remove();
      portionModal(f);
    } catch (e) {
      status.hidden = true;
      toast('Lookup failed — check your signal and try again', 'i-x');
    }
  };
  wrap.querySelector('[data-bclook]').addEventListener('click', look);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') look(); });
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) wrap.remove();
    if (e.target.closest('[data-man]')) { wrap.remove(); manualModal(); }
  });
}
