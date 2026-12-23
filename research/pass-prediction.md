# Replacing `iss-pass`: predicting passes without a key

Ticket: #5. Captured 2026-12-23, ~17:49–17:56 UTC, from a UK host.

## Verdict

**Compute passes client-side: SGP4 via `satellite.js`, fed by a keyless CORS-enabled TLE
fetch.** Drop the `iss-pass` call; do not add a backend or a key. There is no keyless,
browser-callable pass-prediction API left to use. A 73-line prototype reproduced
Heavens-Above's visible-pass list for London to within 8 seconds across an 8-day horizon,
using only a public TLE, and the whole calculation costs ~4 KB gzipped of library and
tens of milliseconds. The feature survives "keyless and static", and it can show more than
the old app did (max elevation and a visible flag, not just rise time and duration).

## Evidence

### 1. `api.open-notify.org/iss-pass.json` is switched off and has no HTTPS

The API's own index page states it:

> "ISS Pass predictions are now turned off. Real time current ISS location and number of
> people in space will continue to operate."
> — <http://api.open-notify.org/>

Captured responses:

```
GET http://api.open-notify.org/iss-pass.json?lat=51.5&lon=-0.12
HTTP/1.1 404 Not Found
Server: nginx/1.10.3
Content-Type: text/html
<center><h1>404 Not Found</h1></center>
```

Same 404 for `/iss-pass`, `/iss-pass.json/`, and with `&n=3`. With
`Origin: https://example.com` there is no `Access-Control-Allow-Origin` at all.

```
GET https://api.open-notify.org/iss-pass.json?...   -> curl (7) connection refused / timeout
openssl s_client -connect api.open-notify.org:443   -> connect:errno=111 (connection refused)
```

So: HTTP only, 404, no CORS. There is no HTTPS variant to try.

`iss-now.json` still works, and does send CORS on a plain GET:

```
GET http://api.open-notify.org/iss-now.json
HTTP/1.1 200 OK
access-control-allow-origin: *
{"message":"success","timestamp":1798048163,...}
```

