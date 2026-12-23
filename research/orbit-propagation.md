# Orbit propagation in the browser

Research for the ticket *"Propagate the ISS orbit in the browser for 60fps motion"*. Measurements and header captures taken 2026-12-23 (UTC).

## Verdict

**Yes — 60fps client-side propagation is practical, keyless, and cheap.** `satellite.js` (MIT, actively maintained) propagates the ISS in **0.9 µs** on desktop V8 and bundles to **~11 KB gzip** when imported by name. CelesTrak's GP endpoint is CORS-open and keyless, and its ISS element set is typically **~12 hours** old; at that age two independent element sets agree to **~1 km**, which is **0.04 px** on a 400px globe. The constraints are not compute or accuracy: they are (a) a **one-line Vite workaround** for satellite.js 7.x's WASM re-export, and (b) CelesTrak's **usage policy**, which expects at most one fetch per GP update (~2 h), so the TLE must be cached client-side. Do not carry forward `api.open-notify.org`: it is **HTTP-only** (fails on an HTTPS PWA) and its reported position was **~85 km** from both CelesTrak+satellite.js and wheretheiss.at at the same instant.

## Evidence

### 1. Library and real bundle size

| Package | Latest | Published | Notes |
|---|---|---|---|
| `satellite.js` | 7.2.0 | 2026-11-11 | MIT, zero runtime deps, 1.1k stars, ~294k downloads/week; repo pushed 2026-11-11 |
| `tle.js` | 6.0.0 | 2026-10-19 | TLE parsing only; depends on `satellite.js ^6` |
| `sgp4` | 1.0.10 | 2015-09-26 | Stale Node port of python-sgp4; not browser ESM |

There is no maintained alternative to satellite.js for browser SGP4. Bundle measured for the ISS subset (`twoline2satrec`, `propagate`, `gstime`, `eciToEcf`, `eciToGeodetic`, `degreesLat`, `degreesLong`):

- esbuild 0.28.2, minified ESM: **22.0 KB, 10.46 KB gzip** (satellite.js 7.2.0)
- Vite 8.4.5 (rolldown): **21.68 KB, 10.66 KB gzip** (7.2.0, with the workaround below)
- Vite 7.3.8: **21.79 KB, 10.70 KB gzip** (satellite.js 6.0.1)
- `import * as satellite from 'satellite.js'`: **550 KB min / 110 KB gzip** — the namespace import defeats tree-shaking and pulls the single-file Emscripten WASM builds (~285 KB) plus sun/shadow/doppler. **Import by name.**

**Verified packaging gotcha:** a default Vite 8 build of a page importing satellite.js 7.2.0 fails. The package root does `export * from './wasm/index.js'`; Vite transforms the pthreads Emscripten bundle as an IIFE worker, and it contains top-level await:

```
[INVALID_TLA_FORMAT] Module format "iife" does not support top-level await.
  node_modules/satellite.js/wasm-build/pthreads-release/index.js
```

