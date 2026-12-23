# Live position feed for a keyless static ISS app

Researched 2026-12-23 against live endpoints and first-party docs.
Ticket: "Pick the live position feed a keyless static app can use".

## Verdict

Poll **wheretheiss.at `/v1/satellites/25544`**. It is the only candidate that
is HTTPS, CORS-enabled (`Access-Control-Allow-Origin: *`), keyless, and returns
latitude, longitude, altitude, velocity and a timestamp in one response. Treat
CelesTrak `gp.php` TLEs as the CORS-enabled propagation seed/fallback (SGP4 runs
client-side); open-notify is unusable from an HTTPS page (no TLS), and N2YO
requires an API key.

## Evidence

### 1. HTTPS and CORS — is a browser call actually possible?

**wheretheiss.at — yes, verified.**
`curl -i -H 'Origin: https://example.com' https://api.wheretheiss.at/v1/satellites/25544`
returned:

```
HTTP/1.1 200 OK
Access-Control-Allow-Origin: *
Content-Type: application/json
X-Rate-Limit-Limit: 350
X-Rate-Limit-Remaining: 346
X-Rate-Limit-Interval: 5 minutes
```

TLS is valid Let's Encrypt: `subject=CN=api.wheretheiss.at, issuer=O=Let's Encrypt,
notAfter=Feb 21 2027`. There is no HSTS header. A plain `GET` is a "simple" CORS
request, so no preflight is required; note that `OPTIONS` on the same URL returns
`401 {"error":"authorization required","status":401}`, so the client must not add
custom headers (which would trigger a preflight). `Cache-Control: max-age=0,
no-cache` means every poll reaches the origin.

**open-notify — HTTPS does not exist, so no.**
`curl https://api.open-notify.org/iss-now.json` fails at TCP:
`connect to 138.68.39.196 port 443 ... failed: Connection refused`.
Only `http://api.open-notify.org/iss-now.json` works:
`HTTP/1.1 200 OK`, `access-control-allow-origin: *`, no HSTS. A page served over
HTTPS cannot fetch an `http://` URL (mixed content), and JSONP over `http://` is
blocked for the same reason. Its docs still show `http://` and `?callback=`
(JSONP) examples: <http://open-notify.org/Open-Notify-API/ISS-Location-Now/>.

**N2YO — not keyless.** Every endpoint requires `&apiKey=...` generated from a
registered account: <https://www.n2yo.com/api/>. So it fails the keyless constraint
regardless of CORS.

**CelesTrak — yes (fallback path).** Both
`https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=json` and
`...&FORMAT=tle` returned `HTTP/2 200` with `access-control-allow-origin: *` over
valid HTTPS. This is the browser-callable TLE source for the SGP4 sibling ticket.

### 2. Rate limits, terms, licence and attribution

**wheretheiss.at.** Developer docs: "Currently requests are limited to roughly
1 per second. You can keep track of your usage by looking at the X-Rate-Limit
headers" (<https://wheretheiss.at/w/developer>). Live headers are stricter and
more precise: **350 requests per 5 minutes** (~1.17/s), decrementing on every
response including errors. There is **no published terms or licence page**:
`/w/terms` returns `404`, and the site footer only says `© 2013 Linzig, LLC`
with no reuse grant or attribution clause. No attribution is formally required,
but the data is also not explicitly licensed for redistribution — acceptable for
a client-side consumer, but do not re-host the JSON as an API.

**open-notify.** Site footer: "This site is licensed under a Creative Commons
Attribution 3.0 Unported License" (<http://open-notify.org/Open-Notify-API/>).
So attribution is required (CC BY 3.0) — but the API is HTTP-only, so this licence
is moot for a static HTTPS app.