but with no listener on 443, any HTTPS page (including a static SPA) is blocked from
calling it as mixed content. `OPTIONS` preflight returns `204` with `allow: GET` and no
CORS headers. The upstream source repo was last touched in 2016 (`open-notify/Open-Notify-API`);
its "HTTPS" (#39), "maintenance status" (#21) and "project maintenance" (#40) issues are
still open. The old app called `iss-pass.json` server-side
(`issTrack/issTracking.py:37`) and used only `risetime` and `duration` from the reply.

### 2. `satellite.js` computes everything needed

The library exposes `twoline2satrec`, `propagate`, `gstime`, `eciToEcf`,
`geodeticToEcf`, `ecfToLookAngles` (azimuth, elevation, range), plus `eciToGeodetic`,
`sunPos`, and — in v7 — `shadowFraction`. The documented look-angle recipe is exactly the
one a pass search needs:

```js
const satrec = satellite.twoline2satrec(tle1, tle2);
const pv   = satellite.propagate(satrec, date);       // ECI km
const gmst = satellite.gstime(date);
const look = satellite.ecfToLookAngles(observerGd,    // lat/lon radians
               satellite.eciToEcf(pv.position, gmst)); // elevation in radians
```

Pass search is then a scan plus refinement, not a library feature: step time (30 s),
detect upward crossings of the minimum elevation, bisect the crossing to sub-second,
scan the pass for peak elevation. Prototype: **73 lines** including CLI and the
sunlight/daylight test, **26 ms for 5 days and 44 ms for 10 days** in Node (30 s scan).

Bundle caveat: `satellite.js@7.2.0` ships WASM/node entry points and **fails to bundle for
the browser** with esbuild (`Could not resolve "node:module"`). `satellite.js@6.0.1`
bundles cleanly at **7.0 KB minified / 3.6 KB gzipped** (whole library, browser platform).
v7 has `shadowFraction` built in; v6 needs ~10 lines of umbra/penumbra test.

### 3. Cross-check against Heavens-Above (independent service)

TLE used: `gp.php?CATNR=25544&FORMAT=TLE` from CelesTrak (epoch 26357.25255720, i.e.
2026-12-23 06:03 UTC), which returns `access-control-allow-origin: *`.

Heavens-Above visible passes for 51.5 N, 0.12 W (<https://www.heavens-above.com/PassSummary.aspx?satid=25544&lat=51.5&lng=-0.12&loc=London&alt=0&tz=GMT>)
versus the prototype, same window:

| Date (UTC) | HA visible window | Prototype visible window | Δ start |
|---|---|---|---|
| 24 Dec | 07:14:20–07:20:37 | 07:14:16–07:20:41 | −4 s |
| 25 Dec | 06:27:37–06:32:28 | 06:27:41–06:32:31 | +4 s |
| 26 Dec | 07:14:39–07:19:50 | 07:14:31–07:19:51 | −8 s |
| 27 Dec | 06:27:42–06:31:59 | 06:27:46–06:32:01 | +4 s |
| 28 Dec | 05:41:20–05:43:55 | 05:41:26–05:43:56 | +6 s |

Peak times agreed to 0–1 s (e.g. 24 Dec 07:17:29 HA vs 07:17:28; 26 Dec 07:17:14 both).
The prototype also reproduced HA's partly-visible passes (ISS entering sunlight mid-pass,
so HA's "start" is visibility onset, not geometric rise). This validates the pass search,
the −6° twilight test and the Earth-shadow test together. It does not validate SGP4 against
reality — both are SGP4-family predictions.

### 4. How accurate, and how far ahead

- SGP4 with a TLE is "generally in the kilometer-level range" (Vallado et al., *Revisiting
  Spacetrack Report #3*, AIAA 2006-6753, discussion of propagator variants).
- CelesTrak: "the 18 SDS GP data only updates 2-3 times a day" and "CelesTrak only checks
  for new GP data once every 2 hours" (`gp-data-formats.php`). Its usage policy asks clients
  to download "only … once per update" and to use a 2-hour minimum (`usage-policy.php`).
- Heavens-Above: "predictions become increasingly inaccurate the further you move away from
  the current time" (FAQ).
- *Inference, physics:* for a circular orbit ΔT/T = 1.5·Δv/v, so a 1 m/s reboost changes the
  period by ~1.1 s, i.e. ~17 s/day of along-track drift. The ISS reboosts periodically, which
  is why a list built from a week-old TLE is not trustworthy.

Practical horizon: fetch a fresh TLE each session, list ~5–7 days, and describe times as
"within a minute" rather than to the second.

### 5. What "a visible pass" requires

Three independent conditions, all computable client-side:

1. **Elevation.** open-notify's own predictor used `horizon = '10:00'` (10°) and discarded
   passes shorter than 60 s (`open-notify/Open-Notify-API`, `iss.py`). Heavens-Above's
   unclipped table rows likewise start and end at 10° (captured HTML). 10° is the de facto
   default; a 40°
   threshold is a UI choice (see "Could not verify").
2. **Dark-enough sky.** Heavens-Above: "We have a cut-off of -6° sun altitude for our
   predictions, so that satellite passes are only predicted when the sky is reasonably dark"
   (FAQ). Compute the Sun's topocentric elevation with `sunPos` + `ecfToLookAngles`.
3. **ISS itself sunlit.** The station must not be in Earth's shadow; use `shadowFraction`
   (v7) or a cone test (v6). Test across the whole pass: part of a pass may be eclipsed, and
   the visible window can be shorter than the geometric pass (observed on 27 Dec: geometric
   peak 81°, but the listed visible portion began at 19° as the ISS left shadow).

**Brightness/magnitude cannot be claimed honestly at key level.** Heavens-Above, which has
calibrated models, still says: "the orientation or attitude … is usually unknown … For this
reason, our magnitude estimates should only be treated as a rough guide, and the actual
brightness you see could be considerably more or less than this." A naive Lambertian model
(range + phase angle) with a fitted standard magnitude of −2.1 gave −2.3/−2.5/−1.7/−2.1 on
four passes where HA listed −2.8/−3.3/−1.9/−2.5 — usable as an "≈" estimate, not a promise.

### 6. N2YO and the alternatives

- **N2YO** requires a key: without one it returns `{"error":"No API Key provided"}`; free
  limits include 100 `visualpasses` calls per hour (`n2yo.com/api/`). Responses we could
  elicit carried `Access-Control-Allow-Methods: *` but **no `Access-Control-Allow-Origin`**,
  so a browser `fetch` would be blocked (not re-tested with a valid key). Its terms are silent
  on client-side use and demand no attribution in the API page text we read.
- **Keyless CORS feeds that exist**: CelesTrak `gp.php` (TLE, `ACAO: *`) and
  `wheretheiss.at` (`/v1/satellites/25544` position and `/tles`, both `ACAO: *`, TLE freshness
  ~24 h at capture). Neither predicts passes; `wheretheiss.at/.../passes` is 404.
- **Nothing else.** GitHub repository searches for ISS-pass APIs return only clients of
  open-notify or N2YO; probes of plausible hosts found nothing live; NASA Spot the Station
  publishes HTML and an OEM ephemeris, not a passes API.

## What this means for the spec

- The pass panel lists the next 5–7 days for the home city: rise, peak, set, max elevation,
  duration, and a **visible** flag derived from all three tests above. This is a superset of
  the old app, which showed only risetime and duration.
- One TLE per session from CelesTrak `gp.php` (fallback `wheretheiss.at`), cached in
  `localStorage` with its epoch; never refetch more than once per 2 h. Compute in a Web
  Worker so the UI stays at 60 fps; worst case ~50 ms.
- `satellite.js@6.0.1` for the bundle (3.6 KB gzip); avoid v7.2.0 unless the bundler is
  configured for its WASM entry. Either way the cost is noise next to the globe.
- Offline/PWA: the cached TLE keeps passes working offline; predictions degrade with age,
  and the UI should say how old the TLE is.
- Copy: "next pass in ~2 h", "visible around 07:17, look low in the south-west", not
  second-precision claims and not a magnitude unless labelled approximate.
- No backend, no key, no proxy: the "keyless and static" constraint holds.

## Could not verify

- **A 40° NASA threshold.** Current NASA Spot the Station pages state the twilight condition
  ("within a few hours before or after sunrise or sunset") but publish no minimum elevation.
  Treat 10° as the default and 40° as an optional "good pass" filter.
- **N2YO CORS with a valid key.** Only error responses were observable; no key was available.
- **SGP4 error against truth.** No historical TLE archive (CelesTrak's stops at 2004) and no
  flight-dynamics ephemeris comparison were usable, so the "kilometres, growing daily" figure
  is from Vallado plus the reboost inference, not a measured error curve.
- **Whether open-notify is permanently off.** The site says "turned off"; no dated
  announcement was found.
- **CelesTrak behaviour from a real browser** (curl/Node only) and long-term rate limiting.
