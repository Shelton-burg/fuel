// FUEL — gym trainer: program picking, workout sessions, per-set logging, auto rest timers.
// Timer flow (as requested): log weight+reps for a set → countdown starts → zero → beep/vibrate →
// next set. After the final set of an exercise there's a longer transition countdown before the
// next exercise. +30 s and Skip buttons on every rest. Screen stays awake during a session.
import * as S from './store.js';
import { PROGRAMS, PROGRAM_LIST, dayIdFor, nextDayIdFor, EX_LIB, exGroup, exMeta } from './programs.js';
import * as CH from './charts.js';
import { photoPanelHTML, renderPhotoStrip } from './photos.js';
import { fireEvent } from './analytics.js';
import { exMedia, exAnim, exIconHTML } from './exercise-media.js';

const K = () => S.dayKey();
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtClock = (msLeft) => {
  const t = Math.max(0, Math.ceil(msLeft / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
const fmtDur = (ms) => {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`;
};
const fmtRest = (s) => (s < 60 ? `${s}s` : s % 60 === 0 ? `${s / 60}:00` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const fmtN = (n, d = 0) => Number(n ?? 0).toLocaleString('en-AU', { maximumFractionDigits: d });

/* ── audio + haptics ── */
let ac = null;
function ensureAudio() {
  try {
    if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
  } catch {}
}
function beep() {
  if (!ac) return;
  [0, 0.22].forEach((t, i) => {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = i ? 1240 : 880;
    o.connect(g); g.connect(ac.destination);
    g.gain.setValueAtTime(0.0001, ac.currentTime + t);
    g.gain.exponentialRampToValueAtTime(0.24, ac.currentTime + t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + t + 0.18);
    o.start(ac.currentTime + t); o.stop(ac.currentTime + t + 0.2);
  });
  navigator.vibrate?.([180, 90, 180]);
}
const vib = (p) => { try { navigator.vibrate?.(p); } catch {} };

/* ── wake lock (screen stays on through a session) ── */
let wl = null;
async function keepAwake(on) {
  try {
    if (on) { if (!wl && 'wakeLock' in navigator) wl = await navigator.wakeLock.request('screen'); }
    else { await wl?.release?.(); wl = null; }
  } catch {}
}
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && wl === null) {
    const s = todaySession();
    if (s && !s.finishedAt) keepAwake(true);
  }
});

/* ── session helpers ── */
function customPrograms() { return S.getSetting('customPrograms') || {}; }
function allPrograms() { return { ...PROGRAMS, ...customPrograms() }; }
function program() { return allPrograms()[S.getSetting('programId')] || null; }
function todaySession() { return S.getSession(K()); }

function buildSession(p, dayId) {
  const d = p.days[dayId];
  const list = S.planFor(p.id, dayId, d.exercises); // the user's version of this day
  return {
    programId: p.id, programName: p.name, dayId, dayLabel: d.label,
    startedAt: Date.now(), finishedAt: null, timer: null,
    ex: list.map((x) => ({
      name: x.name, reps: x.reps, rest: x.rest,
      sets: Array.from({ length: x.sets }, () => ({ w: null, r: null, done: false, ts: null })),
    })),
  };
}

function nextIncomplete(s, ei, si) {
  for (let i = ei; i < s.ex.length; i++) {
    const from = i === ei ? si + 1 : 0;
    for (let j = from; j < s.ex[i].sets.length; j++) if (!s.ex[i].sets[j].done) return { ei: i, si: j };
  }
  return null;
}

function sessionStats(s) {
  let sets = 0, vol = 0, total = 0;
  for (const ex of s.ex) for (const st of ex.sets) {
    total++;
    if (st.done) { sets++; vol += (st.w || 0) * (st.r || 0); }
  }
  return { sets, total, vol: Math.round(vol) };
}

/* ── timer engine ── */
let tickHandle = null;
function startTicker() { if (!tickHandle) tickHandle = setInterval(onTick, 250); }

function onTick() {
  const bar = document.getElementById('restbar');
  if (!bar) return;
  const s = todaySession();
  const sessEl = document.getElementById('sess-elapsed');
  if (sessEl && s && !s.finishedAt) sessEl.textContent = fmtDur(Date.now() - s.startedAt);
  if (!s || s.finishedAt || !s.timer) { bar.hidden = true; return; }
  const t = s.timer;
  const rem = t.endAt - Date.now();
  if (rem > 0 && !t.fired) {
    bar.hidden = false; bar.classList.remove('go');
    document.getElementById('rb-clock').textContent = fmtClock(rem);
    document.getElementById('rb-label').textContent = t.label;
    document.getElementById('rb-sub').textContent = t.sub || '';
  } else if (!t.fired) {
    fireTimer(s);
  } else {
    bar.hidden = false; bar.classList.add('go');
    document.getElementById('rb-clock').textContent = 'GO';
    document.getElementById('rb-label').textContent = t.goLabel || t.label;
    document.getElementById('rb-sub').textContent = t.goSub || 'Tap to dismiss';
  }
}

function fireTimer(s) {
  s.timer.fired = true;
  S.putSession(K(), s);
  beep();
  renderTrainSoft();
  const firedAt = Date.now();
  setTimeout(() => {
    const s2 = todaySession();
    if (s2 && s2.timer && s2.timer.fired) {
      s2.timer = null; S.putSession(K(), s2);
      const bar = document.getElementById('restbar'); if (bar) bar.hidden = true;
      renderTrain();
    }
  }, 30000);
}

function skipTimer() {
  const s = todaySession();
  if (s?.timer && !s.timer.fired) { s.timer.endAt = Date.now(); S.putSession(K(), s); onTick(); }
  else dismissTimer();
}
function addThirty() {
  const s = todaySession();
  if (s?.timer && !s.timer.fired) { s.timer.endAt += 30000; S.putSession(K(), s); onTick(); }
}
function dismissTimer() {
  const s = todaySession();
  if (s?.timer) { s.timer = null; S.putSession(K(), s); }
  const bar = document.getElementById('restbar'); if (bar) bar.hidden = true;
  renderTrain();
}

/* ── actions ── */
function pickProgram(id) { ensureAudio(); vib(8); S.setSetting('programId', id); ui.mode = 'auto'; renderTrain(); }

function startSession(dayId) {
  const p = program(); if (!p) return;
  const s = buildSession(p, dayId);
  S.putSession(K(), s);
  fireEvent('workout_start');
  ensureAudio(); vib(10); keepAwake(true);
  ui.mode = 'auto'; renderTrain(); startTicker();
  onTick();
}

function logSet(ei, si, scope) {
  const s = todaySession(); if (!s || s.finishedAt) return;
  const row = scope || document.querySelector(`.setrow[data-ex="${ei}"][data-set="${si}"]`);
  if (!row) return;
  const w = parseFloat(row.querySelector('[data-k="w"]').value);
  const r = parseFloat(row.querySelector('[data-k="r"]').value);
  // w may be 0 for bodyweight/timed moves (Push-Ups, Plank seconds, Burpees —
  // no load to enter); it must still be a finite number, and reps must be > 0
  if (!(w >= 0) || !(r > 0)) { flashRow(row); return; }
  const ex = s.ex[ei], st = ex.sets[si];
  st.w = w; st.r = r; st.done = true; st.ts = Date.now();
  const prHit = w > 0 && S.checkPR(ex.name, K(), w, r);
  if (prHit) toastT(`PR! ${ex.name} — ${w} kg × ${r}`);
  ensureAudio(); vib(prHit ? [40, 60, 40] : 12);
  const next = nextIncomplete(s, ei, si);
  if (next) {
    const sameEx = next.ei === ei;
    const secs = sameEx ? ex.rest : ex.rest + 30;
    const nx = s.ex[next.ei];
    const nt = S.nextTarget(nx.name, nx.reps);
    s.timer = {
      endAt: Date.now() + secs * 1000, total: secs, kind: sameEx ? 'set' : 'transition', fired: false,
      label: sameEx ? `Rest ${fmtRest(secs)} · ${ex.name}` : `Next exercise · ${nx.name}`,
      sub: sameEx && nt ? `Next: ${fmtN(nt.w, 1)} kg × ${nt.r}` : `Set up your next station`,
      goLabel: sameEx ? `GO — Set ${next.si + 1}/${ex.sets.length} · ${ex.name}` : `GO — ${nx.name}`,
      goSub: 'Tap to dismiss',
    };
  } else {
    s.timer = null;
    setTimeout(() => toastT('All sets done — hit Finish workout 🎉'), 2000);
  }
  S.putSession(K(), s);
  renderTrain(); startTicker(); onTick();
}

function unlogSet(ei, si) {
  const s = todaySession(); if (!s || s.finishedAt) return;
  const st = s.ex[ei].sets[si];
  if (!st.done) return;
  st.done = false; vib(6);
  S.putSession(K(), s); renderTrain();
}

function finishSession() {
  const s = todaySession(); if (!s) return;
  s.finishedAt = Date.now(); s.timer = null;
  S.putSession(K(), s);
  fireEvent('workout_finish');
  keepAwake(false); vib([30, 60, 30]);
  const bar = document.getElementById('restbar'); if (bar) bar.hidden = true;
  ui.mode = 'auto'; ui.justFinished = true;
  renderTrain();
  if (!s.feel) setTimeout(() => showFinishFeel(s), 700);
}

/* v54 — post-session feel sheet: 1 rough … 10 brilliant (feeds Coach readiness) */
function showFinishFeel(s) {
  const btns = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) =>
    `<button class="feel-btn${s.feel === n ? ' on' : ''}" data-ffeel="${n}" type="button">${n}</button>`
  ).join('');
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.id = 'session-feel-modal';
  back.innerHTML = `<div class="modal">
    <div class="modal-head">
      <button class="icon-btn" data-ffeel-skip type="button" aria-label="Skip"><svg><use href="#i-x"/></svg></button>
      <div class="modal-title">How'd that session feel?</div>
    </div>
    <p class="muted sm" style="margin:0 0 4px">1 rough · 10 brilliant — feeds your Coach readiness</p>
    <div class="sf-scale">${btns}</div>
  </div>`;
  document.body.appendChild(back);
  back.addEventListener('click', (e) => {
    if (e.target.closest('[data-ffeel-skip]')) { back.remove(); return; }
    const b = e.target.closest('[data-ffeel]');
    if (!b) return;
    s.feel = Number(b.dataset.ffeel);
    S.putSession(K(), s);
    S.logCheckin(S.dayKey(), { energy: Math.round(s.feel / 2) });
    back.remove();
    vib(10);
    toastT(`Session feel ${s.feel}/10 logged`);
  });
}

let discardArmed = false;
function discardSession(btn) {
  if (!discardArmed) {
    discardArmed = true;
    btn.textContent = 'Tap again to discard';
    btn.classList.add('armed');
    setTimeout(() => { discardArmed = false; if (btn.isConnected) { btn.textContent = 'Discard'; btn.classList.remove('armed'); } }, 3500);
    return;
  }
  S.delSession(K());
  keepAwake(false);
  discardArmed = false;
  const bar = document.getElementById('restbar'); if (bar) bar.hidden = true;
  renderTrain();
}

/* ── view state + render ── */
let ui = { mode: 'auto', justFinished: false, pickerBounce: 0, progTab: 'volume', progEx: null, openEx: null, showPlan: false };

function renderTrainSoft() {
  const root = document.getElementById('train-root');
  if (root && !root.querySelector('input:focus')) renderTrain();
}

export function renderTrain() {
  const root = document.getElementById('train-root');
  if (!root) return;
  const p = program();
  const s = todaySession();
  let html;
  if (ui.mode === 'picker') html = pickerHTML(p);
  else if (ui.mode === 'progress' && p) html = progressHTML(p);
  else if (!p) html = pickerHTML(null);
  else if (s && !s.finishedAt) { html = sessionHTML(p, s); keepAwake(true); }
  else { html = homeHTML(p, s); ui.justFinished = false; }
  root.innerHTML = html;
  if (ui.mode === 'auto') {
    const deloadAt = S.getSetting('deloadAt');
    if (deloadAt && Date.now() - deloadAt < 7 * 864e5) {
      root.insertAdjacentHTML('afterbegin', '<div class="panel deload-note">🧘 Deload week — keep it light (60–70% of your usual), same schedule. Your body will thank you.</div>');
    }
  }
  if (ui.mode === 'progress' && p) drawProgress();
  onTick();
}

/* ── picker ── */
function pickerHTML(p) {
  const custom = customPrograms();
  const customIds = Object.keys(custom);
  const renderCard = (pr, isCustom) => {
    const nEx = Object.values(pr.days).reduce((a, d) => a + S.planFor(pr.id, Object.keys(pr.days).find((k) => pr.days[k] === d), d.exercises).length, 0);
    return `<div class="prog-card-wrap">
      <button class="prog-card${p && p.id === pr.id ? ' cur' : ''}" data-pick="${esc(pr.id)}" type="button">
        <div class="pc-top"><span class="pc-name">${esc(pr.name)}</span>${p && p.id === pr.id ? '<span class="pc-badge">Current</span>' : isCustom ? '<span class="pc-badge">Custom</span>' : ''}</div>
        <div class="pc-tag">${esc(pr.tag || 'Custom program')}</div>
        <p class="pc-blurb">${esc(pr.blurb || 'Your own custom 4-day split — add any exercises and sets you like.')}</p>
        <div class="pc-meta"><span>4-day split</span><span>${nEx} exercises</span><span>${esc(pr.restLine || 'Custom rest')}</span></div>
      </button>
      ${isCustom ? `<button class="link-btn sm" data-delprog="${esc(pr.id)}" type="button" style="margin:4px 0 6px 4px;color:var(--bad)">Delete custom program</button>` : ''}
    </div>`;
  };
  const customCards = customIds.map((id) => renderCard(custom[id], true)).join('');
  const cards = PROGRAM_LIST.map((id) => renderCard(PROGRAMS[id], false)).join('');
  return `<div class="page-head"><h1>Train</h1><p class="muted">Pick a program or build your own from scratch — switch anytime.</p></div>
    ${p ? '<button class="link-btn" data-act="back" type="button">← Back</button>' : ''}
    <button class="btn-primary wide" data-act="newprog" type="button" style="margin:8px 0 14px">+ Create custom program</button>
    <div class="prog-list">${customCards}${cards}</div>`;
}

function openNewProgramModal() {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.id = 'new-prog-modal';
  back.innerHTML = `<div class="modal">
    <div class="modal-head"><button class="icon-btn" data-npclose type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button><div class="modal-title">Create custom program</div></div>
    <form id="np-form" style="display:flex;flex-direction:column;gap:10px;margin-top:6px">
      <label class="field"><span>Program name</span><input id="np-name" placeholder="e.g. My Push / Pull / Legs" maxlength="40" required></label>
      <label class="field"><span>Goal / note (optional)</span><input id="np-blurb" placeholder="e.g. Heavy compounds + arms" maxlength="90"></label>
      <div class="muted sm" style="margin-top:4px">Name your 4 training days (you can add exercises right after):</div>
      <label class="field"><span>Mon (Day 1)</span><input id="np-d1" value="Day 1 · Upper A" maxlength="36"></label>
      <label class="field"><span>Tue (Day 2)</span><input id="np-d2" value="Day 2 · Lower A" maxlength="36"></label>
      <label class="field"><span>Thu (Day 3)</span><input id="np-d3" value="Day 3 · Upper B" maxlength="36"></label>
      <label class="field"><span>Fri (Day 4)</span><input id="np-d4" value="Day 4 · Lower B" maxlength="36"></label>
      <button class="btn-primary wide" type="submit" style="margin-top:6px">Create &amp; add exercises</button>
    </form>
  </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-npclose]')) close(); });
  back.querySelector('#np-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = back.querySelector('#np-name').value.trim();
    if (!name) return;
    const blurb = back.querySelector('#np-blurb').value.trim();
    const d1 = back.querySelector('#np-d1').value.trim() || 'Day 1';
    const d2 = back.querySelector('#np-d2').value.trim() || 'Day 2';
    const d3 = back.querySelector('#np-d3').value.trim() || 'Day 3';
    const d4 = back.querySelector('#np-d4').value.trim() || 'Day 4';
    const id = 'custom_' + Date.now().toString(36);
    const next = { ...customPrograms(), [id]: {
      id, name, tag: 'Custom program', blurb: blurb || 'Built from scratch.', restLine: 'Custom rest',
      days: {
        upperA: { label: d1, exercises: [] },
        lowerA: { label: d2, exercises: [] },
        upperB: { label: d3, exercises: [] },
        lowerB: { label: d4, exercises: [] },
      },
    } };
    S.setSetting('customPrograms', next);
    S.setSetting('programId', id);
    ui.mode = 'auto';
    ui.showPlan = true;
    close();
    renderTrain();
    toastT(`${name} created — tap + Add exercise on any day`);
  });
  back.querySelector('#np-name')?.focus();
}

/* ── weekly volume (per muscle, sets done vs planned) ── */
function mondayKey() {
  const d = new Date();
  const off = (d.getDay() + 6) % 7;
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - off);
  return S.dayKey(d);
}
function weekSessions() {
  const start = mondayKey();
  return S.sessionHistory(60).filter((h) => h && h.finishedAt && h.key >= start);
}
function weekVolume(p) {
  const done = {};
  for (const h of weekSessions()) {
    for (const ex of h.ex || []) {
      const g = exGroup(ex.name);
      if (!g) continue;
      done[g] = (done[g] || 0) + (ex.sets || []).filter((st) => st.done).length;
    }
  }
  const target = {};
  for (const dayId of Object.keys(p.days)) {
    for (const x of S.planFor(p.id, dayId, p.days[dayId].exercises)) {
      const g = exGroup(x.name);
      if (!g) continue;
      target[g] = (target[g] || 0) + (x.sets || 0);
    }
  }
  return Object.keys(target)
    .map((g) => ({ group: g, done: done[g] || 0, target: target[g] }))
    .sort((a, b) => a.done / a.target - b.done / b.target);
}
function weekStripHTML(p) {
  const wk = weekSessions();
  const today = dayIdFor();
  const days = Object.keys(p.days).map((id) => {
    const hit = wk.find((h) => h.dayId === id);
    return `<div class="wk-day${hit ? ' done' : ''}${id === today ? ' today' : ''}">
      <span class="wk-dot">${hit ? '✓' : ''}</span>
      <span class="wk-lab">${esc(p.days[id].label.split('·')[0].trim())}</span>
      ${id === today ? '<span class="wk-now">Today</span>' : ''}
    </div>`;
  }).join('');
  const done = Object.keys(p.days).filter((id) => wk.some((h) => h.dayId === id)).length;
  return `<div class="panel week-panel">
    <div class="week-head"><h2 class="ph2">This week</h2><span class="muted sm">${done} of ${Object.keys(p.days).length} sessions</span></div>
    <div class="week-strip">${days}</div>
  </div>`;
}
function volumeHTML(p) {
  const rows = weekVolume(p);
  if (!rows.length) return '';
  const bars = rows.map((r) => {
    const pct = Math.min(100, Math.round((r.done / r.target) * 100));
    const on = r.done >= r.target;
    return `<div class="vol-row">
      <div class="vol-top"><span>${esc(r.group)}</span><span class="${on ? 'muted' : 'vol-low'}">${r.done} / ${r.target} sets</span></div>
      <div class="vol-bar"><i class="${on ? 'on' : ''}" style="width:${pct}%"></i></div>
    </div>`;
  }).join('');
  const anyDone = rows.some((r) => r.done > 0);
  const behind = rows.filter((r) => r.done < r.target * 0.75).sort((a, b) => (a.done / a.target) - (b.done / b.target));
  const note = !anyDone
    ? 'New week — nothing logged yet. Targets are your full planned sets.'
    : behind.length
      ? `${behind.slice(0, 2).map((b) => b.group.toLowerCase()).join(' and ')} ${behind.length === 1 ? 'is' : 'are'} furthest behind — ${behind[0].target - behind[0].done} and ${(behind[1] || behind[0]).target - (behind[1] || behind[0]).done} sets short.`
      : 'Every muscle group is on target this week.';
  return `<div class="panel vol-panel">
    <div class="week-head"><h2 class="ph2">Weekly volume</h2><span class="muted sm">sets this week</span></div>
    ${bars}
    <p class="hint muted sm vol-note">${esc(note)}</p>
  </div>`;
}

