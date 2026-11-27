// The conductor turns context targets into music, and makes every change land
// musically: at 8-bar phrase boundaries, announced by a fill, one step at a time,
// and always by a 4th or a 5th.

import { MODES, pcName, keySharps, mod12, chordInfo, voiceChord, leadPool, modeChangeText, fifthsFrom } from './theory.js';

const PHRASE = 8; // bars

// Chord progressions per mode, as 0-based scale degrees (one chord per 2 bars, or 1 bar at high energy).
const PROGS = [
  [[0, 1, 0, 1], [0, 1, 5, 1], [0, 4, 1, 0]],                 // Lydian:     I II …
  [[0, 4, 5, 3], [5, 3, 0, 4], [0, 5, 3, 4], [3, 4, 5, 0]],   // Major:      I V vi IV …
  [[0, 6, 3, 0], [0, 4, 6, 3], [0, 6, 3, 6]],                 // Mixolydian: I ♭VII IV I …
  [[0, 3, 0, 3], [0, 2, 3, 0], [0, 6, 3, 6], [0, 3, 6, 2]],   // Dorian:     i IV …
  [[0, 5, 2, 6], [0, 3, 5, 4], [5, 6, 0, 0], [0, 6, 5, 6]],   // Minor:      i VI III VII …
  [[0, 1, 0, 6], [0, 1, 6, 1], [0, 6, 5, 1]],                 // Phrygian:   i ♭II i ♭vii …
];

// 16-step patterns. R = chord root, O = octave, F = fifth, X = hit, '-' extends the previous note.
function parse(str) {
  const out = new Array(16).fill(null);
  for (let i = 0; i < 16; i++) {
    const c = str[i];
    if (c === '.' || c === '-') continue;
    let len = 1;
    while (str[i + len] === '-') len++;
    out[i] = { c, len };
  }
  return out;
}
const BASS = {
  offbeat: parse('..R-..R-..R-..R-'),
  octave: parse('..RO..RO..RO..RO'),
  driving: parse('..RR..RR..RR..RO'),
  rolling: parse('.RRR.RRR.RRR.RFO'),
};
const STABS = {
  stab: parse('..X-..X-..X-..X-'),
  sync: parse('...X..X-..X..X-.'),
};
// Order parts enter once a pace is established, and the order they leave when motion
// stops (drums first). The pad is always playing.
const BUILD = [['kick'], ['drums', 'bass'], ['lead', 'rhythm']];
const DROP = [['kick', 'drums'], ['bass'], ['lead', 'rhythm']];
const PART_NAMES = { kick: 'kick', drums: 'drums', bass: 'bass', lead: 'lead', rhythm: 'chord rhythm' };

const LEAD_NAMES = {
  'arp-up': 'arp up', 'arp-updown': 'arp up/down', motif: 'motif', sparse: 'sparse motif', sparkle: 'sparkle arp',
};

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A 16-step melodic motif derived from the location seed (indexes into chord tones).
function makeMotif(seed) {
  const r = mulberry32(seed ^ 0x9e3779b9);
  const mask = [], idx = [], sparse = [];
  let cur = 2 + Math.floor(r() * 3);
  for (let s = 0; s < 16; s++) {
    const p = s % 4 === 0 ? 0.4 : s % 2 ? 0.5 : 0.7;
    const on = r() < p;
    mask.push(on);
    cur = Math.max(0, Math.min(7, cur + [-2, -1, -1, 0, 1, 1, 2][Math.floor(r() * 7)]));
    idx.push(cur);
    sparse.push(on && (s % 4 === 2 || r() < 0.25));
  }
  if (mask.filter(Boolean).length < 5) [2, 6, 10, 14].forEach((s) => { mask[s] = true; });
  if (sparse.filter(Boolean).length < 2) { sparse[2] = sparse[10] = true; mask[2] = mask[10] = true; }
  return { mask, idx, sparse };
}

const approach = (cur, target, max) => cur + Math.max(-max, Math.min(max, target - cur));

