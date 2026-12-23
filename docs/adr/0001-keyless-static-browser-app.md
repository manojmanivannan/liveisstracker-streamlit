# 0001. Ship a keyless, static browser app on public feeds

- Status: Accepted
- Date: 2026-12-23
- Tickets: [Pick the live position feed a keyless static app can use](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/3), [Wayfinder: a snappy live ISS tracker](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/2)

## Context

The Streamlit dashboard is a Python server that polls `api.open-notify.org`
every 5 seconds and redraws a Basemap globe. The replacement is meant to be a
snappy live tracker, and the platform choice at charting was a browser SPA/PWA
served as static files. That only holds if a browser can get the data with no
backend and no API key.

open-notify turned out to have **no HTTPS listener** (port 443 refuses
connections), so an HTTPS page cannot call it at all. N2YO requires an API key.
CelesTrak and wheretheiss.at are the remaining keyless, CORS-open sources.

## Decision

Ship a static browser SPA/PWA with no backend, no proxy, no API keys and no
user accounts.

- **Live fixes** come from `https://api.wheretheiss.at/v1/satellites/25544`
  (HTTPS, `Access-Control-Allow-Origin: *`, ~350 requests/5 min). Poll it at 5 s
  with no custom headers, so requests stay "simple" under CORS.
- **TLEs** come from CelesTrak `gp.php?CATNR=25544&FORMAT=tle`, cached for 2 h
  per its usage policy.
- open-notify and N2YO are not used.
- Pass prediction is computed in the browser (ADR-0002).

## Consequences

- The app is trivially hostable on any static host and has no secrets to leak.
- Availability is the two public services' availability; failures degrade to
  cached state and local propagation, never a blank screen.
- wheretheiss.at publishes no licence, so the app consumes its JSON client-side
  and does not re-host it. CelesTrak and NASA Earth Observatory credits appear
  in the About dialog.
- Any future feature that needs a server (accounts, history, push) reopens this
  decision rather than quietly adding one.