/* ── home ── */
function homeHTML(p, s) {
  const dayId = dayIdFor();
  const stats = s ? sessionStats(s) : null;
  const finishedToday = s && s.finishedAt;
  const nxt = nextDayIdFor();
  const planDay = dayId || nxt.id;
  const plan = S.planFor(p.id, planDay, p.days[planDay].exercises);
  const totalSets = plan.reduce((a, x) => a + x.sets, 0);
  const mins = Math.max(20, Math.round((totalSets * 2.4) / 5) * 5);
  const lastVol = (() => {
    const last = S.sessionHistory(12).find((h) => h && h.finishedAt && h.dayId === planDay);
    return last ? sessionStats(last).vol : null;
  })();

  let today;
  if (finishedToday) {
    const sfTone = (n) => (n <= 3 ? 'low' : n >= 7 ? 'high' : 'mid');
    const sfHTML = Number.isInteger(s.feel) && !ui.editSfeel
      ? `<button class="feel-chip ${sfTone(s.feel)}" data-sfeel-open type="button" style="margin-top:10px"><span>Session feel</span><b>${s.feel}/10</b><span class="feel-edit muted">tap to change</span></button>`
      : `<div class="feel-card" style="margin-top:10px">
          <div class="feel-head"><span>How did that session feel?</span><span class="muted">1 bad · 10 great</span></div>
          <div class="feel-scale">${[1,2,3,4,5,6,7,8,9,10].map((n) => `<button class="feel-btn ${sfTone(n)}${s.feel === n ? ' on' : ''}" data-sfeel="${n}" type="button">${n}</button>`).join('')}</div>
        </div>`;
    today = `<div class="panel tcard done">
      <div class="tc-head"><span class="tc-day">Today ✓ ${esc(s.dayLabel)}</span></div>
      <div class="tc-stats"><span><b>${stats.sets}</b> sets</span><span><b>${stats.vol.toLocaleString()}</b> kg volume</span><span><b>${fmtDur(s.finishedAt - s.startedAt)}</b></span></div>
      <p class="muted sm">Logged &amp; saved. Great session — rest up.</p>
      ${sfHTML}
    </div>`;
  } else {
    const label = dayId ? p.days[dayId].label : `${p.days[nxt.id].label} (next up)`;
    const custom = S.planCustomised(p.id, planDay);
    const exList = plan.map((x, i) => `<button class="ex-li" data-ex-edit="${i}" data-day="${planDay}" type="button"><span class="ex-n">${i + 1}</span><span class="ex-name"><span class="ex-inline-ico" data-howto="${esc(x.name)}">${exIconHTML(x.name)}</span><span>${esc(x.name)}</span></span><span class="ex-sr">${x.sets} × ${esc(x.reps)}</span><span class="ex-rest">${fmtRest(x.rest)}</span><span class="ex-howto" data-howto="${esc(x.name)}" role="button" tabindex="0" aria-label="How to do ${esc(x.name)}">?</span><svg class="ex-edit-ico"><use href="#i-edit"/></svg></button>`).join('');
    today = `<div class="panel tcard hero">
      <div class="tc-head">
        <span class="tc-day">${dayId ? 'Today' : 'Rest day'} · ${esc(label)}</span>
        ${custom ? '<span class="tc-rest">edited</span>' : ''}
      </div>
      <div class="hero-meta">${plan.length} exercises · ${totalSets} sets · about ${mins} min</div>${lastVol ? `<div class="hero-last muted sm">Last time: ${lastVol.toLocaleString()} kg total</div>` : ''}
      ${s && !s.finishedAt
        ? `<button class="btn-primary wide hero-go" data-act="resume" type="button">Resume workout (${stats.sets}/${stats.total} sets)</button>`
        : `<button class="btn-primary wide hero-go" data-act="start" data-day="${dayId || nxt.id}" type="button">${dayId ? 'Start session' : 'Train anyway'}</button>`}
      <button class="link-btn hero-edit" data-act="toggleplan" type="button">${ui.showPlan ? 'Hide exercises' : 'Edit exercises'}</button>
      ${ui.showPlan ? `<div class="ex-list">${exList}</div>
        <button class="btn-ghost add-ex" data-ex-add="1" data-day="${planDay}" type="button">+ Add exercise</button>
        <div class="tc-note muted sm">Tap an exercise to swap it · rest shown on the right</div>` : ''}
    </div>`;
  }

  const favs = S.favExercises();
  const favHTML = `<div class="panel"><h2 class="ph2">My Exercises</h2>${favs.length
    ? favs.map((nm) => {
        const l = S.lastSetsFor(nm);
        return `<button class="favrow" data-fav-open="${esc(nm)}" type="button">
          <span class="fav-name">${esc(nm)}</span>
          <span class="fav-w">${l ? `${fmtN(l.bestW, 1)} kg` : '—'}</span>
          <span class="fav-when muted">${l ? esc(S.fmtDate(l.date)) : 'not logged yet'}</span>
          <svg class="hrow-chev"><use href="#i-chev"/></svg>
        </button>`;
      }).join('')
    : '<div class="fav-empty muted sm">Star any exercise with ☆ during a workout — your favourites live here with the weight you’re currently doing.</div>'}</div>`;
  const hist = S.sessionHistory(5).filter((h) => h && h.finishedAt);
  const histHTML = hist.length
    ? `<div class="panel"><h2 class="ph2">Recent workouts</h2>${hist.map((h) => {
        const st = sessionStats(h);
        const fl = Number.isInteger(h.feel) ? ` · ${h.feel}/10` : '';
        return `<div class="shrow"><span class="hr-date">${esc(S.fmtDate(h.key))}</span><span class="hr-day">${esc(h.dayLabel.split('·')[0].trim())}</span><span class="hr-st">${st.sets} sets · ${st.vol.toLocaleString()} kg${fl}</span></div>`;
      }).join('')}</div>`
    : '';
  const progCount = Object.keys(p.days || {}).length;
  const progKind = p.custom ? 'Custom program' : 'Active program';
  const progBanner = `<button class="prog-banner" data-act="chgprog" type="button">
    <div class="prog-banner-l">
      <span class="prog-banner-eyebrow">${progKind}</span>
      <span class="prog-banner-name">${esc(p.name)}</span>
      <span class="prog-banner-sub">${progCount} days/wk · Switch or create custom</span>
    </div>
    <span class="prog-banner-cta">Change <svg class="prog-banner-chev"><use href="#i-chev"/></svg></span>
  </button>`;
  return `<div class="page-head train-head"><h1>Train</h1><button class="prog-head-btn" data-act="progress" type="button">Progress <svg class="prog-banner-chev"><use href="#i-chev"/></svg></button></div>
    ${progBanner}
    ${ui.justFinished ? '<div class="finish-banner">Workout saved — 💪</div>' : ''}
    ${today}${weekStripHTML(p)}${volumeHTML(p)}${favHTML}${histHTML}`;
}

