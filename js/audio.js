// Web Audio engine: lookahead clock with tempo ramps, synth voices, mixer and FX.

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class Engine {
  constructor() {
    this.ctx = null;
    this.bpm = 120;
    this.targetBpm = 120;
    this.ramp = null;
    this.step = 0;
    this.nextTime = 0;
    this.timer = null;
    this.playing = false;
    this.lookahead = 0.15;
    this.sequencer = null; // { tick(step, time, stepDur) }
    this.onBar = null;     // (barIndex, time) — called before the bar's first step is scheduled
    this.onStep = null;    // (step, time, bpm)
    this.brightness = 0.6;
    this.duckDepth = 0.45;
  }

  init(ctx) {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = ctx || new AC({ latencyHint: 'playback' });
    this._build();
  }

  _build() {
    const c = this.ctx;
    const gain = (v) => { const g = c.createGain(); g.gain.value = v; return g; };

    this.master = gain(0.8);
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -12;
    this.comp.knee.value = 6;
    this.comp.ratio.value = 4;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.18;
    this.master.connect(this.comp).connect(c.destination);
    this.analyser = c.createAnalyser();
    this.analyser.fftSize = 1024;
    this.comp.connect(this.analyser);

    this.layers = {};
    for (const n of ['drums', 'bass', 'chords', 'lead', 'atmos']) this.layers[n] = gain(0.8);

    // Everything melodic goes through the sidechain "duck" so it pumps with the kick.
    this.duck = gain(1);
    this.duck.connect(this.master);
    this.toneFilter = c.createBiquadFilter();
    this.toneFilter.type = 'lowpass';
    this.toneFilter.frequency.value = 4000;
    this.toneFilter.Q.value = 0.5;
    this.toneFilter.connect(this.duck);

    this.layers.drums.connect(this.master);
    this.layers.bass.connect(this.duck);
    this.layers.chords.connect(this.toneFilter);
    this.layers.lead.connect(this.toneFilter);
    this.layers.atmos.connect(this.master);

    // Reverb
    this.reverbIn = gain(1);
    this.convolver = c.createConvolver();
    this.convolver.buffer = this._impulse(2.8);
    this.reverbOut = gain(0.3);
    this.reverbIn.connect(this.convolver).connect(this.reverbOut).connect(this.duck);

    // Tempo-synced dotted-eighth delay
    this.delayIn = gain(1);
    this.delay = c.createDelay(2);
    this.delay.delayTime.value = 0.375;
    this.feedback = gain(0.38);
    this.delayTone = c.createBiquadFilter();
    this.delayTone.type = 'lowpass';
    this.delayTone.frequency.value = 3200;
    this.delayOut = gain(0.2);
    this.delayIn.connect(this.delay);
    this.delay.connect(this.delayTone);
    this.delayTone.connect(this.feedback).connect(this.delay);
    this.delayTone.connect(this.delayOut);
    this.delayOut.connect(this.duck);
    this.delayOut.connect(this.reverbIn);

    // Sends
    this.layers.chords.connect(gain(0.45)).connect(this.reverbIn);
    this.layers.lead.connect(gain(0.35)).connect(this.reverbIn);
    this.layers.lead.connect(gain(1)).connect(this.delayIn);

    // Noise
    const len = c.sampleRate * 4;
    this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // Weather atmosphere bed: looping noise → filter (with slow LFO) → gain
    this.atmosFilter = c.createBiquadFilter();
    this.atmosGain = gain(0);
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.connect(this.atmosFilter).connect(this.atmosGain).connect(this.layers.atmos);
    src.start();
    this.lfo = c.createOscillator();
    this.lfo.frequency.value = 0.12;
    this.lfoGain = gain(0);
    this.lfo.connect(this.lfoGain).connect(this.atmosFilter.frequency);
    this.lfo.start();
    this.atmosType = null;
  }

  _impulse(sec) {
    const c = this.ctx;
    const len = Math.floor(c.sampleRate * sec);
    const buf = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    return buf;
  }

  // ---------------- clock ----------------

  start(bpm) {
    const c = this.ctx;
    c.resume();
    this.bpm = this.targetBpm = bpm;
    this.ramp = null;
    this.step = 0;
    this.nextTime = c.currentTime + 0.1;
    const g = this.master.gain;
    g.cancelScheduledValues(c.currentTime);
    g.setValueAtTime(0, c.currentTime);
    g.linearRampToValueAtTime(0.8, c.currentTime + 0.05);
    this.playing = true;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.scheduleUntil(this.ctx.currentTime + this.lookahead), 25);
    this.scheduleUntil(c.currentTime + this.lookahead);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(0, now, 0.05);
    this.atmosGain.gain.setTargetAtTime(0, now, 0.1);
  }

  // Change tempo, gliding linearly over `bars` bars starting at the next scheduled step.
  setTempo(bpm, bars) {
    this.targetBpm = bpm;
    if (bars <= 0) { this.bpm = bpm; this.ramp = null; }
    else this.ramp = { from: this.bpm, to: bpm, start: this.step, len: bars * 16 };
  }

  scheduleUntil(limit) {
    while (this.nextTime < limit) {
      const s = this.step;
      if (s % 16 === 0 && this.onBar) this.onBar(s / 16, this.nextTime);
      if (this.ramp) {
        const k = Math.min(1, (s - this.ramp.start) / this.ramp.len);
        this.bpm = this.ramp.from + (this.ramp.to - this.ramp.from) * k;
        if (k >= 1) this.ramp = null;
      }
      if (s % 16 === 0) {
        this.delay.delayTime.setTargetAtTime(Math.min(1.9, 0.75 * 60 / this.bpm), this.nextTime, 0.05);
      }
      const sd = 60 / this.bpm / 4;
      if (this.sequencer) this.sequencer.tick(s, this.nextTime, sd);
      if (this.onStep) this.onStep(s, this.nextTime, this.bpm);
      this.nextTime += sd;
      this.step++;
    }
  }

  // ---------------- tone / mix ----------------

  setLayer(name, v) {
    if (this.layers) this.layers[name].gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  setTone({ brightness, reverb, delay, atmos, atmosAmt, duck }, glide) {
    const now = this.ctx.currentTime;
    const tc = Math.max(0.05, glide);
    this.brightness = brightness;
    this.duckDepth = duck;
    this.toneFilter.frequency.setTargetAtTime(500 + brightness * brightness * 9000, now, tc);
    this.reverbOut.gain.setTargetAtTime(0.12 + reverb * 0.8, now, tc);
    this.delayOut.gain.setTargetAtTime(delay * 0.6, now, tc);

    const A = {
      rain: { type: 'bandpass', f: 2500, q: 0.6, lfo: 0, rate: 0.1, g: 0.1 },
      storm: { type: 'lowpass', f: 450, q: 0.7, lfo: 250, rate: 0.08, g: 0.35 },
      wind: { type: 'bandpass', f: 700, q: 1.6, lfo: 450, rate: 0.12, g: 0.14 },
      snow: { type: 'highpass', f: 7000, q: 0.5, lfo: 0, rate: 0.1, g: 0.035 },
    }[atmos];
    if (!A) { this.atmosGain.gain.setTargetAtTime(0, now, tc); this.atmosType = null; return; }
    if (atmos !== this.atmosType) {
      // Swap filter settings while the bed is faded down, then fade back in.
      this.atmosGain.gain.setTargetAtTime(0, now, 0.3);
      const swap = now + 1.5;
      // Filter type can't be automated, so switch it once the bed has faded out.
      if (this.atmosType) setTimeout(() => { this.atmosFilter.type = A.type; }, 1300);
      else this.atmosFilter.type = A.type;
      this.atmosFilter.frequency.setValueAtTime(A.f, swap);
      this.atmosFilter.Q.setValueAtTime(A.q, swap);
      this.lfoGain.gain.setValueAtTime(A.lfo, swap);
      this.lfo.frequency.setValueAtTime(A.rate, swap);
      this.atmosGain.gain.setTargetAtTime(A.g * atmosAmt, swap, tc);
      this.atmosType = atmos;
    } else {
      this.atmosGain.gain.setTargetAtTime(A.g * atmosAmt, now, tc);
    }
  }

  _duck(t) {
    const g = this.duck.gain;
    const beat = 60 / this.bpm;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(1 - this.duckDepth, t, 0.004);
    g.setTargetAtTime(1, t + 0.03, beat * 0.22);
  }

  _noise(t, dur) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    s.loop = true;
    s.start(t, Math.random() * 3);
    s.stop(t + dur + 0.05);
    return s;
  }

  _filter(type, f, q = 1) {
    const b = this.ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  }

  // ---------------- drums ----------------

  kick(t, v = 1) {
    const c = this.ctx;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(52, t + 0.07);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.3);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.003);
    g.gain.setValueAtTime(v, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.42);
    o.connect(g).connect(this.layers.drums);
    o.start(t);
    o.stop(t + 0.45);

    const n = this._noise(t, 0.012);
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.25 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
    n.connect(this._filter('highpass', 1800)).connect(ng).connect(this.layers.drums);
    this._duck(t);
  }

  clap(t, v = 0.8) {
    const c = this.ctx;
    const n = this._noise(t, 0.3);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    for (let i = 0; i < 3; i++) {
      const tt = t + i * 0.011;
      g.gain.setValueAtTime(v, tt);
      g.gain.exponentialRampToValueAtTime(v * 0.15, tt + 0.009);
    }
    g.gain.setValueAtTime(v * 0.9, t + 0.034);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    n.connect(this._filter('bandpass', 1300, 0.9)).connect(g).connect(this.layers.drums);
    const s = c.createGain();
    s.gain.value = 0.25;
    g.connect(s).connect(this.reverbIn);
  }

  hat(t, v = 0.4, open = false) {
    const c = this.ctx;
    const dur = open ? 0.3 : 0.045;
    const n = this._noise(t, dur);
    const g = c.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(this._filter('highpass', 7500)).connect(g).connect(this.layers.drums);
  }

  shaker(t, v = 0.15) {
    const c = this.ctx;
    const n = this._noise(t, 0.07);
    const g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
    n.connect(this._filter('bandpass', 5500, 1.5)).connect(g).connect(this.layers.drums);
  }

  crash(t, v = 0.5) {
    const c = this.ctx;
    const n = this._noise(t, 1.8);
    const g = c.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.8);
    n.connect(this._filter('highpass', 3500)).connect(g).connect(this.layers.drums);
    const s = c.createGain();
    s.gain.value = 0.4;
    g.connect(s).connect(this.reverbIn);
  }

  riser(t, dur) {
    const c = this.ctx;
    const n = this._noise(t, dur);
    const f = this._filter('bandpass', 400, 3);
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(7000, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16, t + dur);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.04);
    n.connect(f).connect(g).connect(this.layers.drums);
    const s = c.createGain();
    s.gain.value = 0.3;
    g.connect(s).connect(this.reverbIn);
  }

  // ---------------- tonal voices ----------------

  bass(t, midi, dur, v = 0.7) {
    const c = this.ctx;
    const f = mtof(midi);
    dur = Math.max(0.05, dur);
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    const sub = c.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = f;
    const lp = this._filter('lowpass', 200, 4);
    const base = 140 + this.brightness * 420;
    lp.frequency.setValueAtTime(base + 500 + this.brightness * 1600, t);
    lp.frequency.setTargetAtTime(base, t + 0.005, 0.05);
    const g = c.createGain();
    const amp = v * 0.45;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.004);
    g.gain.setValueAtTime(amp, t + dur - 0.02);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.03);
    const sg = c.createGain();
    sg.gain.value = 0.7;
    o.connect(lp).connect(g);
    sub.connect(sg).connect(g);
    g.connect(this.layers.bass);
    o.start(t); sub.start(t);
    o.stop(t + dur + 0.06); sub.stop(t + dur + 0.06);
  }

  chord(t, notes, dur, v = 0.5, style = 'stab') {
    const c = this.ctx;
    const pad = style === 'pad';
    const lp = this._filter('lowpass', 1000, pad ? 0.7 : 2);
    if (pad) {
      lp.frequency.value = 900 + this.brightness * 2200;
    } else {
      lp.frequency.setValueAtTime(1500 + this.brightness * 4500, t);
      lp.frequency.setTargetAtTime(500 + this.brightness * 800, t, 0.06);
    }
    const g = c.createGain();
    const per = (v * 0.16) / Math.sqrt(notes.length);
    const atk = pad ? Math.min(0.6, dur * 0.3) : 0.004;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(per, t + atk);
    let end;
    if (pad) {
      g.gain.setValueAtTime(per, t + dur);
      g.gain.setTargetAtTime(0, t + dur, 0.3);
      end = t + dur + 1.6;
    } else {
      const tc = Math.max(0.03, dur * 0.35);
      g.gain.setTargetAtTime(0, t + atk, tc);
      end = t + atk + tc * 7;
    }
    lp.connect(g).connect(this.layers.chords);
    for (const m of notes) {
      for (const det of [-8, 8]) {
        const o = c.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = mtof(m);
        o.detune.value = det + (Math.random() - 0.5) * 4;
        o.connect(lp);
        o.start(t);
        o.stop(end);
      }
    }
  }

  lead(t, midi, dur, v = 0.5, style = 'arp') {
    const c = this.ctx;
    const sparkle = style === 'sparkle';
    const o = c.createOscillator();
    o.type = sparkle ? 'triangle' : this.brightness > 0.55 ? 'sawtooth' : 'square';
    o.frequency.value = mtof(midi);
    const lp = this._filter('lowpass', 2000, 3);
    lp.frequency.setValueAtTime(1200 + this.brightness * 6000, t);
    lp.frequency.setTargetAtTime(400 + this.brightness * 1200, t, 0.05);
    const g = c.createGain();
    const amp = v * 0.14;
    const tc = Math.max(0.04, dur * (sparkle ? 0.8 : 0.5));
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.003);
    g.gain.setTargetAtTime(0, t + 0.01, tc);
    o.connect(lp).connect(g).connect(this.layers.lead);
    o.start(t);
    o.stop(t + 0.01 + tc * 7);
  }
}
