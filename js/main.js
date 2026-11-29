import { Engine } from './audio.js';
import { Conductor } from './conductor.js';
import { StepDetector, CadenceTracker } from './tempo.js';
import { ContextSource, deriveTargets, seedFrom, PHASES, WEATHERS } from './context.js';
import { MODES } from './theory.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const now = () => performance.now() / 1000;

// ---------------- settings ----------------

const SLIDERS = [
  { key: 'measures', group: 'tempo', label: 'Averaging window', min: 1, max: 8, step: 1, def: 4,
    fmt: (v) => `${v} bar${v > 1 ? 's' : ''} (${v * 4} steps)`, hint: 'Pace is averaged over this many measures, outliers removed.' },
  { key: 'threshold', group: 'tempo', label: 'Change threshold', min: 1, max: 20, step: 1, def: 5,
    fmt: (v) => `±${v} BPM`, hint: 'Music only changes tempo when your pace differs by at least this much.' },
  { key: 'confirm', group: 'tempo', label: 'Confirm for', min: 0, max: 4, step: 1, def: 1,
    fmt: (v) => (v ? `${v} more bar${v > 1 ? 's' : ''}` : 'next bar'), hint: 'The difference must persist this long before a change triggers.' },
  { key: 'ramp', group: 'tempo', label: 'Tempo glide', min: 0, max: 4, step: 1, def: 2,
    fmt: (v) => (v ? `${v} bar${v > 1 ? 's' : ''}` : 'instant') },
  { key: 'minBpm', group: 'tempo', label: 'Minimum BPM', min: 70, max: 140, step: 1, def: 90, fmt: (v) => `${v}` },
  { key: 'maxBpm', group: 'tempo', label: 'Maximum BPM', min: 140, max: 210, step: 1, def: 190, fmt: (v) => `${v}` },
  { key: 'sensitivity', group: 'motion', label: 'Step sensitivity', min: 0.5, max: 2, step: 0.05, def: 1,
    fmt: (v) => `${(+v).toFixed(2)}×`, hint: 'Raise if steps are missed, lower if extra steps are counted.' },
  { key: 'energyBias', group: 'context', label: 'Energy bias', min: -0.3, max: 0.3, step: 0.05, def: 0,
    fmt: (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%` },
  { key: 'grace', group: 'music', label: 'Wait after motion stops', min: 1, max: 8, step: 1, def: 4,
    fmt: (v) => `${v} bar${v > 1 ? 's' : ''}`, hint: 'Bars with no steps before instruments start dropping out (drums first).' },
  { key: 'stepBars', group: 'music', label: 'Build / fade pace', min: 1, max: 8, step: 1, def: 4,
    fmt: (v) => `1 part every ${v} bar${v > 1 ? 's' : ''}`, hint: 'In: kick → drums + bass → lead + chord rhythm. Out: drums → bass → lead + chord rhythm, leaving the pad.' },
  { key: 'keyEvery', group: 'music', label: 'Automatic key change', min: 0, max: 8, step: 1, def: 4,
    fmt: (v) => (v ? `every ${v} phrases (${v * 8} bars)` : 'off'), hint: 'Moves up a 4th or 5th to keep long runs fresh.' },
  { key: 'mix_drums', group: 'mix', label: 'Drums', min: 0, max: 1, step: 0.05, def: 0.9, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'mix_bass', group: 'mix', label: 'Bass', min: 0, max: 1, step: 0.05, def: 0.85, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'mix_chords', group: 'mix', label: 'Chords', min: 0, max: 1, step: 0.05, def: 0.75, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'mix_lead', group: 'mix', label: 'Lead', min: 0, max: 1, step: 0.05, def: 0.7, fmt: (v) => `${Math.round(v * 100)}%` },
  { key: 'mix_atmos', group: 'mix', label: 'Weather atmosphere', min: 0, max: 1, step: 0.05, def: 0.6, fmt: (v) => `${Math.round(v * 100)}%` },
];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const SELECTS = [
  { key: 'source', group: 'tempo', label: 'Pace source', def: 'auto',
    options: [['auto', 'Auto (tap overrides motion)'], ['motion', 'Motion only'], ['tap', 'Tap only']] },
  { key: 'mult', group: 'motion', label: 'Steps per beat', def: '1',
    options: [['1', '1 step = 1 beat'], ['2', 'Double (sensor counts every other step)'], ['0.5', 'Half (2 steps per beat)']] },
  { key: 'phase', group: 'context', label: 'Time of day', def: 'auto',
    options: [['auto', 'Auto'], ...PHASES.map((p) => [p, cap(p)])] },
  { key: 'weather', group: 'context', label: 'Weather', def: 'auto',
    options: [['auto', 'Auto'], ...WEATHERS.map((w) => [w, cap(w)])] },
];

const STORE = 'runtrack.settings.v1';
const S = {};
for (const d of [...SLIDERS, ...SELECTS]) S[d.key] = d.def;
try { Object.assign(S, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (e) { /* private mode */ }
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) { /* ignore */ } };

// ---------------- core objects ----------------

const engine = new Engine();
const logItems = [];
function log(text) {
  const bar = engine.playing ? `bar ${Math.floor(engine.step / 16) + 1}` : '';
  logItems.unshift({ bar, text });
  if (logItems.length > 60) logItems.pop();
  $('#log').innerHTML = logItems.map((l) => `<li><span>${l.bar}</span>${escapeHtml(l.text)}</li>`).join('');
}
const escapeHtml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const conductor = new Conductor(engine, log);
const motion = new CadenceTracker(2.5);
const taps = new CadenceTracker(2);
const detector = new StepDetector((t) => motion.add(t));
const ctxSrc = new ContextSource(() => onContext());
let targets = null;
let seed = seedFrom(0, 0);
let pendingBars = 0;
let lastBpm = 120;

// ---------------- pace estimate & tempo sync ----------------

function estimate() {
  const t = now();
  const win = S.measures * 4;
  const tapFresh = taps.last && t - taps.last < 4;
  const motFresh = motion.last && t - motion.last < 3;
  let src = null;
  if (S.source === 'tap') src = tapFresh ? 'tap' : null;
  else if (S.source === 'motion') src = motFresh ? 'motion' : null;
  else src = tapFresh ? 'tap' : motFresh ? 'motion' : null;
  if (!src) return { src: null, win };
  const r = (src === 'tap' ? taps : motion).estimate(win);
  const mult = src === 'tap' ? 1 : +S.mult;
  return { src, win, n: r.n, bpm: r.bpm ? r.bpm * mult : null };
}

// Runs at every bar line (inside the audio scheduler).
function onBar() {
  const est = estimate();
  conductor.setMotion(est.bpm ? 'moving' : est.src ? 'detecting' : 'still');
  if (!est.bpm) { pendingBars = 0; return; }
  const target = clamp(Math.round(est.bpm), S.minBpm, S.maxBpm);
  const diff = target - engine.targetBpm;
  if (conductor.isPadOnly()) {
    // Nothing rhythmic is playing, so lock to the pace instantly before the beat comes in.
    pendingBars = 0;
    if (Math.abs(diff) >= 1) {
      engine.setTempo(target, 0);
      lastBpm = target;
      log(`Tempo set to ${target} BPM (${est.src}) before the beat enters`);
      refreshTargets();
    }
    return;
  }
  if (Math.abs(diff) >= S.threshold) {
    pendingBars++;
    if (pendingBars > S.confirm) {
      const from = Math.round(engine.targetBpm);
      engine.setTempo(target, S.ramp);
      lastBpm = target;
      pendingBars = 0;
      log(`Tempo ${from} → ${target} BPM (${est.src}, ${S.ramp ? `glide ${S.ramp} bars` : 'instant'})`);
      refreshTargets();
    }
  } else {
    pendingBars = 0;
  }
}
engine.onBar = onBar;

// ---------------- context ----------------

function refreshTargets() {
  targets = deriveTargets(ctxSrc.state, engine.playing ? engine.targetBpm : lastBpm, {
    phase: S.phase, weather: S.weather, energyBias: +S.energyBias,
  });
  if (engine.playing) conductor.setTargets(targets);
  renderContext();
}

function onContext() {
  const p = ctxSrc.state.pos;
  if (p) {
    const s = seedFrom(p.lat, p.lon);
    if (s !== seed) { seed = s; if (engine.playing) conductor.setSeed(s); }
  }
  refreshTargets();
}

function renderContext() {
  const st = ctxSrc.state;
  const t = targets;
  const wx = st.weather;
  const fmtTime = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const pace = st.speed && st.speed > 0.5 ? (() => { const s = 1000 / st.speed; return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')} /km`; })() : '—';
  const loc = { ok: st.pos ? `±${Math.round(st.pos.acc)} m` : 'ok', requesting: 'Requesting…', denied: 'Denied', unavailable: 'Unavailable', off: 'Starts with music' }[st.posStatus];
  const items = [
    ['Time of day', `${cap(t.phase)}${S.phase !== 'auto' ? ' (manual)' : ''}`],
    ['Weather', `${cap(t.weather)}${S.weather !== 'auto' ? ' (manual)' : wx ? '' : ` (${st.wxStatus})`}`],
    ['Temperature', wx ? `${Math.round(wx.temp)}°C` : '— (15°C assumed)'],
    ['Wind', wx ? `${Math.round(wx.wind)} km/h` : '—'],
    ['Location', loc],
    ['GPS pace', pace],
    ['Sun', st.sun ? `↑ ${fmtTime(st.sun.rise)} ↓ ${fmtTime(st.sun.set)}` : '—'],
    ['Target', `${MODES[t.mode].name}, energy ${Math.round(t.energy * 100)}%`],
  ];
  $('#ctxGrid').innerHTML = items.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('');
}