`worker: { format: 'es' }` makes the build succeed (verified rebuild, output above). The production tracker [satvis](https://github.com/Flowm/satvis) does this **and** aliases `#wasm-single-thread` / `#wasm-multi-thread` to a stub module "because satellite.js's unused Emscripten bundles raise fifteen externalized [built-in] warnings" (`vite.config.ts`). satellite.js 6.0.2 is pure JS and builds clean with no config, but lacks `json2satrec`.

**API** (verified against live data): `twoline2satrec(line1, line2)` or `json2satrec(ommObject)` → `propagate(satrec, date)` → ECI position/velocity → `gstime(date)` + `eciToEcf` / `eciToGeodetic` → degrees. CelesTrak's OMM JSON (fields `OBJECT_NAME`, `EPOCH` without a trailing `Z`, `MEAN_MOTION`, …) parsed directly into a satrec (`satnum 25544`).

### 2. SGP4 accuracy and what a stale TLE looks like

Primary: Vallado, Crawford, Hujsak & Kelso, *Revisiting Spacetrack Report #3* (AIAA 2006-6753), §V: **"TLE data is accurate to about a kilometer or so at epoch and it quickly degrades (Hartman, 1993)."** CelesTrak's FAQ adds that accuracy varies by orbit and environment and cannot be read off the element set; the practical gauge is agreement between successive element sets.

Measured, using the method Kelso recommends — two ISS element sets with epochs **12.35 h apart**, both propagated with satellite.js:

- CelesTrak TLE epoch `2026-12-23T06:03:40Z`; wheretheiss.at TLE epoch `2026-12-22T17:40:55Z`
- Separation at `2026-12-23T17:50Z`: **1.14 km** (0.15 km at one epoch, 0.48 km at the other)
- Divergence as forecast time moves past both epochs: +6 h **1.48 km**, +24 h **2.90 km**, +48 h **5.83 km**, +72 h **9.45 km**, +7 d **33.7 km**
- Absolute cross-check: the propagated CelesTrak TLE matched wheretheiss.at's live position to **0.008°** in latitude and longitude at the same timestamp (wheretheiss.at is itself satellite.js-based, so this checks implementation, not SGP4 truth).

At globe scale: a **400 px** globe (Earth's 12,742 km diameter) is **31.9 km/px**; 300 px is **42.5 km/px**. So a fresh-to-12 h TLE is **<0.05 px** off; even a **week-old** TLE is only ~**1 px**. Errors become visible only at that age, or after a manoeuvre/reboost, which invalidates the fit and can move the orbit by tens of km within hours (inference; not measured here). At 400 px the ISS moves **0.24 px/s** — 0.004 px per 60fps frame — so smoothness is about the renderer, not the propagator.

### 3. Fetching from the browser

Captured 2026-12-23, `Origin: https://example.com`:

```
GET /NORAD/elements/gp.php?CATNR=25544&FORMAT=json     -> 200, content-length: 423
  access-control-allow-origin: *
GET /NORAD/elements/gp.php?CATNR=25544&FORMAT=csv      -> 200, content-length: 377
  access-control-allow-origin: *
GET /NORAD/elements/gp.php?CATNR=25544&FORMAT=tle      -> 200, content-length: 168
  access-control-allow-origin: *
OPTIONS (preflight)                                    -> 204
  access-control-allow-origin: *   access-control-allow-methods: GET, HEAD
```

A plain `GET` is a simple request, so no preflight is needed. All three formats are CORS-open; the `*` is only sent when an `Origin` header is present, as usual. The TLE in that capture had epoch `26357.25255720` = `2026-12-23T06:03:40Z`, i.e. **11.75 h old** at capture time.

CelesTrak's [usage policy](https://celestrak.org/usage-policy.php) (updated 2026-11-16) and [GP documentation](https://celestrak.org/NORAD/documentation/gp-data-formats.php) constrain a public static SPA:

- GP data "updates once every 2 hours"; the underlying 18 SDS GP data "only updates 2-3 times a day"; "only download data once per update", and check the file timestamp, re-downloading only if older than 2 h.
- Prefer CSV over JSON (JSON ~3x the size); both are CORS-open, as verified. Single-object JSON is only 423 bytes, so size is a non-issue here.
- Stop on any non-200 and report it; 50 HTTP errors (301/403/404) in 2 h sends the IP to the firewall; >100 MB/day is blocked. One-download-per-update is already enforced for the large Active/Starlink GROUPs. A per-user `localStorage` cache with a 2 h TTL keeps the app far inside these limits.

**Licence:** no formal licence document was found (`about.php` returns 404). The data are US Government-produced GP elements, published free of charge; the usage policy is the governing terms.

**open-notify is not viable:** `https://api.open-notify.org` does not accept connections (HTTP-only), so an HTTPS PWA cannot call it without mixed-content failure. At `17:51:31Z` it reported `(-42.52, 32.32)` while CelesTrak+satellite.js gave roughly `(-33, -67)` and wheretheiss.at gave `(-33.58, -66.75)`; the best fit to our propagated track within ±4 h was still **85 km** off, at a time **~20 min earlier**. It is both stale and inconsistent.

**Fallback:** wheretheiss.at (`/v1/satellites/25544/tles`) is CORS-open (`access-control-allow-origin: *`), rate-limited to 350 requests/5 min (headers), but its TLE was 12.35 h older than CelesTrak's. Useful as a backup, not the primary.

### 4. CPU cost and precompute-and-interpolate

Benchmark (Node 24, V8, Ryzen 7 7800X3D; 200k warm iterations): **0.893 µs** per `propagate` + `gstime` + `eciToEcf` + `eciToGeodetic` + degree conversions. That is **0.005%** of a 16.7 ms frame. A mid-range phone's single-core JS is roughly 3–10x slower than this desktop, giving **3–9 µs/frame** — still under 0.06% of the budget, and ~1 ms even for 100 satellites. **SGP4 will not be the bottleneck; React re-render and three.js draw calls will.**

Precomputing and interpolating is nonetheless the right shape, and is what production trackers do. satvis samples in a Web Worker on a grid anchored to the TLE epoch (`sgp4Worker.ts`): **120 samples per orbit**, a window of **0.5 orbit behind and 1.5 ahead**, `Float64Array` positions, with Cesium interpolating between samples (`trajectoryWindow.ts`). Linear interpolation is enough: at 1 s spacing the chord error is `v²Δt²/(8r)` ≈ **1.1 m**; at 10 s spacing ≈ **108 m** — both sub-pixel. Spherical interpolation is unnecessary.

### 5. Drift correction without a visible jump

A new element set arrives at most every ~2 h, and its prediction differs from the previous one by **~1 km** (measured) — **0.04 px**. In the normal case, **snapping is invisible**; no blend machinery is needed. For robustness: re-seed the buffer from "now" and, if the correction exceeds ~1 px (~30 km, e.g. after a reboost or a long-stale TLE), snap rather than smear; otherwise crossfade the rendered position from the old to the new path over 1–2 s (the ISS itself covers 7.7–15 km in that time, so a 1 km correction blended over 1 s is a 0.1% perturbation). This is consistent with game-networking practice: blend small dead-reckoning corrections over a short interval and snap on large errors (Gambetta, *Fast-Paced Multiplayer*, ch. 4), and with Cesium's model of rebuilding a `SampledPositionProperty` when new samples arrive.

## What this means for the spec

- **Use satellite.js 7.2.0 with named imports** (`twoline2satrec`/`json2satrec`, `propagate`, `gstime`, `eciToEcf`, `eciToGeodetic`). Budget **~11 KB gzip** for it.
- **Vite config:** set `worker: { format: 'es' }` and alias `#wasm-single-thread` / `#wasm-multi-thread` to a stub (satvis's pattern), or pin satellite.js 6.0.2 and parse TLE text.
- **Feed:** `https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=json`, keyless and CORS-open. Cache the OMM + fetch timestamp in `localStorage` with a **2 h TTL**; on any non-200 stop and use the cache. Never poll every few seconds.
- **Propagate once per second, interpolate every frame.** Keep a ±5 min ring buffer (601 ECEF points, ~14 KB), fill it at 1 Hz (≈1 µs/s), and linearly interpolate in the `requestAnimationFrame` loop. Do **not** drive React state at 60fps — mutate the marker's three.js position through a ref; re-render React only for text readouts (1 Hz).
- **Drift:** snap by default (sub-pixel at ~2 h TLE age); blend over 1–2 s only if the correction is small but non-zero; snap visibly above ~30 km.
- **Do not use open-notify.** If a backup feed is wanted, wheretheiss.at works but is staler.

## Could not verify

- **Absolute** SGP4 accuracy: no precise ephemeris/POD truth data was available, so the km figures are element-set consistency (the method CelesTrak recommends), not truth.
- **Phone CPU/GPU timing**: no device was tested; the phone figures extrapolate from desktop V8 by 3–10x.
- **ISS reboost/manoeuvre impact** on stale-TLE error was not measured; the "tens of km within hours" figure is inference.
- **Whether the `Access-Control-Allow-Origin: *` header is guaranteed** — it is observed today, not documented in CelesTrak's policy.
- **Long-run behaviour of CelesTrak's per-IP limits** for a widely distributed static SPA (each user is a separate IP, but the policy is written for machine clients).
- **A formal data licence**: none found; the usage policy is the only stated terms.

## Sources

- satellite.js package metadata, dist and README: https://registry.npmjs.org/satellite.js · https://github.com/shashwatak/satellite-js
- Vallado et al., *Revisiting Spacetrack Report #3*, AIAA 2006-6753: https://celestrak.org/publications/AIAA/2006-6753/AIAA-2006-6753.pdf
- CelesTrak TLE FAQ: https://celestrak.org/columns/v04n03/ · https://celestrak.org/columns/v04n05/
- CelesTrak real-world benchmarking: https://celestrak.org/columns/v03n02/
- CelesTrak GP data formats and usage policy: https://celestrak.org/NORAD/documentation/gp-data-formats.php · https://celestrak.org/usage-policy.php
- CelesTrak GP query used: https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=json
- satvis (production browser tracker, satellite.js + Cesium): https://github.com/Flowm/satvis — `vite.config.ts`, `src/modules/util/sgp4Worker.ts`, `src/modules/util/trajectoryWindow.ts`
- wheretheiss.at API: https://api.wheretheiss.at/v1/satellites/25544
- open-notify API: http://api.open-notify.org/iss-now.json
- Gambetta, *Fast-Paced Multiplayer*, client-side prediction and dead reckoning: https://www.gabrielgambetta.com/client-side-prediction-server-reconciliation.html