/* ── progress (charts) ── */
function shortDate(k) {
  return `${Number(k.slice(8))}/${Number(k.slice(5, 7))}`;
}
function finishedSessions() {
  return S.sessionHistory(90).filter((h) => h && h.finishedAt);
}
function exNamesNewestFirst(fin) {
  const seen = [];
  for (const h of fin) for (const ex of h.ex || []) {
    if (!seen.includes(ex.name) && ex.sets?.some((st) => st.done)) seen.push(ex.name);
  }
  return seen;
}
function exSeries(name, finAsc) {
  const pts = [];
  for (const h of finAsc) {
    const ex = (h.ex || []).find((e2) => e2.name === name);
    if (!ex) continue;
    const done = ex.sets.filter((st) => st.done);
    if (!done.length) continue;
    const top = done.reduce((a, b) => ((b.w || 0) > (a.w || 0) ? b : a), done[0]);
    pts.push({ key: h.key, label: shortDate(h.key), value: top.w });
  }
  return pts;
}

function progressHTML(p) {
  const fin = finishedSessions();
  const asc = fin.slice().reverse();
  const TAB_META = { volume: 'Volume', muscles: 'Muscles', strength: 'Strength', weight: 'Body', bests: 'Bests' };
  const tabs = ['volume', 'muscles', 'strength', 'weight', 'bests']
    .map((id) => `<button class="chip${ui.progTab === id ? ' sel' : ''}" data-tab="${id}" type="button">${TAB_META[id]}</button>`)
    .join('');

  let body = '';
  if (ui.progTab === 'volume') {
    const vols = asc.slice(-12).map((h) => ({ key: h.key, label: shortDate(h.key), value: sessionStats(h).vol }));
    const totalVol = asc.reduce((a, h) => a + sessionStats(h).vol, 0);
    const best = asc.reduce((a, h) => Math.max(a, sessionStats(h).vol), 0);
    body = fin.length
      ? `<div class="prog-stats">
          <div><b>${fin.length}</b><span>workouts</span></div>
          <div><b>${fmtN(totalVol)}</b><span>kg lifted</span></div>
          <div><b>${fmtN(best)}</b><span>best session</span></div>
        </div>
        <div class="panel chart-panel"><canvas id="prog-volume" class="prog-canvas" height="130"></canvas>
        <div class="chart-legend"><span class="muted">Volume per workout (kg × reps)</span><span class="muted">last ${vols.length}</span></div></div>`
      : `<div class="panel"><div class="empty-state">Finish a workout and your volume trend appears here.</div></div>`;
  } else if (ui.progTab === 'strength') {
    const names = exNamesNewestFirst(fin);
    if (ui.progEx && !names.includes(ui.progEx)) ui.progEx = null;
    const sel = ui.progEx || names[0] || null;
    const pts = sel ? exSeries(sel, asc) : [];
    if (!names.length) {
      body = `<div class="panel"><div class="empty-state">Finish workouts to unlock strength trends.</div></div>`;
    } else {
      const chips = names.slice(0, 12)
        .map((nm) => `<button class="chip${nm === sel ? ' sel' : ''}" data-ex-pick="${esc(nm)}" type="button">${esc(nm)}</button>`)
        .join('');
      const first = pts[0], last = pts[pts.length - 1];
      const d = pts.length > 1 ? Math.round((last.value - first.value) * 10) / 10 : 0;
      body = `<div class="chip-row scroll" id="prog-ex">${chips}</div>
        <div class="prog-hero"><div class="prog-big"><span id="prog-str-val">${last ? fmtN(last.value, 1) : '—'}</span><span class="unit">kg</span></div>
        <div class="prog-delta ${d >= 0 ? 'up' : 'down'}" id="prog-str-delta">${pts.length > 1 ? `${d >= 0 ? '+' : ''}${d} kg since ${S.fmtDate(first.key)}` : 'First logged session'}</div>
        <button class="star-btn${S.isFavEx(sel) ? ' on' : ''}" data-act="fav" data-ex="${esc(sel)}" type="button" aria-label="Favourite ${esc(sel)}"><svg><use href="#i-star"/></svg></button></div>
        <div class="panel chart-panel"><canvas id="prog-strength" class="prog-canvas" height="150"></canvas>
        <div class="chart-legend"><span class="muted" id="prog-ex-name">${esc(sel)} · heaviest set each session</span><span class="muted">${pts.length} session${pts.length === 1 ? '' : 's'}</span></div></div>`;
    }
  } else if (ui.progTab === 'bests') {
    const rows = bestsRows();
    body = rows
      ? `<div class="panel"><h2 class="ph2">Personal bests</h2>${rows}</div>
        <p class="muted sm" style="padding:2px 6px 0">Best set per lift from your logged workouts — ✦ = set in the last 14 days. Tap one for its trend.</p>`
      : `<div class="panel"><div class="empty-state">Log some sets and your bests land here.</div></div>`;
  } else if (ui.progTab === 'muscles') {
    body = musclesHTML();
  } else {
    const series = S.weightSeries();
    const latest = series.length ? series[series.length - 1] : null;
    const cutoff = S.dayKey(new Date(Date.now() - 30 * 864e5));
    const win = series.filter((w) => w.key >= cutoff);
    const d = win.length > 1 ? Math.round((win[win.length - 1].kg - win[0].kg) * 10) / 10 : null;
    body = latest
      ? `<div class="prog-hero"><div class="prog-big"><span id="prog-latest-v">${fmtN(latest.kg, 1)}</span><span class="unit">kg</span></div>
        <div class="prog-delta ${d === null || d <= 0 ? 'down' : 'up'}" id="prog-wt-delta">${d === null ? `logged ${S.fmtDate(latest.key)}` : `${d >= 0 ? '+' : ''}${d} kg in 30 days`}</div></div>
        <div class="panel chart-panel"><canvas id="prog-weight" class="prog-canvas" height="150"></canvas>
        <div class="chart-legend"><span class="muted">Your weigh-ins</span><span class="muted">tap the weight chip on Today to log</span></div></div>
        ${waterHTML()}${feelHTML()}${measHTML()}${photoPanelHTML()}`
      : `<div class="panel"><div class="empty-state">No weigh-ins yet.<br>Tap the weight chip on the Today screen to log one.</div></div>
        ${waterHTML()}${feelHTML()}${measHTML()}${photoPanelHTML()}`;
  }
  return `<div class="page-head"><h1>Progress</h1><p class="muted">${esc(p.name)}</p></div>
    <button class="link-btn" data-act="back" type="button">← Back</button>
    <div class="chip-row seg scroll" id="prog-tabs" style="margin-top:10px">${tabs}</div>
    ${body}`;
}