export class Conductor {
  constructor(engine, log) {
    this.engine = engine;
    this.log = log || (() => {});
    this.keyEvery = 4;
    this.grace = 4;     // bars without motion before winding down
    this.stepBars = 4;  // bars between each part entering/leaving
    this.targets = null;
    this.seed = 1;
  }

  reset(targets, seed) {
    this.targets = targets;
    this.seed = seed;
    this.home = seed % 12;
    this.tonic = this.home;
    this.mode = targets.mode;
    this.energy = targets.energy;
    this.progVar = seed % PROGS[this.mode].length;
    this.prog = PROGS[this.mode][this.progVar];
    this.pat = this._patternsFor(this.energy);
    this.leadOn = this.energy >= 0.6;
    this.pending = null;
    this.fill = false;
    this.lastFill = false;
    this.nudge = false;
    this.altDir = 1;
    this.phrase = 0;
    this.phrasesSinceKey = 0;
    this.voicing = null;
    this.cur = null;
    this.motif = makeMotif(seed);
    this.nextMotif = null;
    // Activity: start with just the pad; parts enter once a pace is established.
    this.parts = { kick: false, drums: false, bass: false, lead: false, rhythm: false };
    this.motionState = 'still';
    this.stillBars = 0;
    this.dir = null;
    this.nextStepBar = 0;
    this.padRetrigger = false;
    this.crashNow = false;
    this.engine.setTone(this._tone(), 0.3);
  }

  // Called by the controller at every bar line:
  // 'moving' = pace established, 'detecting' = steps arriving but not yet averaged, 'still' = no steps.
  setMotion(state) {
    this.motionState = state;
    this.stillBars = state === 'still' ? this.stillBars + 1 : 0;
  }

  isPadOnly() {
    return !Object.values(this.parts).some(Boolean);
  }

  // Bring parts in (or take them out) one group at a time, every `stepBars` bars.
  _activity(bar) {
    let want = null;
    if (this.motionState === 'moving') want = 'up';
    else if (this.motionState === 'still' && this.stillBars >= this.grace) want = 'down';
    if (want !== this.dir) {
      this.dir = want;
      this.nextStepBar = bar;
      if (want === 'up' && !this._complete('up')) this.log('Pace established — bringing instruments in');
      if (want === 'down' && !this._complete('down')) this.log(`No motion for ${this.grace} bars — winding down to the pad`);
    }
    if (!want || bar < this.nextStepBar) return;
    const up = want === 'up';
    const group = (up ? BUILD : DROP).find((g) => g.some((p) => this.parts[p] !== up));
    if (!group) return;
    for (const p of group) this.parts[p] = up;
    this.nextStepBar = bar + this.stepBars;
    if (up && group.includes('drums')) this.crashNow = true;
    if (!up && group.includes('rhythm')) this.padRetrigger = true;
    const names = group.map((p) => PART_NAMES[p]).join(' + ');
    this.log(up ? `In: ${names}` : `Out: ${names}${this.isPadOnly() ? ' — pad only' : ''}`);
  }

  _complete(dir) {
    return Object.values(this.parts).every((v) => v === (dir === 'up'));
  }

  activityText() {
    if (this.isPadOnly()) {
      return this.motionState === 'detecting' ? 'Pad only: steps detected, establishing pace…' : 'Pad only: waiting for motion';
    }
    if (this.dir === 'down') return 'Motion stopped: winding down';
    if (this.motionState === 'still') {
      const left = this.grace - this.stillBars;
      return `No motion: fading out in ${left} bar${left === 1 ? '' : 's'} unless you keep moving`;
    }
    if (!this._complete('up')) return 'Building up';
    return '';
  }

  keyLabel(tonic = this.tonic, mode = this.mode) {
    return `${pcName(tonic, keySharps(tonic, mode))} ${MODES[mode].name}`;
  }

  // Location changed: new "home" key and motif. Nothing jumps — the motif swaps at
  // the next phrase and key changes drift toward the new home by 4ths/5ths.
  setSeed(seed) {
    if (seed === this.seed) return;
    this.seed = seed;
    this.home = seed % 12;
    this.nextMotif = makeMotif(seed);
    this.log(`Location theme: home key ${pcName(this.home)}, new motif from next phrase`);
  }