**N2YO.** "The REST API v1 is free but it is transaction limited by type"; callers
"must be identified and authorized by a license key (API key)"; abuse leads to
access being "limited or blocked" (<https://www.n2yo.com/api/>). Not keyless.

**CelesTrak.** Usage policy (<https://celestrak.org/usage-policy.php>): data is
checked for new GP data "once every 2 hours", so clients should not poll more
often; it enforces limits with temporary `403` blocks and warns that repeatedly
ignoring non-200 responses "will end up sending your IP address to the firewall".
M2M software should stop on any non-200. TLE/GP data is public-domain US
government orbit data, but CelesTrak's service itself is rate-limited as above.

### 3. Update cadence of the underlying data

The position endpoint **propagates per request**, not from a cached tick. Six
back-to-back requests returned different latitudes each time and timestamps
advancing 1–3 s per request (round-trip cost):

```
1798048321  -35.036359914481
1798048324  -35.163123965722
1798048326  -35.247483148032
1798048329  -35.373798530379
```

The **underlying TLE** is refreshed roughly daily: at `requested=1798048295` the
`/tles` endpoint reported `tle_timestamp=1797961256`, i.e. ~24.2 h old (epoch
`26356.73675628` ≈ 2026-12-22 17:41 UTC). CelesTrak's TLE was fresher in the same
check (epoch `26357.25255720` ≈ 2026-12-23 06:03 UTC, ~12 h) and refreshes every
~2 h. Practical consequence: poll every 5 s (matching the old app) and interpolate;
the value is accurate to seconds because it is recomputed server-side each call.

### 4. Response shape, units, timestamp semantics

Successful `GET /v1/satellites/25544` body:

```json
{"name":"iss","id":25544,"latitude":-27.519964505128,
 "longitude":-73.477154432258,"altitude":422.25005440146,
 "velocity":27573.796403999,"visibility":"daylight",
 "footprint":4518.89305828,"timestamp":1798048152,
 "daynum":2461398.2425,"solar_lat":-23.424112749049,
 "solar_lon":272.49204129867,"units":"kilometers"}
```

- `timestamp`: integer Unix seconds (UTC) for which the position is valid; it
  equals the request time. Verified `timestamp|todate` → `2026-12-23T17:51:36Z`.
- `units`: `"kilometers"` by default or `"miles"` via `?units=miles`; this governs
  `altitude` (km) and `velocity` (km/h — 27573 km/h ≈ 7.66 km/s). `footprint` is
  also in the chosen length unit.
- `visibility`: `daylight` / `eclipsed` (useful for a "can I see it" cue).
- `latitude`/`longitude`: decimal degrees, WGS-84-ish, no altitude tie to a datum
  documented. `daynum` is the Julian date; `solar_lat`/`solar_lon` describe the
  subsolar point.
- `?timestamps=` (plural endpoint `/positions`) returns up to 10 requested
  instants — useful to pre-seed an animation buffer in one request.

### 5. Failure behaviour

- **Errors carry CORS too**: `GET /v1/satellites/99999` → `HTTP/1.1 404 Not Found`,
  `Access-Control-Allow-Origin: *`, body `{"error":"satellite not found","status":404}`.
  Bad path → `404 {"error":"Invalid controller specified (nonsense)","status":404}`.
- **Documented contract**: non-2XX carries `error` and `status`; add
  `?suppress_response_codes=true` to force HTTP 200 with the error in the body
  (verified: 404 became `200` with the same body). Do not use this if you rely on
  status codes.
- **Rate limiting**: the response advertises `X-Rate-Limit-Remaining`; the client
  can back off before exhaustion. A `429` is the expected outcome when the 350/5min
  budget is spent (docs only promise "appropriate HTTP code ... other than 2XX"),
  but this was **not deliberately triggered** — see Could not verify.
- **Upstream failure**: no documented retry/backoff semantics and no SLA. The
  service runs `Apache/2.2.22 (Ubuntu)` / `PHP/5.3.10` — an unmaintained stack —
  so a client should treat a network error or 5xx as "retry with capped backoff,
  fall back to locally propagated TLE".
- **CelesTrak failure**: returns `301/403/404/50x`; stop on any non-200 or risk a
  firewall block (<https://celestrak.org/usage-policy.php>).

## What this means for the spec

- **Primary feed**: `https://api.wheretheiss.at/v1/satellites/25544`, polled at
  ≤1 req/s (5 s is plenty), no custom headers, `Origin` not required. Read
  `latitude`, `longitude`, `altitude`, `velocity`, `visibility`, `timestamp`.
- **Do not use open-notify** in the new app: no TLS means mixed-content blocking
  in an HTTPS SPA even though CORS is present on the HTTP endpoint.
- **Do not use N2YO**: requires a key, violating the keyless constraint.
- **Use CelesTrak `gp.php` for the client-side SGP4 seed** (sibling ticket): it is
  CORS-enabled and lets the app animate at 60fps between the 5 s live fixes; poll
  it at most every 2 h (cache in localStorage/IndexedDB) to respect its policy.
- **Resilience**: cache the last good fix + last TLE; on error show a stale badge
  and fall back to propagation rather than blanking the globe. Watch
  `X-Rate-Limit-Remaining`.
- **Attribution**: optional for wheretheiss.at (no licence page), required for
  CelesTrak data provenance in spirit; a small "Position: wheretheiss.at / TLE:
  CelesTrak" credit is cheap insurance.

## Could not verify

- **A live `429` from wheretheiss.at.** Triggering it would have meant burning the
  full 350-request budget from one IP, which is abusive and could get the IP
  logged/blocked. The 429 shape is inferred from the documented non-2XX contract
  and the `X-Rate-Limit-*` headers, not observed.
- **Exact licence terms for wheretheiss.at.** No terms/licence page exists
  (`/w/terms` 404); the only statement is `© 2013 Linzig, LLC`. Treat reuse as
  "client-side consumption only".
- **Whether wheretheiss.at's rate limit is per IP or per something else.** Headers
  suggest a single counter but the docs do not say; per-IP is assumed.
- **Reliability history / uptime** of wheretheiss.at — no status page or SLA found.
- **open-notify's current data pipeline.** Its docs say it scrapes
  `spaceflight.nasa.gov`, a host NASA retired years ago, so its freshness is
  suspect — another reason not to depend on it.
