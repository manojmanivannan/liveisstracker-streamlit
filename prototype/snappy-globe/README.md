# PROTOTYPE — snappy ISS globe

**Throwaway. Do not merge.** This answers one question from the wayfinder map:
*does a react-globe.gl globe with client-side SGP4 propagation actually feel
snappy, and does it hold up as the visual direction for the replacement app?*

It is deliberately not architecture: no tests, no state management, no
polish, no PWA, no stub aliases. If the approach does not hold up, failing here
is the point.

## Run it

```sh
cd prototype/snappy-globe
npm install
npm run dev        # http://localhost:5199, also on your LAN (--host)
```

For the built version: `npm run build && npm run preview`.

The HUD shows lat/lng/alt/speed, fix age, TLE age, the propagation-vs-fix
correction (Δ km), a live FPS / p95 / max-frame readout, and distance to the
selected home city. "Centre on ISS" points the camera at the marker.

## What it does

- `react-globe.gl` 2.38.0 + Blue Marble texture, 390×844 phone layout checked.
- CelesTrak TLE fetched live at start (`FORMAT=tle`, hard-coded fallback if
  unreachable), fed to `satellite.js` 6.0.1.
- A `PropagationBuffer` rebuilds one-second samples from −3 s to +3 min once a
  second (~180 `propagate` calls, sub-millisecond). Every rAF frame lerps
  between samples and moves a `THREE.Object3D` imperatively via
  `globe.getCoords()` — no React state in the hot path.
- `wheretheiss.at /v1/satellites/25544` polled every ~5 s. Each fix becomes an
  additive lat/lng/alt offset against propagation; it snaps when >30 km and
  otherwise smooths with a ~0.4 s time constant.
- The marker is a primitive-built 3D ISS (truss along local X, modules along
  local Z, four solar-array pairs), oriented every frame along the orbit:
  truss across the track, modules pointing forward. No external model asset.
- A nadir light pool and a faint tether sit directly beneath the station, so
  its ground position is readable while the camera is off-axis.
- HUD React state updates at 4 Hz; frames never touch React.

## What the harness measured

`npm run perf` (headless Chrome, 390×844 @2x with 4× CDP CPU throttle, and
1440×900 desktop) gave, after 4 s of warm-up, over a 10 s window:

| | phone viewport, 4× CPU | desktop |
| --- | --- | --- |
| avg / min FPS | 60 / 60 | 60 / 60 |
| p95 frame | 16.7 ms | 16.7 ms |
| frames >20 ms (last 240) | 0 | 0 |
| position drift in 1 s | 0.045° lat, 0.064° lng | 0.041° lat, 0.057° lng |
| TLE age / correction | ~6 h / 1.54 km | ~6 h / 1.54 km |

**Caveat, and it matters:** the harness reported
`ANGLE (NVIDIA RTX 4090)` as the WebGL renderer. Headless Chrome used the real
GPU, and `Emulation.setCPUThrottlingRate` only throttles the renderer main
thread — not the GPU process. So this proves the *main-thread* work fits in a
frame with 4× CPU slowdown, and that motion is continuous, but it **does not
prove 60 fps on a mid-range phone**. That still needs a physical device.

Build size with the prototype's default imports: **666 KB gzip**, matching the
research ticket's worst case (596 KB library + app). The `three/webgpu` and
`h3-js` stub aliases were deliberately not added here; they are a spec-level
optimisation, not a feel question.

## What it proved / ruled out

- **Proved:** the propagation → ring buffer → per-frame lerp → imperative
  marker pipeline works with live CelesTrak and wheretheiss.at data, keyless
  and CORS-clean. Motion is continuous (one-second samples, ~0.06° per second,
  no visible stepping). The correction is tiny in practice — 1.54 km against a
  6 h-old TLE, exactly the research ticket's ~1 km/day claim — so snapping is
  invisible.
- **Proved:** react-globe.gl mounts under React 19, takes an imperative
  `Object3D`, and exposes `getCoords`/`pointOfView`/`pauseAnimation` as the
  research claimed.
- **Ruled out:** waiting for a live fix to animate. With the fix 5–8 s old and
  the feed polled every 5 s, propagation is what makes the marker move.
- **Visual finding:** globe.gl's default lighting leaves half the planet
  black; the prototype replaces the lights with ambient + directional so the
  marker stays visible over the night side. The Blue Marble texture at
  phone scale looks good enough to settle the visual direction.
- **Visual finding:** a dot is not enough at globe scale. A primitive 3D ISS
  oriented along the track plus a nadir light pool reads clearly at both
  default and zoomed-in camera distances, and costs nothing — no model asset,
  no loader.
- **Human sign-off:** the prototype looks right and is frozen here. Frame rate
  on a physical phone remains a numeric lower bound, not a measured guarantee.

## Perf harness

```sh
npm run build && npm run preview &
CHROME_PATH=$(which google-chrome) npm run perf
```

Artifacts land in `perf-artifacts/` (`results.json`, phone and desktop
screenshots, a marker-centred phone shot, and an off-axis shot showing the
nadir pool).