  setTargets(t) {
    const p = this.targets;
    this.targets = t;
    if (p && (p.phase !== t.phase || p.weather !== t.weather)) {
      this.nudge = true;
      this.log(`Context → ${t.phase}, ${t.weather}: aiming for ${MODES[t.mode].name}, energy ${Math.round(t.energy * 100)}%`);
    }
  }

  _patternsFor(e) {
    const t = this.targets;
    return {
      bass: t.bassStyle || (e < 0.35 ? 'offbeat' : e < 0.55 ? 'octave' : e < 0.78 ? 'driving' : 'rolling'),
      chords: t.padMood || e < 0.3 ? 'pad' : e < 0.72 ? 'stab' : 'sync',
      harm: e >= 0.8 ? 1 : 2,
      shaker: e >= 0.3,
      ghost: e >= 0.55,
      open: e >= 0.7,
      rate: t.leadStyle === 'sparkle' || e >= 0.5 ? 16 : 8,
    };
  }

  _tone() {
    const t = this.targets;
    return {
      brightness: t.tone, reverb: t.reverb, delay: t.delay,
      atmos: t.atmos, atmosAmt: t.atmosAmt, duck: 0.3 + 0.35 * this.energy,
    };
  }

  // Up a 5th when energy is rising, up a 4th when it is falling, otherwise
  // back toward the home key; never wander more than 2 fifths from home.
  _keyDir() {
    const pos = fifthsFrom(this.home, this.tonic);
    const dE = this.targets.energy - this.energy;
    let w;
    if (dE > 0.05) w = 1;
    else if (dE < -0.05) w = -1;
    else if (pos !== 0) w = pos > 0 ? -1 : 1;
    else { this.altDir = -this.altDir; w = this.altDir; }
    if (pos + w > 2) w = -1;
    if (pos + w < -2) w = 1;
    return w === 1 ? 7 : 5;
  }

  describe(ch) {
    if (!ch) return '';
    if (ch.type === 'mode') {
      return `${this.keyLabel()} → ${this.keyLabel(this.tonic, ch.to)} (${modeChangeText(this.tonic, this.mode, ch.to)})`;
    }
    const sh = keySharps(ch.to, this.mode);
    return `${this.keyLabel()} → ${this.keyLabel(ch.to)} (up a ${ch.dir === 7 ? '5th' : '4th'}, pivot ${pcName(ch.to + 7, sh)}7)`;
  }

  // Bar 7 of each phrase: decide what changes at the next phrase.
  _plan() {
    const t = this.targets;
    let ch = null;
    if (t.mode !== this.mode) {
      ch = { type: 'mode', to: this.mode + Math.sign(t.mode - this.mode) };
    } else if (this.nudge || (this.keyEvery > 0 && this.phrasesSinceKey + 1 >= this.keyEvery)) {
      const dir = this._keyDir();
      ch = { type: 'key', to: mod12(this.tonic + dir), dir };
    }
    this.nudge = false;
    this.nextEnergy = approach(this.energy, t.energy, 0.2);
    this.nextPat = this._patternsFor(this.nextEnergy);
    const patChange = JSON.stringify(this.nextPat) !== JSON.stringify(this.pat);
    this.pending = ch;
    this.fill = !!ch || patChange || this.phrase % 4 === 3;
    if (ch) this.log(`Planned for next phrase: ${this.describe(ch)}`);
  }