function bestsRows() {
  const fin = finishedSessions();
  const agg = {};
  for (const h of fin) for (const ex of h.ex || []) {
    for (const st of ex.sets || []) {
      if (!st.done || !st.w || !st.r) continue;
      const e1 = st.w * (1 + st.r / 30);
      const cur = agg[ex.name] || (agg[ex.name] = { name: ex.name, best: null, last: h.key });
      if (h.key > cur.last) cur.last = h.key;
      if (!cur.best || e1 > cur.best.e1) cur.best = { w: st.w, r: st.r, e1, key: h.key };
    }
  }
  const recent = S.dayKey(new Date(Date.now() - 14 * 864e5));
  return Object.values(agg)
    .sort((a, b) => (a.last < b.last ? 1 : -1))
    .map((x) => `<button class="favrow" data-fav-open="${esc(x.name)}" type="button">
      <span class="fav-name">${esc(x.name)}</span>${x.best.key >= recent ? '<span class="pr-badge">✦</span>' : ''}
      <span class="fav-w">${fmtN(x.best.w, 1)} × ${x.best.r}</span>
      <span class="fav-when muted">${esc(S.fmtDate(x.best.key))}</span>
      <svg class="hrow-chev"><use href="#i-chev"/></svg>
    </button>`)
    .join('');
}

function drawProgress() {
  const fin = finishedSessions();
  const asc = fin.slice().reverse();
  if (ui.progTab === 'volume') {
    const c = document.getElementById('prog-volume');
    if (!c) return;
    const vols = asc.slice(-12).map((h) => ({ label: shortDate(h.key), value: sessionStats(h).vol }));
    const bestIdx = vols.reduce((bi, v, i) => (v.value > vols[bi].value ? i : bi), 0);
    CH.bars(c, { data: vols, cssH: 130, labelEvery: 2, highlight: bestIdx, padB: 16, padT: 12 });
  } else if (ui.progTab === 'strength') {
    const c = document.getElementById('prog-strength');
    if (!c) return;
    const names = exNamesNewestFirst(fin);
    const sel = ui.progEx || names[0] || null;
    CH.line(c, { data: sel ? exSeries(sel, asc) : [], cssH: 150, unit: 'kg', minPad: 5 });
  } else if (ui.progTab === 'weight') {
    renderPhotoStrip();
    const c = document.getElementById('prog-weight');
    if (!c) return;
    CH.line(c, { data: S.weightSeries().slice(-60).map((w) => ({ label: shortDate(w.key), value: w.kg })), cssH: 150, unit: 'kg', minPad: 0.5 });
  }
}