// ---------------- motion permission ----------------

let motionAttached = false;
let motionState = 'Sensor not started.';
function attachMotion() {
  if (motionAttached) return;
  motionAttached = true;
  window.addEventListener('devicemotion', (e) => detector.handle(e));
  motionState = 'Listening…';
  setTimeout(() => { if (!detector.events) motionState = 'No motion sensor found — use TAP to set the pace.'; }, 2500);
}
function requestMotion() {
  const DME = window.DeviceMotionEvent;
  if (DME && typeof DME.requestPermission === 'function') {
    // iOS: must be called directly inside the tap gesture.
    return DME.requestPermission()
      .then((r) => { if (r === 'granted') attachMotion(); else motionState = 'Motion permission denied — use TAP.'; })
      .catch(() => { motionState = 'Motion permission failed — use TAP.'; });
  }
  attachMotion();
  return Promise.resolve();
}

// ---------------- iOS audio session / wake lock ----------------

let silentEl = null;
function unlockIOSAudio() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* ignore */ }
  if (silentEl) return;
  // A silent looping <audio> element makes iOS route Web Audio past the mute switch.
  const sr = 8000, n = sr / 2;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr, true);
  v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  silentEl = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
  silentEl.loop = true;
  silentEl.setAttribute('playsinline', '');
  silentEl.play().catch(() => {});
}

