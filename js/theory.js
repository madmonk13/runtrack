// Music theory helpers: modes, diatonic chords, voice leading.

export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const SHARP_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
export const mod12 = (n) => ((n % 12) + 12) % 12;
// sharps: true/false to spell for a key signature, undefined for neutral spelling.
export const pcName = (pc, sharps) =>
  (sharps === undefined ? NOTE_NAMES : sharps ? SHARP_NAMES : FLAT_NAMES)[mod12(pc)];

// Modes ordered brightest → darkest. Each neighbour differs from the next by exactly
// one note, which is the same as moving the key signature one step around the
// circle of fifths (up a 5th when getting brighter, up a 4th when getting darker).
export const MODES = [
  { name: 'Lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'Minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
];

// Semitones from the tonic up to the parent major key of each mode.
export const PARENT_OFFSET = [7, 0, 5, 10, 3, 8];

// Does this key's signature use sharps? (parent majors C G D A E B F♯)
export function keySharps(tonic, mode) {
  return [0, 7, 2, 9, 4, 11, 6].includes(mod12(tonic + PARENT_OFFSET[mode]));
}

const MAJOR = MODES[1].steps;
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

export function degreeSemi(mode, deg) {
  const s = MODES[mode].steps;
  return s[((deg % 7) + 7) % 7] + 12 * Math.floor(deg / 7);
}

// Diatonic chord built by stacking thirds on a scale degree (0-based).
export function chordInfo(tonic, mode, deg, size = 3) {
  const rel = [];
  for (let k = 0; k < size; k++) rel.push(degreeSemi(mode, deg + 2 * k));
  const iv = rel.map((x) => x - rel[0]);
  const q = iv[1] === 4 ? (iv[2] === 8 ? 'aug' : 'maj') : iv[2] === 6 ? 'dim' : 'min';
  const d = deg % 7;
  const acc = degreeSemi(mode, d) - MAJOR[d];
  let numeral = ROMAN[d];
  if (q === 'min' || q === 'dim') numeral = numeral.toLowerCase();
  let suffix = { maj: '', min: 'm', dim: '°', aug: '+' }[q];
  let rsuf = q === 'dim' ? '°' : q === 'aug' ? '+' : '';
  if (size >= 4) {
    if (q === 'maj') suffix = rsuf = iv[3] === 11 ? 'maj7' : '7';
    else if (q === 'min') { suffix = 'm7'; rsuf = '7'; }
    else if (q === 'dim') { suffix = 'm7♭5'; rsuf = 'ø7'; }
  }
  const rootPc = mod12(tonic + rel[0]);
  return {
    rootPc,
    semis: rel.map((x) => tonic + x),
    name: pcName(rootPc, keySharps(tonic, mode)) + suffix,
    roman: (acc < 0 ? '♭' : acc > 0 ? '♯' : '') + numeral + rsuf,
  };
}

// Choose the inversion/octave of a chord that moves least from the previous voicing.
export function voiceChord(semis, prev, lo = 52, hi = 76) {
  const pcs = semis.map(mod12);
  const n = pcs.length;
  const center = (lo + hi) / 2;
  const prevMean = prev && prev.length ? prev.reduce((a, b) => a + b, 0) / prev.length : null;
  let best = null;
  let bestScore = Infinity;
  for (let inv = 0; inv < n; inv++) {
    const order = pcs.slice(inv).concat(pcs.slice(0, inv));
    for (let base = lo; base <= hi; base++) {
      if (mod12(base) !== order[0]) continue;
      const v = [base];
      for (let k = 1; k < n; k++) {
        let x = v[k - 1] + 1;
        while (mod12(x) !== order[k]) x++;
        v.push(x);
      }
      if (v[n - 1] > hi) continue;
      const mean = v.reduce((a, b) => a + b, 0) / n;
      let score = Math.abs(mean - center) * 0.3;
      if (prev && prev.length === n) score += v.reduce((a, x, i) => a + Math.abs(x - prev[i]), 0);
      else if (prevMean != null) score += Math.abs(mean - prevMean) * n;
      if (score < bestScore) { bestScore = score; best = v; }
    }
  }
  return best;
}

// Chord tones spread across two octaves for the arp / lead.
export function leadPool(voicing, lo = 67, span = 24) {
  const pcs = new Set(voicing.map(mod12));
  const out = [];
  for (let m = lo; m < lo + span; m++) if (pcs.has(mod12(m))) out.push(m);
  return out;
}

export function modeChangeText(tonic, from, to) {
  const a = MODES[from].steps;
  const b = MODES[to].steps;
  const i = a.findIndex((x, k) => x !== b[k]);
  const sf = keySharps(tonic, from);
  const sto = keySharps(tonic, to);
  const note = i >= 0 ? `${pcName(tonic + a[i], sf)}→${pcName(tonic + b[i], sto)}` : '';
  const pf = mod12(tonic + PARENT_OFFSET[from]);
  const pt = mod12(tonic + PARENT_OFFSET[to]);
  const dir = mod12(pt - pf) === 7 ? 'up a 5th' : 'up a 4th';
  return `${note}, key signature ${pcName(pf, sf)} → ${pcName(pt, sto)} major (${dir})`;
}

// Signed number of fifths from key a to key b (-5..6).
export function fifthsFrom(a, b) {
  const n = mod12((b - a) * 7);
  return n > 6 ? n - 12 : n;
}