/* ── active session: one exercise, one button ── */
function sessionHTML(p, s) {
  const stats = sessionStats(s);
  const exDone = (ex) => ex.sets.every((st) => st.done);
  const firstOpen = s.ex.findIndex((ex) => !exDone(ex));
  const curEi = firstOpen < 0 ? s.ex.length - 1 : firstOpen;
  const curEx = s.ex[curEi];
  const curSi = curEx ? Math.max(0, curEx.sets.findIndex((st) => !st.done)) : 0;
  const curSet = curEx && curEx.sets[curSi];
  const lbl = curEx ? S.lastSetsFor(curEx.name) : null;
  const tgt = curEx ? S.nextTarget(curEx.name, curEx.reps) : null;
  const wVal = curSet && !curSet.done ? (curSet.w ?? tgt?.w ?? lbl?.lastW ?? '') : '';
  const rVal = curSet && !curSet.done ? (curSet.r ?? tgt?.r ?? curEx.reps.split('-')[0]) : '';
  const allDone = stats.sets === stats.total;

  const focus = !curEx || allDone ? '' : `
    <div class="focus-card" data-ex="${curEi}" data-set="${curSi}">
      <div class="fc-top"><span class="fc-eyebrow">Set ${curSi + 1} of ${curEx.sets.length}</span>
        <button class="star-btn${S.isFavEx(curEx.name) ? ' on' : ''}" data-act="fav" data-ex="${esc(curEx.name)}" type="button" aria-label="Favourite ${esc(curEx.name)}"><svg><use href="#i-star"/></svg></button></div>
      <div class="fc-name">${exIconHTML(curEx.name, 'fc-ico')}<span>${esc(curEx.name)}</span></div>
      <div class="fc-sub">Target ${esc(curEx.reps)} reps${tgt && tgt.from ? ` · last ${fmtN(tgt.from.w, 1)} kg × ${tgt.from.rep}` : lbl ? ` · last ${fmtN(lbl.lastW, 1)} kg × ${lbl.lastR}` : ''}</div>
      <button class="link-btn fc-howto" data-howto="${esc(curEx.name)}" type="button">How to do it</button>
      <div class="fc-step">
        <button class="fc-btn" data-step="w-" type="button" aria-label="Less weight">−</button>
        <label class="fc-val"><input data-k="w" type="number" inputmode="decimal" step="0.5" min="0" value="${wVal}" placeholder="kg"><span>kg</span></label>
        <button class="fc-btn" data-step="w+" type="button" aria-label="More weight">+</button>
      </div>
      <div class="fc-step">
        <button class="fc-btn" data-step="r-" type="button" aria-label="Fewer reps">−</button>
        <label class="fc-val"><input data-k="r" type="number" inputmode="numeric" step="1" min="0" value="${rVal}" placeholder="reps"><span>reps</span></label>
        <button class="fc-btn" data-step="r+" type="button" aria-label="More reps">+</button>
      </div>
      <button class="btn-primary wide fc-log" data-act="log" type="button">✓&nbsp; Log set</button>
      <div class="fc-hint muted sm">Rest ${fmtRest(curEx.rest)} auto-starts after you log · tap a set below to edit it</div>
    </div>`;

  const rows = s.ex.map((ex, ei) => {
    const done = exDone(ex);
    const isCur = ei === curEi && !allDone;
    if (isCur) return '';
    const open = ui.openEx === ei;
    if (!open) {
      const best = ex.sets.filter((st) => st.done && st.w).reduce((a, b) => (!a || b.w > a.w ? b : a), null);
      return `<button class="ex-collapsed${done ? ' done' : ''}" data-open="${ei}" type="button">
        <span class="ec-mark">${done ? '✓' : '○'}</span>
        <span class="ec-icon">${exIconHTML(ex.name)}</span>
        <span class="ec-name">${esc(ex.name)}</span>
        <span class="ec-meta">${ex.sets.filter((st) => st.done).length}/${ex.sets.length} sets${best ? ` · ${fmtN(best.w, 1)} kg` : ''}</span>
        <svg class="hrow-chev"><use href="#i-chev"/></svg>
      </button>`;
    }
    const setRows = ex.sets.map((st, si) => {
      const isCur2 = !st.done && ex.sets.slice(0, si).every((x) => x.done);
      // per-exercise last-weight hint — the old shared `lbl` showed the
      // CURRENT exercise's history on every expanded exercise's placeholder
      const exLbl = S.lastSetsFor(ex.name);
      return `<div class="setrow${st.done ? ' done' : ''}${isCur2 ? ' cur' : ''}" data-ex="${ei}" data-set="${si}">
        <span class="sr-n">${si + 1}</span>
        <span class="sr-target">${esc(String(ex.reps))}</span>
        <input class="sr-in" data-k="w" type="number" inputmode="decimal" step="0.5" min="0" placeholder="${st.done ? '' : (exLbl?.lastW ?? 'kg')}" value="${st.done ? st.w : (st.w ?? '')}" ${st.done ? 'disabled' : ''}>
        <input class="sr-in" data-k="r" type="number" inputmode="numeric" step="1" min="0" placeholder="${st.done ? '' : ex.reps.split('-')[0]}" value="${st.done ? st.r : (st.r ?? '')}" ${st.done ? 'disabled' : ''}>
        <button class="sr-go${st.done ? ' on' : ''}" data-act="${st.done ? 'unlog' : 'log'}" type="button" aria-label="log set">✓</button>
      </div>`;
    }).join('');
    return `<div class="panel excard${done ? ' done' : ''}">
      <div class="ex-head">
        <div><span class="ex-title">${exIconHTML(ex.name)}<span>${esc(ex.name)}</span></span>
          <span class="ex-sub">${ex.sets.length} × ${esc(ex.reps)} · rest ${fmtRest(ex.rest)}</span></div>
        <span class="ex-head-r">${done ? '<span class="ex-done-chip">Done ✓</span>' : ''}
          <button class="ex-swap" data-act="exs" data-ex="${ei}" type="button" aria-label="Change ${esc(ex.name)}"><svg><use href="#i-edit"/></svg></button>
          <button class="link-btn" data-open="${ei}" type="button">Collapse</button></span>
      </div>
      <div class="setrow head"><span class="sr-n">Set</span><span class="sr-target">Target</span><span class="sr-in-head">kg</span><span class="sr-in-head">reps</span><span></span></div>
      ${setRows}
    </div>`;
  }).join('');

  return `<div class="sess-head">
      <div><div class="sh-title">${esc(s.dayLabel)}</div><div class="sh-sub muted">Started ${new Date(s.startedAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })} · <span id="sess-elapsed">${fmtDur(Date.now() - s.startedAt)}</span></div></div>
      <div class="sh-actions">
        <button class="btn-ghost" data-act="discard" type="button">Discard</button>
        <button class="btn-primary sm" data-act="finish" type="button">${allDone ? 'Finish ✓' : 'Finish'}</button>
      </div>
    </div>
    <div class="sess-prog"><div class="sp-bar"><i style="width:${stats.total ? Math.round((stats.sets / stats.total) * 100) : 0}%"></i></div><span class="sp-txt">${stats.sets} / ${stats.total} sets · ${stats.vol.toLocaleString()} kg</span>
      <button class="link-btn sp-plates" data-act="plates" type="button">Plates</button></div>
    ${focus}
    <div class="ex-stack">${rows}</div>`;
}

/* ── interactions ── */
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-sfeel-open]')) { ui.editSfeel = true; renderTrain(); return; }
  const sfeel = t.closest('[data-sfeel]');
  if (sfeel) {
    const s = todaySession();
    if (s) {
      const n = +sfeel.dataset.sfeel;
      s.feel = n;
      S.putSession(K(), s);
      ui.editSfeel = false;
      vib(8);
      toastT(`Session feel saved: ${n}/10`);
      renderTrain();
    }
    return;
  }
  const delProg = t.closest('[data-delprog]');
  if (delProg) {
    const id = delProg.dataset.delprog;
    const all = { ...customPrograms() };
    const nm = all[id]?.name || 'Custom program';
    delete all[id];
    S.setSetting('customPrograms', all);
    if (S.getSetting('programId') === id) S.setSetting('programId', 'muscle');
    toastT(`${nm} deleted`);
    renderTrain();
    return;
  }
  const pick = t.closest('[data-pick]');
  if (pick) { pickProgram(pick.dataset.pick); return; }
  const howto = t.closest('[data-howto]');
  if (howto) { openHowTo(howto.dataset.howto); return; }
  const exEdit = t.closest('[data-ex-edit]');
  if (exEdit) { openExSheet('swap', +exEdit.dataset.exEdit, exEdit.dataset.day); return; }
  const exAdd = t.closest('[data-ex-add]');
  if (exAdd) { openExSheet('add', null, exAdd.dataset.day); return; }
  if (ui.mode === 'progress') {
    const tab = t.closest('[data-tab]');
    if (tab) { ui.progTab = tab.dataset.tab; renderTrain(); return; }
    const exChip = t.closest('[data-ex-pick]');
    if (exChip) { ui.progEx = exChip.dataset.exPick; renderTrain(); return; }
  }
  const frow = t.closest('[data-fav-open]');
  if (frow) { ui.mode = 'progress'; ui.progTab = 'strength'; ui.progEx = frow.dataset.favOpen; renderTrain(); return; }
  const favBtn = t.closest('[data-act="fav"]');
  if (favBtn) {
    const on = S.toggleFavEx(favBtn.dataset.ex);
    toastT(on ? `★ ${favBtn.dataset.ex} added to My Exercises` : `${favBtn.dataset.ex} removed from favourites`);
    renderTrain();
    return;
  }
  const act = t.closest('[data-act]');
  if (act) {
    const a = act.dataset.act;
    if (a === 'start' || a === 'resume') { startSession(act.dataset.day || (todaySession()?.dayId) || dayIdFor()); return; }
    if (a === 'finish') { finishSession(); return; }
    if (a === 'discard') { discardSession(act); return; }
    if (a === 'chgprog') { ui.mode = 'picker'; renderTrain(); return; }
    if (a === 'newprog') { openNewProgramModal(); return; }
    if (a === 'back') { ui.mode = 'auto'; renderTrain(); return; }
    if (a === 'exs') {
      const s0 = todaySession();
      const ei0 = +act.dataset.ex;
      if (s0 && s0.ex[ei0] && s0.ex[ei0].sets.some((st) => st.done)) { toastT(`Unlog the sets first — they stay with ${s0.ex[ei0].name}`); return; }
      openExSheet('swap', ei0, (s0 && !s0.finishedAt ? s0.dayId : dayIdFor()) || dayIdFor());
      return;
    }
    if (a === 'progress') { ui.mode = 'progress'; renderTrain(); return; }
    if (a === 'toggleplan') { ui.showPlan = !ui.showPlan; renderTrain(); return; }
    if (a === 'plates') { plateModal(); return; }
    if (a === 'meas') { measureModal(); return; }
    if (a === 'wadd') { S.addWater(Number(act.dataset.wadd)); renderTrain(); vib(6); return; }
    if (a === 'wu') { const s2 = todaySession(); if (s2) { const ex2 = s2.ex[+act.dataset.ex]; ex2.wuOpen = !ex2.wuOpen; S.putSession(K(), s2); renderTrain(); } return; }
    if (a === 'wutick') { const s3 = todaySession(); if (s3) { const ex3 = s3.ex[+act.dataset.ex]; ex3.wu = ex3.wu || []; const wi = +act.dataset.wi; ex3.wu[wi] = !ex3.wu[wi]; S.putSession(K(), s3); renderTrain(); } return; }
    if (a === 'log') { const host = act.closest('[data-ex]'); if (host) logSet(+host.dataset.ex, +host.dataset.set, host); return; }
    if (a === 'unlog') { const row = act.closest('.setrow'); unlogSet(+row.dataset.ex, +row.dataset.set); return; }
  }
  if (t.closest('#rb-add')) { addThirty(); return; }
  if (t.closest('#rb-skip')) { skipTimer(); return; }
  const step = t.closest('[data-step]');
  if (step) {
    const card = step.closest('.focus-card');
    const kind = step.dataset.step;
    const inp = card?.querySelector(`[data-k="${kind[0]}"]`);
    if (inp) {
      const cur = parseFloat(inp.value) || 0;
      const delta = kind[0] === 'w' ? 2.5 : 1;
      const next2 = Math.max(0, kind.endsWith('+') ? cur + delta : cur - delta);
      inp.value = kind[0] === 'w' ? (Math.round(next2 * 10) / 10) : Math.round(next2);
      vib(4);
    }
    return;
  }
  const openRow = t.closest('[data-open]');
  if (openRow) { const i = +openRow.dataset.open; ui.openEx = ui.openEx === i ? null : i; renderTrain(); return; }
  const bar = t.closest('#restbar');
  if (bar && bar.classList.contains('go')) dismissTimer();
});