let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) { /* ignore */ }
}
document.addEventListener('visibilitychange', () => {
  engine.lookahead = document.hidden ? 1.2 : 0.15; // background timers are throttled
  if (!document.hidden && engine.playing) keepAwake();
});

// ---------------- transport ----------------

const queue = [];
engine.onStep = (s, t, bpm) => queue.push({ s, t, bpm });

$('#playBtn').addEventListener('click', () => {
  if (engine.playing) {
    exitPocket();
    engine.stop();
    queue.length = 0;
    if (silentEl) silentEl.pause();
    if (wakeLock) { wakeLock.release(); wakeLock = null; }
    $('#playBtn').textContent = 'Start';
    $('#playBtn').classList.remove('on');
    log('Stopped');
    return;
  }
  requestMotion();
  engine.init();
  unlockIOSAudio();
  if (silentEl) silentEl.play().catch(() => {});
  applyMix();
  ctxSrc.start();
  const est = estimate();
  const bpm = est.bpm ? clamp(Math.round(est.bpm), S.minBpm, S.maxBpm) : lastBpm;
  lastBpm = bpm;
  engine.targetBpm = bpm;
  conductor.keyEvery = +S.keyEvery;
  conductor.grace = +S.grace;
  conductor.stepBars = +S.stepBars;
  targets =deriveTargets(ctxSrc.state, bpm, { phase: S.phase, weather: S.weather, energyBias: +S.energyBias });
  conductor.reset(targets, seed);
  engine.sequencer = conductor;
  pendingBars = 0;
  engine.start(bpm);
  keepAwake();
  renderContext();
  $('#playBtn').textContent = 'Stop';
  $('#playBtn').classList.add('on');
  log(`Started at ${bpm} BPM in ${conductor.keyLabel()}, energy ${Math.round(conductor.energy * 100)}%`);
});

