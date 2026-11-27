// Context sources (time, location, weather, GPS speed) and the rules that turn
// them into musical targets. Every rule lives in the tables/functions below.

export const PHASES = ['dawn', 'morning', 'midday', 'afternoon', 'dusk', 'evening', 'night'];
export const WEATHERS = ['clear', 'cloudy', 'fog', 'rain', 'snow', 'storm'];

// b = brightness contribution, e = base energy
export const PHASE_RULES = {
  dawn: { b: 0.6, e: 0.45 },
  morning: { b: 0.74, e: 0.55 },
  midday: { b: 0.8, e: 0.65 },
  afternoon: { b: 0.72, e: 0.6 },
  dusk: { b: 0.5, e: 0.55 },
  evening: { b: 0.38, e: 0.55 },
  night: { b: 0.18, e: 0.5 },
};

// b/e = brightness/energy adjustment, rev/dly = reverb/delay amount,
// lead = melodic style, atmos = weather noise bed, pad = prefer sustained chords
export const WEATHER_RULES = {
  clear: { b: 0.08, e: 0.05, rev: 0.2, dly: 0.2, lead: 'arp-updown', atmos: null },
  cloudy: { b: -0.08, e: 0, rev: 0.3, dly: 0.25, lead: 'arp-up', atmos: null },
  fog: { b: -0.14, e: -0.05, rev: 0.6, dly: 0.35, lead: 'sparse', atmos: 'wind', amt: 0.3, pad: true },
  rain: { b: -0.2, e: -0.03, rev: 0.45, dly: 0.5, lead: 'motif', atmos: 'rain', amt: 0.5, pad: true },
  snow: { b: 0.14, e: -0.05, rev: 0.55, dly: 0.45, lead: 'sparkle', atmos: 'snow', amt: 0.4, pad: true },
  storm: { b: -0.32, e: 0.15, rev: 0.35, dly: 0.3, lead: 'motif', atmos: 'storm', amt: 0.6, bass: 'rolling' },
};

// Brightness → mode (index into theory.MODES, brightest first)
export const MODE_THRESHOLDS = [0.93, 0.72, 0.57, 0.42, 0.24]; // Lydian, Major, Mixolydian, Dorian, Minor, else Phrygian