/* small local toast + flash (app.js has its own; this module stays self-contained) */
function toastT(msg) {
  let el = document.getElementById('train-toast');
  if (!el) { el = document.createElement('div'); el.id = 'train-toast'; document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('show');
  clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 2600);
}
function flashRow(row) {
  row.classList.add('flash'); vib(20);
  setTimeout(() => row.classList.remove('flash'), 700);
}

/* ── boot ── */
export function trainBoot() {
  const root = document.getElementById('train-root');
  if (!root) return;
  document.querySelector('.tab[data-view="train"]')?.addEventListener('click', () => renderTrain());
  startTicker();
  if (new URLSearchParams(location.search).get('demo') === '1') seedDemoTrain();
  renderTrain();
}

function seedDemoTrain() {
  if (!S.getSetting('programId')) S.setSetting('programId', 'muscle');
  if (!S.getSession(K())) {
    const p = PROGRAMS.muscle;
    const s = buildSession(p, 'upperA');
    s.startedAt = Date.now() - 32 * 60000;
    s.ex[0].sets[0] = { w: 70, r: 10, done: true, ts: Date.now() - 25 * 60000 };
    s.ex[0].sets[1] = { w: 72.5, r: 9, done: true, ts: Date.now() - 19 * 60000 };
    s.ex[0].sets[2] = { w: 75, r: 8, done: true, ts: Date.now() - 13 * 60000 };
    s.ex[0].sets[3] = { w: 77.5, r: 8, done: true, ts: Date.now() - 9 * 60000 };
    s.ex[1].sets[0] = { w: 55, r: 10, done: true, ts: Date.now() - 6 * 60000 };
    s.timer = { endAt: Date.now() + 71 * 1000, total: 90, kind: 'set', fired: false, label: 'Set 2/4 · Lat Pulldown', sub: 'Rest 1:30 — next set when it hits zero', goLabel: 'GO — Set 2/4 · Lat Pulldown', goSub: 'Tap to dismiss' };
    S.putSession(K(), s);
  }
  seedDemoTrainHistory();
}

function seedDemoTrainHistory() {
  if (S.sessionHistory(90).some((h) => h.finishedAt)) return;
  const p = PROGRAMS.muscle;
  const DAYID = { 1: 'upperA', 2: 'lowerA', 4: 'upperB', 5: 'lowerB' };
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  for (let back = 56; back >= 1; back--) {
    const d = new Date(start.getTime() - back * 864e5);
    const dayId = DAYID[d.getDay()];
    if (!dayId) continue;
    const key = S.dayKey(d);
    if (S.getSession(key)) continue;
    const week = Math.floor((56 - back) / 7);
    const def = p.days[dayId];
    const base0 = dayId === 'lowerA' || dayId === 'lowerB' ? 70 : 55;
    const ex = def.exercises.map((x, i) => {
      const w = Math.round((base0 + i * 12 + week * 2.5) * 2) / 2;
      const r0 = parseInt((/(\d+)/.exec(String(x.reps)) || [])[1] || '10', 10);
      return {
        name: x.name, reps: x.reps, rest: x.rest,
        sets: Array.from({ length: x.sets }, (_, si) => ({
          w: Math.max(2.5, Math.round((w - si * 2.5) * 2) / 2),
          r: Math.max(3, r0 - si),
          done: true,
          ts: d.getTime() + 18 * 3600e3 + (i * 8 + si * 2) * 60e3,
        })),
      };
    });
    S.putSession(key, {
      programId: p.id, programName: p.name, dayId, dayLabel: def.label,
      startedAt: d.getTime() + 18 * 3600e3,
      finishedAt: d.getTime() + 18 * 3600e3 + 58 * 60e3,
      timer: null,
      ex,
    });
  }
}

window.addEventListener('fuel:refresh-train', () => { ui.mode = 'auto'; renderTrain(); });

/* QA hook */
window.__fuelTrain = {
  ff(sec) {
    const s = todaySession();
    if (s?.timer && !s.timer.fired) { s.timer.endAt -= sec * 1000; S.putSession(K(), s); onTick(); }
  },
  state() { return { ui: ui.mode, session: todaySession()?.finishedAt ? 'finished' : todaySession() ? 'active' : 'none' }; },
  render() { renderTrain(); },
  setTab(t) { ui.mode = 'progress'; ui.progTab = t; renderTrain(); },
};


/* ══════════ your version of a program day: swap · add · reorder · remove ══════════ */
function blankSets(n) { return Array.from({ length: n }, () => ({ w: null, r: null, done: false, ts: null })); }

/* exercises he has actually logged before (with a completed set), most recent first */
function yourExNames(exclude) {
  const seen = new Set(exclude.map((n) => String(n).toLowerCase()));
  const out = [];
  for (const h of S.sessionHistory(80)) {
    for (const ex of (h.ex || [])) {
      const k = String(ex.name || '').toLowerCase();
      if (!k || seen.has(k)) continue;
      if (!(ex.sets || []).some((st) => st.done)) continue;
      seen.add(k); out.push(ex.name);
    }
  }
  return out.slice(0, 12);
}