function tap(e) {
  if (e) e.preventDefault();
  taps.add(now());
  const b = $('#tapBtn');
  b.classList.add('flash');
  setTimeout(() => b.classList.remove('flash'), 90);
}
$('#tapBtn').addEventListener('pointerdown', tap);
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === 't' || e.key === 'T') tap();
  if (e.key === 'Escape') exitPocket();
});

// ---------------- pocket mode ----------------
// Locking the phone stops devicemotion events, so tempo sync dies. Pocket mode is the
// alternative to locking: a black screen (pixels off on OLED) that holds the wake lock
// and ignores touches until a deliberate long press.

const pocketEl = $('#pocket');
const HOLD_MS = 1500;
let pocket = false;
let hold = null;      // the long press in progress: { id, x, y, t0, raf }
let driftTimer = 0;

function enterPocket() {
  if (pocket || !engine.playing) return;
  pocket = true;
  pocketEl.hidden = false;
  document.body.classList.add('pocketed');
  keepAwake();
  // Android hides the system bars too. iPhone Safari has no element fullscreen, so this is a no-op there.
  const root = document.documentElement;
  try { root.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {}); } catch (e) { /* ignore */ }
  // Nudge the dim text around now and then so it never sits in one spot for a whole run.
  const drift = () => { $('#pocketInfo').style.transform = `translate(${Math.round((Math.random() - 0.5) * 120)}px, ${Math.round((Math.random() - 0.5) * 240)}px)`; };
  drift();
  driftTimer = setInterval(drift, 60000);
  log('Pocket mode on');
}

function exitPocket() {
  if (!pocket) return;
  pocket = false;
  cancelHold();
  clearInterval(driftTimer);
  pocketEl.hidden = true;
  document.body.classList.remove('pocketed');
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  log('Pocket mode off');
}

function cancelHold() {
  if (!hold) return;
  cancelAnimationFrame(hold.raf);
  hold = null;
  $('#pocketHold').style.width = '0';
}

pocketEl.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  // A second contact during a hold looks like fabric, not a finger: start over.
  if (hold) { cancelHold(); return; }
  hold = { id: e.pointerId, x: e.clientX, y: e.clientY, t0: performance.now(), raf: 0 };
  const tick = () => {
    if (!hold) return;
    const p = (performance.now() - hold.t0) / HOLD_MS;
    $('#pocketHold').style.width = `${Math.min(100, p * 100)}%`;
    if (p >= 1) exitPocket();
    else hold.raf = requestAnimationFrame(tick);
  };
  hold.raf = requestAnimationFrame(tick);
});
pocketEl.addEventListener('pointermove', (e) => {
  if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 30) cancelHold();
});
for (const type of ['pointerup', 'pointercancel']) {
  pocketEl.addEventListener(type, (e) => { if (hold && e.pointerId === hold.id) cancelHold(); });
}
// Block iOS callouts, double-tap zoom and scrolling underneath.
pocketEl.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
pocketEl.addEventListener('contextmenu', (e) => e.preventDefault());

$('#pocketBtn').addEventListener('click', enterPocket);

// ---------------- settings UI ----------------

function applyMix() {
  if (!engine.ctx) return;
  for (const n of ['drums', 'bass', 'chords', 'lead', 'atmos']) engine.setLayer(n, +S[`mix_${n}`]);
}

