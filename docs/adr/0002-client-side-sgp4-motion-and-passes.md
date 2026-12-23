# 0002. Compute ISS motion and passes client-side with SGP4

- Status: Accepted
- Date: 2026-12-23
- Tickets: [Propagate the ISS orbit in the browser for 60fps motion](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/4), [Replace iss-pass: predict passes without a key](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/5), [Decide stack, build, testing and hosting](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/10)

## Context

A 5-second position poll cannot produce 60 fps motion, and open-notify's
`iss-pass` endpoint is switched off (404, no HTTPS). The old app also derived
speed by differencing two polls, with a divide-by-zero guard and a
`99999999999` fallback.

Client-side SGP4 can do both jobs from one TLE: propagate between fixes for
smooth motion, and scan the same orbit for visible passes. The research measured
~0.9 µs per propagation, and a 73-line pass scan reproduced Heavens-Above within
8 seconds over 8 days.

## Decision

Use SGP4 in the browser via **`satellite.js@6.0.1`**, imported by name.

- Parse CelesTrak TLE text with `twoline2satrec`; propagate at 1 Hz into a
  ±5 min ring buffer; lerp per frame; apply an additive ECEF **correction**
  against each live fix (snap above 30 km, 1 s blend otherwise).
- Derive **orbital speed** from the feed's `velocity`; never difference polls.
- Compute **visible passes** in the same library: 30 s scan + bisection,
  elevation ≥10°, observer Sun below −6°, ISS sunlit. 5-day horizon, up to 10
  passes.
- Hand-roll the ~10-line cylindrical umbra test (`isSunlit`) instead of using
  v7's `shadowFraction`.
- Choose 6.0.1 over 7.2.0 because it is pure JS and needs no bundler workaround;
  7.2.0 only builds with `worker: { format: 'es' }` plus WASM aliases. The
  validated pass prototype was built on 6.0.1. Its published ESM does export
  `json2satrec` if OMM parsing is ever wanted.

## Consequences

- Motion and passes work offline from a cached TLE; the app is not tied to a
  pass API that does not exist.
- A stale TLE degrades gracefully: ~1 km at 12 h, ~1 px on a 400 px globe; the
  UI shows TLE age and warns at 2 h/24 h.
- Pass times are honest to "within a minute", not second precision.
- Magnitude/brightness is not claimed.
- Upgrading to satellite.js 7.x later means adding the Vite worker/alias
  workaround and re-validating the pass fixtures.