  // Bar 1 of each phrase: apply what was planned.
  _commit(sd) {
    this.lastFill = this.fill;
    this.fill = false;
    this.phrase++;
    const ch = this.pending;
    this.pending = null;
    if (ch) {
      const text = this.describe(ch);
      if (ch.type === 'mode') this.mode = ch.to;
      else { this.tonic = ch.to; this.phrasesSinceKey = 0; }
      this.log(`▶ ${text}`);
    }
    if (!ch || ch.type !== 'key') this.phrasesSinceKey++;
    if (!ch && this.phrase % 2 === 0) this.progVar++;
    this.progVar %= PROGS[this.mode].length;
    this.prog = PROGS[this.mode][this.progVar];
    if (this.nextMotif) { this.motif = this.nextMotif; this.nextMotif = null; }

    const prev = this.pat;
    const prevLead = this.leadOn;
    if (this.nextPat) {
      this.energy = this.nextEnergy;
      this.pat = this.nextPat;
      this.nextPat = null;
    }
    this.leadOn = this.phrase % 4 !== 0 || this.energy >= 0.6;
    const diffs = this._patDiff(prev, this.pat);
    if (prevLead !== this.leadOn) diffs.push(this.leadOn ? 'lead in' : 'lead rests');
    if (diffs.length) this.log(`Arrangement (energy ${Math.round(this.energy * 100)}%): ${diffs.join(', ')}`);
    this.engine.setTone(this._tone(), (sd * 16 * PHRASE) / 3);
  }

  _patDiff(a, b) {
    const d = [];
    if (a.bass !== b.bass) d.push(`bass ${b.bass}`);
    if (a.chords !== b.chords) d.push(`chords ${b.chords}`);
    if (a.harm !== b.harm) d.push(b.harm === 1 ? 'chord every bar' : 'chord every 2 bars');
    if (a.shaker !== b.shaker) d.push(b.shaker ? 'shaker in' : 'shaker out');
    if (a.ghost !== b.ghost) d.push(b.ghost ? '16th hats in' : '16th hats out');
    if (a.open !== b.open) d.push(b.open ? 'open hats' : 'closed hats');
    if (a.rate !== b.rate) d.push(`lead ${b.rate}ths`);
    return d;
  }

  _barStart(bar, sd) {
    const bip = bar % PHRASE;
    if (bar > 0 && bip === 0) this._commit(sd);
    if (bip === PHRASE - 2) this._plan();
    this._activity(bar);
    const pivot = this.pending && this.pending.type === 'key';
    let info, isNew, bars;
    if (bip === PHRASE - 1 && pivot) {
      // Last bar before a key change: the dominant 7th of the new key.
      const r = mod12(this.pending.to + 7);
      const sh = keySharps(this.pending.to, this.mode);
      info = { rootPc: r, semis: [r, r + 4, r + 7, r + 10], name: `${pcName(r, sh)}7`, roman: `V7 of ${pcName(this.pending.to, sh)}` };
      isNew = true;
      bars = 1;
    } else {
      const hr = this.pat.harm;
      const deg = this.prog[Math.floor(bip / hr) % this.prog.length];
      info = chordInfo(this.tonic, this.mode, deg, this.targets.seventh ? 4 : 3);
      isNew = bip % hr === 0 || !this.cur;
      bars = hr - (bip % hr);
      if (pivot && bip + bars > PHRASE - 1) bars = PHRASE - 1 - bip;
    }
    const voicing = isNew || !this.voicing ? voiceChord(info.semis, this.voicing) : this.voicing;
    this.voicing = voicing;
    this.cur = {
      ...info, voicing, isNew, bars, bar, bip,
      bass: 33 + mod12(info.rootPc - 9),
      fifth: mod12(info.semis[2] - info.semis[0]),
      pool: leadPool(voicing),
    };
  }

  _leadNote(sib) {
    const pool = this.cur.pool;
    const L = pool.length;
    const style = this.targets.leadStyle;
    const rate16 = this.pat.rate === 16;
    switch (style) {
      case 'arp-up':
      case 'sparkle': {
        if (!rate16 && sib % 2) return null;
        const i = rate16 ? sib : sib / 2;
        return pool[i % L] + (style === 'sparkle' ? 12 : 0);
      }
      case 'arp-updown': {
        if (!rate16 && sib % 2) return null;
        const seq = pool.concat(pool.slice(1, -1).reverse());
        return seq[(rate16 ? sib : sib / 2) % seq.length];
      }
      case 'sparse':
        return this.motif.sparse[sib] ? pool[this.motif.idx[sib] % L] : null;
      case 'motif':
      default:
        return this.motif.mask[sib] ? pool[this.motif.idx[sib] % L] : null;
    }
  }