function onSetting(key) {
  save();
  if (key.startsWith('mix_')) applyMix();
  if (key === 'sensitivity') detector.sensitivity = +S.sensitivity;
  if (key === 'keyEvery') conductor.keyEvery = +S.keyEvery;
  if (key === 'grace') conductor.grace = +S.grace;
  if (key === 'stepBars') conductor.stepBars = +S.stepBars;
  if (key === 'phase' || key === 'weather' || key === 'energyBias') refreshTargets();
}

for (const d of SLIDERS) {
  const el = document.createElement('div');
  el.className = 'ctl';
  el.innerHTML = `<label for="s-${d.key}">${d.label}</label><output id="o-${d.key}"></output>
    <input type="range" id="s-${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" value="${S[d.key]}">
    ${d.hint ? `<div class="hint">${d.hint}</div>` : ''}`;
  $(`#grp-${d.group}`).appendChild(el);
  const input = el.querySelector('input');
  const out = el.querySelector('output');
  out.textContent = d.fmt(+S[d.key]);
  input.addEventListener('input', () => { S[d.key] = +input.value; out.textContent = d.fmt(S[d.key]); onSetting(d.key); });
}
for (const d of SELECTS) {
  const el = document.createElement('div');
  el.className = 'ctl';
  el.innerHTML = `<label for="s-${d.key}">${d.label}</label>
    <select id="s-${d.key}">${d.options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`;
  $(`#grp-${d.group}`).appendChild(el);
  const sel = el.querySelector('select');
  sel.value = S[d.key];
  sel.addEventListener('change', () => { S[d.key] = sel.value; onSetting(d.key); });
}
detector.sensitivity = +S.sensitivity;

// ---------------- render loop ----------------

const stepsEl = $('#steps');
for (let i = 0; i < 16; i++) {
  const el = document.createElement('i');
  if (i % 4 === 0) el.className = 'q';
  stepsEl.appendChild(el);
}
const stepEls = [...stepsEl.children];
let litStep = -1;

function showStep(ev) {
  const sib = ev.s % 16;
  if (litStep >= 0) stepEls[litStep].classList.remove('on');
  stepEls[sib].classList.add('on');
  litStep = sib;
  if (sib % 4 === 0) {
    const h = $('#hero');
    h.classList.add('beat');
    setTimeout(() => h.classList.remove('beat'), 90);
  }
  $('#musicBpm').textContent = Math.round(ev.bpm);
  const bar = Math.floor(ev.s / 16);
  $('#posLabel').textContent = `Bar ${(bar % 8) + 1}/8 · Phrase ${Math.floor(bar / 8) + 1}`;
}

