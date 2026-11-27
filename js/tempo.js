// Step detection from the accelerometer, and cadence averaging.

export class StepDetector {
  constructor(onStep) {
    this.onStep = onStep;
    this.sensitivity = 1;
    this.g = null;         // slow gravity estimate (magnitude)
    this.s = 0;            // smoothed, gravity-removed signal
    this.pow = 1;          // running signal power for an adaptive threshold
    this.armed = true;
    this.peak = 0;
    this.peakT = 0;
    this.last = 0;
    this.interval = 0.5;   // running step interval, used to reject double bumps
    this.events = 0;
    this.N = 300;          // ~5 s of samples at 60 Hz
    this.trace = new Float32Array(this.N);
    this.thTrace = new Float32Array(this.N);
    this.stepTrace = new Uint8Array(this.N);
    this.idx = 0;
  }

  handle(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    this.events++;
    const t = performance.now() / 1000;
    const m = Math.hypot(a.x, a.y, a.z);
    if (this.g == null) this.g = m;
    this.g += (m - this.g) * 0.02;
    this.s += (m - this.g - this.s) * 0.3;
    this.pow += (this.s * this.s - this.pow) * 0.01;
    const th = Math.max(0.5, Math.sqrt(this.pow) * 0.9) / this.sensitivity;

    let stepped = 0;
    if (this.armed) {
      if (this.s > th) {
        if (this.s > this.peak) { this.peak = this.s; this.peakT = t; }
      } else if (this.peak > 0) {
        // Signal fell back under the threshold: the peak is complete.
        const gap = this.peakT - this.last;
        const minGap = Math.max(0.25, this.interval * 0.55);
        if (gap >= minGap) {
          if (gap < 1.5) this.interval += (gap - this.interval) * 0.3;
          this.last = this.peakT;
          this.onStep(this.peakT);
          stepped = 1;
          this.armed = false;
        }
        this.peak = 0;
      }
    } else if (this.s < 0) {
      this.armed = true;
    }

    this.trace[this.idx] = this.s;
    this.thTrace[this.idx] = th;
    this.stepTrace[this.idx] = stepped;
    this.idx = (this.idx + 1) % this.N;
  }
}

// Holds step (or tap) timestamps and produces an averaged BPM.
export class CadenceTracker {
  constructor(gapReset = 2) {
    this.times = [];
    this.gapReset = gapReset;
  }

  get last() { return this.times.length ? this.times[this.times.length - 1] : 0; }

  add(t) {
    if (this.times.length && t - this.last > this.gapReset) this.times = [];
    this.times.push(t);
    if (this.times.length > 64) this.times.shift();
  }

  // Average over the last `win` intervals (win = measures * 4 beats).
  // Outliers more than 18% off the median are discarded before averaging.
  estimate(win) {
    const ts = this.times;
    const iv = [];
    for (let i = ts.length - 1; i > 0 && iv.length < win; i--) {
      const d = ts[i] - ts[i - 1];
      if (d >= 0.25 && d <= 1.5) iv.push(d);
    }
    if (iv.length < 4) return { n: iv.length, bpm: null };
    const sorted = [...iv].sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    const kept = iv.filter((d) => Math.abs(d - med) / med <= 0.18);
    if (kept.length < 3) return { n: iv.length, bpm: null };
    const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
    return { n: iv.length, bpm: 60 / mean };
  }
}