function openExSheet(mode, ei, dayId) {
  const p = program();
  if (!p || !dayId || !p.days[dayId]) return;
  const base = p.days[dayId].exercises;
  const plan = S.planFor(p.id, dayId, base);
  const editing = mode === 'swap' && ei != null && !!plan[ei];
  if (mode === 'swap' && !editing) return;
  const cur = editing ? plan[ei] : null;
  const group = cur ? exGroup(cur.name) : null;
  const inPlan = plan.map((x) => x.name);

  const GROUPS = ['All', ...new Set(EX_LIB.map((x) => x.group))];
  let activeGroup = 'All';

  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.id = 'ex-sheet';
  back.innerHTML = `<div class="modal">
    <div class="modal-head"><button class="icon-btn" data-xclose type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button><div class="modal-title">${editing ? 'Edit exercise' : 'Add exercise'}</div></div>
    ${cur ? `<div class="ex-sheet-cur">
      <div><b>${esc(cur.name)}</b><span class="muted sm" id="ex-cur-meta">${cur.sets} × ${esc(cur.reps)} · rest ${fmtRest(cur.rest)}</span></div>
      <div class="ex-sets-row">
        <span class="muted sm">Sets</span>
        <button class="ex-sets-btn" data-xsets="-1" type="button" aria-label="Fewer sets">−</button>
        <b id="ex-sets-val">${cur.sets}</b>
        <button class="ex-sets-btn" data-xsets="1" type="button" aria-label="More sets">+</button>
      </div>
    </div>` : ''}
    <div class="field"><input id="ex-q" placeholder="Search ${EX_LIB.length} exercises, or type your own" autocomplete="off"></div>
    <div class="ex-grp-bar" id="ex-grp-bar">${GROUPS.map((g) => `<button class="ex-grp-pill${g === activeGroup ? ' on' : ''}" data-xgrp="${esc(g)}" type="button">${esc(g)}</button>`).join('')}</div>
    <div id="ex-results"></div>
    ${editing ? `<div class="ex-sheet-foot">
      <button class="btn-ghost" data-xmove="-1" type="button">↑ Move up</button>
      <button class="btn-ghost" data-xmove="1" type="button">↓ Move down</button>
      <button class="btn-ghost" data-xremove type="button">Remove</button>
      ${S.planCustomised(p.id, dayId) ? '<button class="btn-ghost" data-xreset type="button">Reset this day</button>' : ''}
    </div>` : ''}
  </div>`;
  document.body.appendChild(back);
  const input = back.querySelector('#ex-q');
  const results = back.querySelector('#ex-results');
  let rows = [];
  const live = () => { const s = todaySession(); return s && !s.finishedAt && s.dayId === dayId ? s : null; };
  const close = () => back.remove();

  const rowHTML = (it, extra) => `<button class="food-row" data-xpick="${rows.length}" type="button">
      <span class="food-thumb ex-thumb">${exIconHTML(it.name)}</span>
      <div class="food-main"><div class="food-name">${esc(it.name)}</div><div class="food-brand">${esc(extra || '')}</div></div>
    </button>`;
  const sect = (label, items, extra) => {
    if (!items.length) return '';
    let html = `<div class="food-sec">${label}</div>`;
    for (const it of items) { html += rowHTML(it, extra(it)); rows.push(it); }
    return html;
  };

  const paint = (q = '') => {
    rows = [];
    const t = q.toLowerCase().trim();
    const lib = EX_LIB.filter((x) => !inPlan.some((n) => n.toLowerCase() === x.name.toLowerCase())
      && (activeGroup === 'All' || x.group === activeGroup)
      && (!t || x.name.toLowerCase().includes(t) || String(x.group).toLowerCase().includes(t)));
    const mine = yourExNames(inPlan).filter((n) => !t || n.toLowerCase().includes(t)).map((n) => ({ name: n }));
    let html = '';
    if (t) {
      html += sect('Matching exercises', lib, (it) => `${it.group} · ${it.sets} × ${it.reps}`);
      html += sect('Your exercises', mine, () => 'logged before');
      const exact = [...lib.map((x) => x.name.toLowerCase()), ...mine.map((m) => m.name.toLowerCase())].includes(t);
      if (!exact && q.trim()) {
        html = `<button class="food-row" data-xcustom type="button"><span class="food-thumb ph"><svg><use href="#i-plus"/></svg></span><div class="food-main"><div class="food-name">Use “${esc(q.trim())}”</div><div class="food-brand">your own exercise name</div></div></button>` + html;
      }
    } else {
      html += sect(group ? `Same muscle group · ${esc(group)}` : 'Same muscle group', lib.filter((x) => x.group === group), (it) => `${it.sets} × ${it.reps} · rest ${fmtRest(it.rest)}`);
      html += sect('Your exercises', mine, () => 'logged before');
      html += sect('All exercises', lib.filter((x) => x.group !== group), (it) => `${it.group} · ${it.sets} × ${it.reps}`);
    }
    results.innerHTML = html || '<div class="empty-state">No matches — type a name to add your own.</div>';
  };
  paint();

  const choose = (it) => {
    const list = S.planFor(p.id, dayId, base);
    const s = live();
    if (editing) {
      const old = list[ei] || cur;
      const nx = { name: it.name, sets: old.sets, reps: old.reps, rest: old.rest }; // keeps his scheme
      list[ei] = nx;
      S.setPlan(p.id, dayId, list);
      if (s && s.ex[ei] && !s.ex[ei].sets.some((st) => st.done)) {
        s.ex[ei].name = nx.name; s.ex[ei].reps = nx.reps; s.ex[ei].rest = nx.rest;
        S.putSession(K(), s);
      }
      toastT(`${old.name} → ${it.name}`);
    } else {
      const meta = exMeta(it.name) || {};
      const nx = { name: it.name, sets: meta.sets || 3, reps: meta.reps || '10', rest: meta.rest ?? 60 };
      list.push(nx);
      S.setPlan(p.id, dayId, list);
      if (s) { s.ex.push({ name: nx.name, reps: nx.reps, rest: nx.rest, sets: blankSets(nx.sets) }); S.putSession(K(), s); }
      toastT(`${nx.name} added`); 
    }
    close(); renderTrain();
  };

  const move = (delta) => {
    const j = ei + delta;
    const list = S.planFor(p.id, dayId, base);
    if (j < 0 || j >= list.length) { toastT(delta < 0 ? 'Already first' : 'Already last'); return; }
    [list[ei], list[j]] = [list[j], list[ei]];
    S.setPlan(p.id, dayId, list);
    const s = live();
    if (s && s.ex[ei] && s.ex[j] && !s.ex.some((x) => x.sets.some((st) => st.done))) {
      [s.ex[ei], s.ex[j]] = [s.ex[j], s.ex[ei]];
      S.putSession(K(), s);
    }
    toastT(delta < 0 ? 'Moved up' : 'Moved down');
    close(); renderTrain();
  };

  const remove = () => {
    const list = S.planFor(p.id, dayId, base);
    if (list.length <= 1) { toastT('A day needs at least one exercise'); return; }
    const s = live();
    if (s && s.ex[ei] && s.ex[ei].sets.some((st) => st.done)) { toastT(`Unlog the sets first — they stay with ${cur.name}`); return; }
    const nm = list[ei].name;
    list.splice(ei, 1);
    S.setPlan(p.id, dayId, list);
    if (s && s.ex[ei]) { s.ex.splice(ei, 1); S.putSession(K(), s); }
    toastT(`${nm} removed`);
    close(); renderTrain();
  };

  const resetDay = () => {
    S.resetPlan(p.id, dayId);
    toastT(live() ? 'Default restored — this workout keeps what you started with' : 'Program default restored');
    close(); renderTrain();
  };

  const changeSets = (delta) => {
    const list = S.planFor(p.id, dayId, base);
    if (!list[ei]) return;
    const next = Math.max(1, Math.min(10, (list[ei].sets || 3) + delta));
    if (next === list[ei].sets) return;
    list[ei] = { ...list[ei], sets: next };
    S.setPlan(p.id, dayId, list);
    const s = live();
    if (s && s.ex[ei]) {
      const sets = s.ex[ei].sets;
      // blank sets use the established shape {w,r,done,ts} — {kg,reps} keys
      // left half-shaped sets with undefined w/r and a missing ts in the log
      while (sets.length < next) sets.push({ w: null, r: null, done: false, ts: null });
      while (sets.length > next && !sets[sets.length - 1].done) sets.pop();
      S.putSession(K(), s);
    }
    const vEl = back.querySelector('#ex-sets-val');
    const mEl = back.querySelector('#ex-cur-meta');
    if (vEl) vEl.textContent = String(next);
    if (mEl) mEl.textContent = `${next} × ${list[ei].reps} · rest ${fmtRest(list[ei].rest)}`;
    renderTrain();
  };

  back.addEventListener('click', (e) => {
    if (e.target === back || e.target.closest('[data-xclose]')) { close(); return; }
    const grp = e.target.closest('[data-xgrp]');
    if (grp) {
      activeGroup = grp.dataset.xgrp;
      back.querySelectorAll('[data-xgrp]').forEach((b) => b.classList.toggle('on', b.dataset.xgrp === activeGroup));
      paint(input.value);
      return;
    }
    const sb = e.target.closest('[data-xsets]');
    if (sb) { changeSets(+sb.dataset.xsets); return; }
    const pk = e.target.closest('[data-xpick]');
    if (pk) { const it = rows[+pk.dataset.xpick]; if (it) choose(it); return; }
    if (e.target.closest('[data-xcustom]')) { const q = input.value.trim(); if (q) choose({ name: q }); return; }
    const mv = e.target.closest('[data-xmove]');
    if (mv) { move(+mv.dataset.xmove); return; }
    if (e.target.closest('[data-xremove]')) { remove(); return; }
    if (e.target.closest('[data-xreset]')) { resetDay(); return; }
  });
  input.addEventListener('input', () => paint(input.value));
  setTimeout(() => input.focus(), 120);
}


/* ══════════ weekly sets per muscle + deload signal ══════════ */
const MUSCLE_ORDER = ['Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Quads', 'Hams & Glutes', 'Calves', 'Core', 'Other'];
const MUSCLE_TARGET = 10; // working sets per muscle per week

function weekStartKey(offsetWeeks = 0) {
  const x = new Date();
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7) - offsetWeeks * 7); // week starts Monday
  return S.dayKey(x);
}
function weekSets(offsetWeeks = 0) {
  const startKey = weekStartKey(offsetWeeks);
  const endD = new Date(startKey + 'T12:00:00');
  endD.setDate(endD.getDate() + 7);
  const endKey = S.dayKey(endD);
  const out = {};
  for (const [key, ses] of Object.entries(S.getState().workouts || {})) {
    if (key < startKey || key >= endKey) continue;
    for (const ex of ses.ex || []) {
      const n = (ex.sets || []).filter((st) => st.done).length;
      if (!n) continue;
      const g = exGroup(ex.name) || 'Other';
      out[g] = (out[g] || 0) + n;
    }
  }
  return out;
}
/* the last time any lift set a new best estimated 1RM */
function lastPrKey() {
  const hist = finishedSessions().slice().sort((a, b) => (a.key < b.key ? -1 : 1));
  const best = {};
  let last = null;
  for (const h of hist) for (const ex of h.ex || []) for (const st of ex.sets || []) {
    if (!st.done || !st.w || !st.r) continue;
    const e1 = st.w * (1 + st.r / 30);
    // the first time a lift is logged only sets the baseline — it is not progress
    if (!best[ex.name]) { best[ex.name] = e1; continue; }
    if (e1 > best[ex.name] + 0.01) { best[ex.name] = e1; last = h.key; }
  }
  return last;
}
function deloadHTML() {
  const totals = [0, 1, 2].map((o) => Object.values(weekSets(o)).reduce((a, b) => a + b, 0));
  const busy = totals.every((v) => v >= 30);
  const pr = lastPrKey();
  const stale = !pr || Date.now() - new Date(pr + 'T12:00:00').getTime() > 21 * 864e5;
  if (!busy || !stale) return '';
  return `<div class="panel deload-note"><b>⏬ A lighter week may be due</b><p class="muted sm">Three weeks at 30+ sets with no new best in 21 days. Drop one set per exercise for a week and keep the weights — that is the deload.</p></div>`;
}
function musclesHTML() {
  const wk = weekSets(0), lw = weekSets(1);
  const total = Object.values(wk).reduce((a, b) => a + b, 0);
  const totalLw = Object.values(lw).reduce((a, b) => a + b, 0);
  const groups = MUSCLE_ORDER.filter((g) => wk[g] || lw[g] || ['Chest', 'Back', 'Shoulders', 'Quads', 'Hams & Glutes'].includes(g));
  const max = Math.max(20, ...Object.values(wk), ...Object.values(lw));
  const rows = groups.map((g) => {
    const v = wk[g] || 0, prev = lw[g] || 0;
    return `<div class="mg-row${v >= MUSCLE_TARGET ? ' ok' : ' low'}">
      <span class="mg-name">${esc(g)}</span>
      <span class="mg-bar"><i style="width:${Math.round((v / max) * 100)}%"></i><span class="mg-tgt" style="left:${Math.round((MUSCLE_TARGET / max) * 100)}%"></span></span>
      <span class="mg-n">${v}${prev ? `<i> / ${prev}</i>` : ''}</span>
    </div>`;
  }).join('');
  return `<div class="prog-stats"><div><b>${total}</b><span>sets this week</span></div><div><b>${totalLw}</b><span>last week</span></div><div><b>${Object.keys(wk).length}</b><span>muscles trained</span></div></div>
    <div class="panel"><h2 class="ph2">Sets per muscle · this week</h2>${rows}
      <div class="mg-legend"><span>│ target ${MUSCLE_TARGET} sets</span><span>this week / last week</span></div></div>
    ${deloadHTML()}
    <p class="muted sm" style="padding:2px 6px 0">10–20 working sets per muscle per week is the range that holds size on a deficit. Counts come from your logged sets only.</p>`;
}