  // Called by the engine for every 16th note.
  tick(step, t, sd) {
    const e = this.engine;
    const sib = step % 16;
    const bar = Math.floor(step / 16);
    const bip = bar % PHRASE;
    if (sib === 0) this._barStart(bar, sd);
    const P = this.pat;
    const A = this.parts;
    const fillBar = bip === PHRASE - 1 && this.fill && A.drums;
    const tail = fillBar && sib >= 12; // drop melodic parts on the last beat of a fill

    // Drums — once in, the kick doesn't stop until motion does; it's the runner's metronome.
    if (A.kick && sib % 4 === 0) e.kick(t, sib === 0 ? 1 : 0.9);
    if (A.drums) {
      if (sib === 0 && ((bip === 0 && this.lastFill) || this.crashNow)) e.crash(t, 0.45);
      if (fillBar) {
        if (sib === 0) e.riser(t, sd * 16);
        const roll = { 8: 0.35, 10: 0.45, 12: 0.55, 13: 0.62, 14: 0.75, 15: 0.9 }[sib];
        if (roll) e.clap(t, roll);
        else if (sib === 4) e.clap(t, 0.55 + 0.35 * this.energy);
      } else if (sib === 4 || sib === 12) {
        e.clap(t, 0.55 + 0.35 * this.energy);
      }
      if (sib % 4 === 2) e.hat(t, P.open ? 0.3 : 0.4, P.open);
      else if (P.ghost && sib % 2 === 1) e.hat(t, sib % 4 === 3 ? 0.16 : 0.12, false);
      if (P.shaker && sib % 4 !== 2) e.shaker(t, sib % 2 ? 0.16 : 0.1);
    }
    if (sib === 0) this.crashNow = false;

    // Bass
    const b = A.bass && BASS[P.bass][sib];
    if (b && !tail) {
      const semi = b.c === 'O' ? 12 : b.c === 'F' ? this.cur.fifth : 0;
      e.bass(t, this.cur.bass + semi, b.len * sd * 0.92, sib % 4 === 2 ? 0.85 : 0.7);
    }

    // Chords — a held pad unless the chord rhythm part is in.
    if (P.chords === 'pad' || !A.rhythm) {
      if (sib === 0 && (this.cur.isNew || this.padRetrigger)) {
        e.chord(t, this.cur.voicing, this.cur.bars * 16 * sd, 0.55, 'pad');
        this.padRetrigger = false;
      }
    } else {
      const c = STABS[P.chords][sib];
      if (c && !tail) e.chord(t, this.cur.voicing, c.len * sd, 0.6, 'stab');
      if (sib === 15) this.padRetrigger = true; // if the rhythm leaves, restart the pad on the next bar
    }

    // Lead
    if (A.lead && this.leadOn && !(fillBar && sib >= 14)) {
      const n = this._leadNote(sib);
      if (n != null) {
        const dur = sd * (P.rate === 16 ? 1 : 2);
        e.lead(t, n, dur, sib % 4 === 2 ? 0.6 : 0.48, this.targets.leadStyle);
      }
    }
  }

  // Human-readable summary for the UI.
  layersText() {
    const P = this.pat;
    if (!P) return '';
    const A = this.parts;
    const drums = A.kick ? ['kick'] : [];
    if (A.drums) {
      drums.push('clap', P.open ? 'open hats' : 'hats');
      if (P.ghost) drums.push('16th hats');
      if (P.shaker) drums.push('shaker');
    }
    const chords = A.rhythm ? P.chords : 'pad';
    const lead = !A.lead ? 'out' : this.leadOn ? `${LEAD_NAMES[this.targets.leadStyle] || 'lead'} (${P.rate}ths)` : 'resting';
    return `Drums: ${drums.join(', ') || 'out'} · Bass: ${A.bass ? P.bass : 'out'} · Chords: ${chords}${P.harm === 1 ? ' (1/bar)' : ''} · Lead: ${lead}`;
  }
}
