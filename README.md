# Runtrack

A phone web app that measures your step cadence with the motion sensor and generates
four-on-the-floor electronic music at your pace, with drums, bass, chords and a lead
(arps or motifs). Time of day, weather, temperature, wind, GPS speed and location
shape the harmony and arrangement.

No build step, dependencies or API keys. It's plain ES modules, Web Audio, and Open-Meteo for weather.

## Demo

**[madmonk13.github.io/runtrack](https://madmonk13.github.io/runtrack/)**

Open it on your phone and press **Start**. On iOS, Start asks for motion permission. The app
keeps the screen awake while it plays, because iOS suspends web audio and sensors when the
screen locks. On a desktop there's no motion sensor, so use **TAP** (or the `T` key) to set
the pace.

### Pocket mode

Browsers stop sending motion events to a page once the phone is locked, so locking the phone
stops tempo sync. While music plays, tap **Pocket mode** instead of locking. It blacks out the
screen (on OLED phones those pixels are off), keeps the wake lock, and ignores touches, so the
phone can go in a pocket with the sensor still running. To exit, **hold anywhere for 1.5 s**
(`Esc` on a desktop). A press that moves, or a second touch, cancels the hold. On Android it
also goes fullscreen. If the browser won't grant a wake lock, a note says so; raise Auto-Lock in
the phone's settings.

## Files

| File | Role |
|---|---|
| `js/tempo.js` | Step detection from the accelerometer, and cadence averaging |
| `js/audio.js` | Web Audio clock with tempo glides, synth voices, sidechain, reverb/delay, weather bed |
| `js/conductor.js` | Harmony, arrangement, and *when/how* changes happen |
| `js/context.js` | Time/location/weather sources and all context → music rules |
| `js/theory.js` | Modes, diatonic chords, voice leading |
| `js/main.js` | UI, settings, tempo-sync controller |

`window.runtrack` exposes the engine and conductor in the console for debugging.

## Tempo sync

1. Steps are timestamped by an adaptive peak detector. Steps closer together than 55% of the
   running interval are rejected as double bumps.
2. Pace is the mean of the last *N measures × 4* step intervals. Intervals more than 18% off
   the median are dropped first, and at least 4 intervals are needed.
3. At every bar line, if |pace − music BPM| ≥ **threshold** for **confirm + 1** consecutive
   bar checks, the tempo changes. It glides linearly over **glide** bars, starting on a downbeat.
4. If no steps arrive for 3 s (or taps for 4 s), the tempo holds. Taps override motion
   while they're fresh. Results are clamped to min/max BPM. "Steps per beat" handles a sensor that
   only catches every other step.

## Motion starts and stops

- **No motion means pad only.** Playback starts with just the held pad. Phrases and key/mode
  changes keep running underneath.
- **Steps detected** (fresh steps, but fewer than 4 averaged intervals): it keeps waiting.
- **Pace established:** while only the pad is playing, the tempo jumps straight to your pace,
  ignoring the threshold, because there's no beat to glide. Then parts enter one group at a time,
  every *Build / fade pace* bars (default 4):
  **kick → drums + bass → lead + chord rhythm** (stabs replace the held pad). A crash marks the
  drums' entry.
- **Motion stops** (no steps for 3 s, or taps for 4 s): nothing changes for
  *Wait after motion stops* bars (default 4). Then parts leave in this order:
  **drums (incl. kick) → bass → lead + chord rhythm**, and the pad restarts right away.
- If motion comes back mid-fade, it builds back up from wherever it is, starting with the kick on
  the next bar.
- Fills, risers and crashes only play while the drums are in.

## How changes are made musical

- Harmonic and arrangement changes **only happen at 8-bar phrase boundaries**. They're decided
  at bar 7 and applied at bar 1 of the next phrase.
- A phrase with a pending change ends in a **fill bar**: a riser, a clap roll, and bass/chords
  dropping out on the last beat. A crash then lands on the new downbeat. While you're moving
  the kick never stops.
- **Only one harmonic change per phrase.**
- **Mode changes** step through the modes one neighbour at a time:
  Lydian ↔ Major ↔ Mixolydian ↔ Dorian ↔ Minor ↔ Phrygian.
  Each step changes exactly one note and moves the key signature **up a 5th (brighter) or up a
  4th (darker)**. The tonic stays put.
- **Key changes** always move the tonic **up a 4th or up a 5th**. The last bar before the change
  plays the **V7 of the new key** as a pivot.
- **Energy** moves at most 20% per phrase. Layers are added or removed only at phrase
  boundaries.
- **Filter, reverb, delay and weather atmosphere** glide over about a third of a phrase rather than switching.
- If location changes the home key, nothing jumps. The new motif starts at the next phrase,
  and later key changes drift toward the new home by 4ths and 5ths.

## Context rules

### Inputs
| Input | Source | Fallback |
|---|---|---|
| Time of day | Sunrise/sunset from Open-Meteo for your location | Clock hours |
| Weather, temperature, wind | Open-Meteo, refreshed every 15 min or after moving 5 km | Clear, 15 °C, no wind |
| Speed | GPS `coords.speed` | ignored |
| Location seed | lat/lon rounded to 0.1° (~10 km) | fixed default |
| Tempo | Current music BPM | 120 |

Coordinates sent to Open-Meteo are rounded to 0.01° (~1 km). Time of day and weather can be
overridden manually in the Context card.

### Time-of-day phase
With sun data: night (until sunrise − 45 min), dawn (± 45 min of sunrise), morning, midday
(± 1.5 h of solar noon), afternoon, dusk (± 45 min of sunset), evening (until sunset + 3 h),
night. Without sun data: < 5 night, < 7 dawn, < 11 morning, < 14 midday, < 17 afternoon,
< 19 dusk, < 22 evening, else night.

### Weather category (WMO code)
0–1 clear · 2–3 cloudy · 45/48 fog · 71–77, 85–86 snow · 95–99 storm · everything else
(drizzle, rain, showers) rain.

### Brightness → mode
`brightness = phase.b + weather.b + clamp((temp − 15) / 25, −1, 1) × 0.08`

| Phase | b | base energy |
|---|---|---|
| dawn | 0.60 | 0.45 |
| morning | 0.74 | 0.55 |
| midday | 0.80 | 0.65 |
| afternoon | 0.72 | 0.60 |
| dusk | 0.50 | 0.55 |
| evening | 0.38 | 0.55 |
| night | 0.18 | 0.50 |

| Brightness | Mode |
|---|---|
| ≥ 0.93 | Lydian |
| ≥ 0.72 | Major |
| ≥ 0.57 | Mixolydian |
| ≥ 0.42 | Dorian |
| ≥ 0.24 | Minor |
| below | Phrygian |

Brightness < 0.5 also turns on **7th chords**.

### Weather
| Weather | b | energy | reverb | delay | lead style | atmosphere | other |
|---|---|---|---|---|---|---|---|
| clear | +0.08 | +0.05 | 0.20 | 0.20 | arp up/down | — | |
| cloudy | −0.08 | 0 | 0.30 | 0.25 | arp up | — | |
| fog | −0.14 | −0.05 | 0.60 | 0.35 | sparse motif | wind (0.3) | pads |
| rain | −0.20 | −0.03 | 0.45 | 0.50 | motif | rain (0.5) | pads |
| snow | +0.14 | −0.05 | 0.55 | 0.45 | sparkle arp (+1 oct, 16ths) | snow (0.4) | pads |
| storm | −0.32 | +0.15 | 0.35 | 0.30 | motif | storm rumble (0.6) | rolling bass |

Overrides: evening/night add +0.1 reverb. A clear night uses the motif instead of arps. Wind over
30 km/h adds a wind bed when there's no other bed, plus 5% energy. Night with energy < 60% uses pads.

### Energy
`energy = phase.e + weather.e + clamp((BPM − 115) / 60, −0.3, 1) × 0.3 + GPS bonus + wind bonus + bias`
GPS bonus is +0.08 above 3 m/s or +0.12 above 4 m/s. The result is clamped to 0.05–1. Energy drives:

| Energy | Effect |
|---|---|
| always (once drums are in) | kick on every beat, clap on 2 & 4, offbeat hats |
| ≥ 0.30 | shaker |
| ≥ 0.55 | 16th ghost hats |
| ≥ 0.70 | open offbeat hats |
| < 0.35 / < 0.55 / < 0.78 / else | bass: offbeat / octave / driving / rolling |
| < 0.30 / < 0.72 / else | chords: pad / offbeat stabs / syncopated stabs |
| ≥ 0.80 | one chord per bar (otherwise one per 2 bars) |
| ≥ 0.50 | lead in 16ths (otherwise 8ths) |
| ≥ 0.60 | lead plays every phrase (otherwise it rests every 4th phrase) |
| all | sidechain depth 0.30 + 0.35 × energy |

Tone (filter brightness) = `0.2 + brightness × 0.55 + energy × 0.25`.

### Key movement
- Every *N* phrases (setting, default 4), or when phase or weather changes and the mode
  already matches, the key moves.
- It goes **up a 5th** if energy is rising, **up a 4th** if falling. Otherwise it heads back toward
  the home key. It never moves more than 2 steps around the circle of fifths from home.
- The home key and the lead motif come from the location seed.