/* ══════════ body measurements ══════════ */
function measHTML() {
  const lm = S.latestMeasure();
  const cells = lm ? S.MEASURE_FIELDS.filter(([k]) => lm[k]).map(([k, l]) => `<div class="meas-cell"><b>${fmtN(lm[k], 1)}</b><span>${l} cm</span></div>`).join('') : '';
  return `<div class="panel"><h2 class="ph2">Measurements</h2>
    ${lm ? `<div class="meas-grid">${cells}</div><p class="muted sm">Last logged ${S.fmtDate(lm.key)}</p>` : '<p class="muted sm">Waist is the honest signal when the scale stalls. Log a tape measure once a fortnight.</p>'}
    <button class="btn" data-act="meas" type="button">${lm ? 'Update measurements' : 'Add measurements'}</button></div>`;
}

/* ══════════ water + how you feel (Body tab) ══════════ */
function waterHTML() {
  const days = S.waterSeries(7);
  const goal = S.waterGoal();
  const logged = days.filter((d) => d.ml > 0);
  const avgL = logged.length ? logged.reduce((a, d) => a + d.ml, 0) / logged.length / 1000 : 0;
  const max = Math.max(goal, ...days.map((d) => d.ml));
  const today = S.waterFor(S.dayKey());
  const rows = days.map((d) => {
    const label = new Date(d.key + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'narrow' });
    return `<div class="water-row"><span class="water-day">${label}</span><span class="water-bar"><i style="width:${Math.round((d.ml / max) * 100)}%"></i><b style="left:${Math.round((goal / max) * 100)}%"></b></span><span class="water-n">${d.ml ? fmtN(d.ml / 1000, 1) + ' L' : '—'}</span></div>`;
  }).join('');
  return `<div class="panel"><h2 class="ph2">Water · last 7 days</h2>
    <div class="water-today"><b>${fmtN(today / 1000, 2)} L</b><span class="muted sm">today · goal ${fmtN(goal / 1000, 1)} L</span></div>
    ${rows}
    <div class="mg-legend"><span>│ goal ${fmtN(goal / 1000, 1)} L</span><span>avg ${avgL ? fmtN(avgL, 2) + ' L' : '—'}</span></div>
    <div class="chip-row wrap" style="margin-top:10px">
      <button class="chip" data-act="wadd" data-wadd="250" type="button">+250 ml</button>
      <button class="chip" data-act="wadd" data-wadd="500" type="button">+500 ml</button>
      <button class="chip" data-act="wadd" data-wadd="1000" type="button">+1 L</button>
    </div></div>`;
}

function feelHTML() {
  const rows = S.checkinSeries(7);
  if (!rows.length) {
    return `<div class="panel"><h2 class="ph2">How you feel</h2><p class="muted sm">Nothing logged yet — the daily check-in on Today takes ten seconds and fills this in: energy, mood, soreness and hunger, rolled into a readiness score.</p></div>`;
  }
  const a = S.avgFeeling(7);
  const cells = S.CHECKIN_SCALES
    .filter((sc) => a[sc.key] != null)
    .map((sc) => `<div class="meas-cell"><b>${fmtN(a[sc.key], 1)}</b><span>${sc.label} /5</span></div>`).join('');
  const list = rows.slice(-5).reverse().map((r) => {
    const dots = S.CHECKIN_SCALES.map((sc) => `<i class="fl-dot" title="${sc.label} ${r[sc.key] || '—'}">${r[sc.key] || '·'}</i>`).join('');
    return `<div class="fl-row"><span class="fl-day">${S.fmtDate(r.key).replace(/^\w+, /, '')}</span><span class="fl-dots">${dots}</span><span class="fl-rdy">${S.readiness(r) != null ? fmtN(S.readiness(r), 1) : '—'}</span></div>`;
  }).join('');
  return `<div class="panel"><h2 class="ph2">How you feel · last 7 days</h2>
    <div class="meas-grid">${cells}<div class="meas-cell rdy"><b>${a.readiness != null ? fmtN(a.readiness, 1) : '—'}</b><span>Readiness /5</span></div></div>
    ${list}
    <p class="muted sm" style="margin-top:8px">Readiness = energy and mood, minus soreness. Under 3 for a few days is a signal to ease off.</p></div>`;
}

/* ══════════ plate calculator ══════════ */
const BAR_KG = 20;
const PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];
function plateResultHTML(w) {
  if (!(w > 0)) return '<div class="empty-state">Enter a weight.</div>';
  if (w < BAR_KG) return `<div class="empty-state">${fmtN(w, 1)} kg is lighter than the bar (${BAR_KG} kg).</div>`;
  const per = Math.round(((w - BAR_KG) / 2) * 100) / 100;
  let left = per;
  const out = [];
  for (const pl of PLATES) while (left + 1e-9 >= pl) { out.push(pl); left = Math.round((left - pl) * 1000) / 1000; }
  const chips = out.length ? out.map((pl) => `<span class="plate">${pl}</span>`).join('<span class="plus">+</span>') : '<span class="muted">empty bar</span>';
  const short = left > 0.01 ? `<div class="muted sm">Can't make the last ${Math.round(left * 100) / 100} kg per side with 25 / 20 / 15 / 10 / 5 / 2.5 / 1.25 plates.</div>` : '';
  return `<div class="plate-out"><div class="plate-per">${fmtN(per, 2)} kg per side</div><div class="plate-chips">${chips}</div>${short}
    <div class="plate-total">Bar ${BAR_KG} kg + 2 × ${fmtN(per, 2)} = <b>${fmtN(w, 1)} kg</b></div></div>`;
}
function openLocalModal(html) {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(back);
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) back.remove(); });
  return { back, close: () => back.remove() };
}
function openHowTo(name) {
  const m = exMedia(name);
  const anim = exAnim(name);
  const steps = m?.steps?.length ? m.steps.map((s, i) => `<li><span class="ht-n">${i + 1}</span><span>${esc(s)}</span></li>`).join('') : '';
  const muscles = m?.muscles?.length ? `<div class="ht-muscles">${m.muscles.map((x) => `<span class="ht-chip">${esc(x)}</span>`).join('')}</div>` : '';
  // Native animation when a bundled clip ships; otherwise the 2-frame crossfade stills.
  const frames = anim
    ? `<div class="ht-loop ht-video"><video class="ht-video-el" src="${anim}" autoplay muted loop playsinline controls></video></div>`
    : m?.f1
      ? `<div class="ht-loop"><img class="ht-frame" src="${m.f0}" alt=""><img class="ht-frame ht-frame-2" src="${m.f1}" alt=""></div>`
      : m?.f0 ? `<div class="ht-loop"><img class="ht-frame" src="${m.f0}" alt=""></div>` : '';
  const body = m
    ? `${frames}${muscles}${steps ? `<ol class="ht-steps">${steps}</ol>` : '<p class="muted sm">No step-by-step guide for this one — ask a trainer for form.</p>'}`
    : `<div class="empty-state">No illustration for “${esc(name)}” yet.<span class="muted sm">We're building the library — form cues arrive soon.</span></div>`;
  openLocalModal(`
    <div class="modal-head"><button class="icon-btn" data-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button><div class="modal-title">${esc(name)}</div></div>
    ${body}
    <p class="muted sm ht-credit">Move image from free-exercise-db (public domain).</p>
  `);
}
function plateModal() {
  const s = todaySession();
  let start = 60;
  if (s) {
    const t = s.ex.map((ex) => S.nextTarget(ex.name, ex.reps)?.w).find((w) => w > 0);
    if (t) start = t;
  }
  const { back } = openLocalModal(`
    <div class="modal-head"><button class="icon-btn" data-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button><div class="modal-title">Plate calculator</div></div>
    <div class="field"><span>Weight on the bar (kg)</span><input id="pl-w" type="number" inputmode="decimal" step="0.5" min="0" value="${start}"></div>
    <div id="pl-out"></div>
  `);
  const out = back.querySelector('#pl-out');
  const inp = back.querySelector('#pl-w');
  const paint = () => { out.innerHTML = plateResultHTML(Number(inp.value)); };
  inp.addEventListener('input', paint);
  paint();
  setTimeout(() => { inp.focus(); inp.select(); }, 120);
}
function measureModal() {
  const cur = S.getMeasure(S.dayKey()) || S.latestMeasure() || {};
  const { back } = openLocalModal(`
    <div class="modal-head"><button class="icon-btn" data-close type="button" aria-label="Close"><svg><use href="#i-x"/></svg></button><div class="modal-title">Measurements</div></div>
    <p class="muted sm" style="margin-top:0">Tape measure, in cm. Once a fortnight is plenty.</p>
    <div class="meas-form">${S.MEASURE_FIELDS.map(([k, l]) => `<label class="field"><span>${l} (cm)</span><input data-mf="${k}" type="number" inputmode="decimal" step="0.5" value="${cur[k] ?? ''}"></label>`).join('')}</div>
    <button class="btn-primary wide" data-msave type="button">Save measurements</button>
  `);
  back.addEventListener('click', (e) => {
    if (!e.target.closest('[data-msave]')) return;
    const obj = {};
    for (const el of back.querySelectorAll('[data-mf]')) obj[el.dataset.mf] = el.value;
    const saved = S.logMeasure(S.dayKey(), obj);
    if (!saved) { toastT('Enter at least one measurement'); return; }
    back.remove();
    toastT('Measurements saved');
    renderTrain();
  });
  setTimeout(() => back.querySelector('input')?.focus(), 120);
}

trainBoot();