function updateText() {
  const est = estimate();
  const playing = engine.playing;
  $('#status').textContent = playing ? `${Math.round(engine.bpm)} BPM` : 'Idle';
  $('#status').classList.toggle('live', playing);
  $('#pocketBtn').disabled = !playing;
  if (pocket) {
    $('#pocketBpm').textContent = `${Math.round(engine.bpm)} BPM`;
    $('#pocketWarn').textContent = wakeLock ? ''
      : 'Screen wake lock unavailable. The phone may auto-lock and pause tempo sync. Raise Auto-Lock in Settings.';
  }
  $('#paceBpm').textContent = est.bpm ? `${est.bpm.toFixed(1)} BPM` : '—';
  $('#srcLabel').textContent = est.src ? (est.src === 'tap' ? 'Tap' : 'Motion') : 'none';
  const diff = est.bpm ? est.bpm - engine.targetBpm : null;
  $('#diffLabel').textContent = diff == null ? '—' : `${diff > 0 ? '+' : ''}${diff.toFixed(1)}`;
  const n = est.n || 0;
  $('#avgFill').style.width = `${Math.min(100, (n / est.win) * 100)}%`;
  $('#avgLabel').textContent = est.src ? `Averaging ${Math.min(n, est.win)}/${est.win} steps${est.bpm ? '' : ' (need 4+)'}` : 'Averaging window empty';

  const note = $('#syncNote');
  let text, cls = '';
  const activity = playing ? conductor.activityText() : '';
  if (!playing) text = 'Press Start, then walk or run. Use TAP (or the T key) to test paces.';
  else if (activity) { text = activity; cls = conductor.dir === 'down' || conductor.motionState === 'still' ? 'warn' : ''; }
  else if (engine.ramp) { text = `Gliding to ${Math.round(engine.targetBpm)} BPM…`; cls = 'ok'; }
  else if (!est.src) text = 'No steps detected — holding current tempo.';
  else if (!est.bpm) text = 'Collecting steps…';
  else if (Math.abs(diff) < S.threshold) { text = `In sync (within ±${S.threshold} BPM)`; cls = 'ok'; }
  else { text = `Pace differs by ${Math.abs(diff).toFixed(1)} BPM — change in ${Math.max(1, S.confirm + 1 - pendingBars)} bar(s)`; cls = 'warn'; }
  note.textContent = text;
  note.className = `note ${cls}`;

  if (playing && conductor.cur) {
    $('#npKey').textContent = conductor.keyLabel();
    $('#npChord').textContent = `${conductor.cur.name} · ${conductor.cur.roman}`;
    $('#npEnergy').style.width = `${Math.round(conductor.energy * 100)}%`;
    $('#npEnergyPct').textContent = `${Math.round(conductor.energy * 100)}%`;
    $('#npLayers').textContent = conductor.layersText();
    const bar = Math.floor(engine.step / 16);
    const toPhrase = 8 - (bar % 8);
    $('#npNext').textContent = conductor.pending
      ? `Next phrase: ${conductor.describe(conductor.pending)}`
      : `Next phrase in ${toPhrase} bar${toPhrase > 1 ? 's' : ''}`;
  }

  const ev = detector.events;
  $('#motionStatus').textContent = ev ? `${motionState === 'Listening…' ? 'Active' : motionState} · ${motion.times.length} recent steps` : motionState;
}

const canvas = $('#motionCanvas');
const g2 = canvas.getContext('2d');
function drawMotion() {
  const w = (canvas.width = canvas.clientWidth * devicePixelRatio);
  const h = (canvas.height = canvas.clientHeight * devicePixelRatio);
  g2.clearRect(0, 0, w, h);
  if (!detector.events) return;
  const N = detector.N;
  let max = 1;
  for (let i = 0; i < N; i++) max = Math.max(max, Math.abs(detector.trace[i]), detector.thTrace[i]);
  const y = (v) => h / 2 - (v / max) * (h / 2 - 4);
  const xi = (k) => (k / (N - 1)) * w;
  g2.lineWidth = devicePixelRatio;
  g2.strokeStyle = 'rgba(57,208,255,.35)';
  g2.beginPath();
  for (let k = 0; k < N; k++) { const i = (detector.idx + k) % N; k ? g2.lineTo(xi(k), y(detector.thTrace[i])) : g2.moveTo(0, y(detector.thTrace[i])); }
  g2.stroke();
  g2.strokeStyle = '#c6ff3d';
  g2.lineWidth = 1.5 * devicePixelRatio;
  g2.beginPath();
  for (let k = 0; k < N; k++) { const i = (detector.idx + k) % N; k ? g2.lineTo(xi(k), y(detector.trace[i])) : g2.moveTo(0, y(detector.trace[i])); }
  g2.stroke();
  g2.fillStyle = '#ff5d73';
  for (let k = 0; k < N; k++) { const i = (detector.idx + k) % N; if (detector.stepTrace[i]) g2.fillRect(xi(k) - devicePixelRatio, 0, 2 * devicePixelRatio, h); }
}

let lastText = 0;
function frame() {
  if (engine.ctx) {
    const t = engine.ctx.currentTime;
    let ev = null;
    while (queue.length && queue[0].t <= t) ev = queue.shift();
    if (ev && engine.playing && !pocket) showStep(ev);
  }
  // In pocket mode the dashboard is covered, so skip the per-frame drawing to save battery.
  const p = performance.now();
  if (p - lastText > (pocket ? 1000 : 120)) { updateText(); lastText = p; }
  if (!pocket) drawMotion();
  requestAnimationFrame(frame);
}

refreshTargets();
requestAnimationFrame(frame);

// Exposed for debugging in the console.
window.runtrack = { engine, conductor, taps, motion, detector, ctxSrc, S };