export function weatherKind(code) {
  if (code == null) return null;
  if (code <= 1) return 'clear';
  if (code <= 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  return 'rain'; // drizzle, rain, freezing rain, showers
}

const hours = (d) => d.getHours() + d.getMinutes() / 60;

export function phaseOf(now, sun) {
  const h = hours(now);
  if (sun && !isNaN(sun.rise) && !isNaN(sun.set)) {
    const r = hours(sun.rise);
    const s = hours(sun.set);
    const noon = (r + s) / 2;
    if (h < r - 0.75) return 'night';
    if (h < r + 0.75) return 'dawn';
    if (h < noon - 1.5) return 'morning';
    if (h < noon + 1.5) return 'midday';
    if (h < s - 0.75) return 'afternoon';
    if (h < s + 0.75) return 'dusk';
    if (h < s + 3) return 'evening';
    return 'night';
  }
  if (h < 5) return 'night';
  if (h < 7) return 'dawn';
  if (h < 11) return 'morning';
  if (h < 14) return 'midday';
  if (h < 17) return 'afternoon';
  if (h < 19) return 'dusk';
  if (h < 22) return 'evening';
  return 'night';
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Turn the current context into musical targets for the conductor.
export function deriveTargets(state, bpm, ov) {
  const autoPhase = phaseOf(new Date(), state.sun);
  const autoWx = state.weather ? state.weather.kind : 'clear';
  const phase = ov.phase !== 'auto' ? ov.phase : autoPhase;
  const weather = ov.weather !== 'auto' ? ov.weather : autoWx;
  const P = PHASE_RULES[phase];
  const W = WEATHER_RULES[weather];
  const temp = state.weather ? state.weather.temp : 15;
  const wind = state.weather ? state.weather.wind : 0;
  const speed = state.speed;

  const brightness = clamp(P.b + W.b + clamp((temp - 15) / 25, -1, 1) * 0.08, 0, 1);
  let mode = MODE_THRESHOLDS.findIndex((th) => brightness >= th);
  if (mode < 0) mode = 5;

  let energy = P.e + W.e + clamp((bpm - 115) / 60, -0.3, 1) * 0.3 + ov.energyBias;
  if (speed != null) energy += speed > 4 ? 0.12 : speed > 3 ? 0.08 : 0;
  if (wind > 30) energy += 0.05;
  energy = clamp(energy, 0.05, 1);

  const night = phase === 'night' || phase === 'evening';
  let lead = W.lead;
  if (phase === 'night' && weather === 'clear') lead = 'motif';
  let atmos = W.atmos;
  let atmosAmt = W.amt || 0;
  if (!atmos && wind > 30) { atmos = 'wind'; atmosAmt = 0.3; }

  return {
    phase, weather, temp, mode, energy, brightness,
    tone: clamp(0.2 + brightness * 0.55 + energy * 0.25, 0.1, 1),
    reverb: W.rev + (night ? 0.1 : 0),
    delay: W.dly,
    leadStyle: lead,
    seventh: brightness < 0.5,
    padMood: !!W.pad || (phase === 'night' && energy < 0.6),
    bassStyle: W.bass || null,
    atmos, atmosAmt,
    auto: { phase: autoPhase, weather: state.weather ? autoWx : null },
  };
}

// Location → seed for the home key and lead motif (rounded to ~10 km).
export function seedFrom(lat, lon) {
  const s = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function distKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180 * Math.cos((a.lat * Math.PI) / 180);
  return R * Math.hypot(dLat, dLon);
}

export class ContextSource {
  constructor(onUpdate) {
    this.onUpdate = onUpdate;
    this.state = { pos: null, posStatus: 'off', speed: null, weather: null, wxStatus: 'waiting for location', sun: null };
    this.lastWxAt = 0;
    this.lastWxPos = null;
    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    if (!('geolocation' in navigator)) {
      this.state.posStatus = 'unavailable';
    } else {
      this.state.posStatus = 'requesting';
      navigator.geolocation.watchPosition(
        (p) => this._pos(p),
        (err) => { this.state.posStatus = err.code === 1 ? 'denied' : 'unavailable'; this.onUpdate(); },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
      );
    }
    setInterval(() => { this._maybeWeather(); this.onUpdate(); }, 60000);
    this.onUpdate();
  }

  _pos(p) {
    const { latitude, longitude, speed, accuracy } = p.coords;
    this.state.pos = { lat: latitude, lon: longitude, acc: accuracy };
    this.state.speed = speed != null && !isNaN(speed) ? speed : null;
    this.state.posStatus = 'ok';
    this._maybeWeather();
    this.onUpdate();
  }

  async _maybeWeather() {
    const pos = this.state.pos;
    if (!pos || this.fetching) return;
    const moved = this.lastWxPos ? distKm(this.lastWxPos, pos) : Infinity;
    if (Date.now() - this.lastWxAt < 15 * 60e3 && moved < 5) return;
    this.fetching = true;
    this.lastWxAt = Date.now();
    this.lastWxPos = { ...pos };
    this.state.wxStatus = 'loading';
    try {
      // Coordinates rounded to ~1 km before leaving the device.
      const url = 'https://api.open-meteo.com/v1/forecast'
        + `?latitude=${pos.lat.toFixed(2)}&longitude=${pos.lon.toFixed(2)}`
        + '&current=temperature_2m,weather_code,wind_speed_10m,cloud_cover,is_day'
        + '&daily=sunrise,sunset&timezone=auto&forecast_days=1';
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status);
      const j = await r.json();
      const c = j.current;
      this.state.weather = {
        code: c.weather_code, kind: weatherKind(c.weather_code),
        temp: c.temperature_2m, wind: c.wind_speed_10m, cloud: c.cloud_cover,
      };
      this.state.sun = { rise: new Date(j.daily.sunrise[0]), set: new Date(j.daily.sunset[0]) };
      this.state.wxStatus = 'ok';
    } catch (e) {
      this.state.wxStatus = 'error';
      this.lastWxAt = Date.now() - 13 * 60e3; // retry in ~2 min
    } finally {
      this.fetching = false;
      this.onUpdate();
    }
  }
}
