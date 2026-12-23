# Glossary

Terms this project uses in issues, the spec and the code. Use these words; do
not drift to synonyms the table rules out.

| Term | Meaning | Avoid |
| --- | --- | --- |
| **Live fix** | One authoritative position response from wheretheiss.at: latitude, longitude, altitude, velocity, visibility and a server timestamp. The only external truth the app has. | "update", "point", "ping" |
| **TLE / element set** | The CelesTrak two-line element set (or its OMM equivalent) that seeds SGP4. Cached with its epoch and fetch time; refetched at most once per 2 h. | "orbit file", "coords" |
| **Epoch** | The UTC instant a TLE describes. Distinct from **fetchedAt**, when the app downloaded it. | — |
| **Propagation** | Running SGP4 forward from a TLE to get an ISS position at an arbitrary time. Done locally, once per second into a buffer. | "prediction" (reserved for passes) |
| **Correction** | The additive ECEF offset between a live fix and the locally propagated position at that fix's timestamp. Applied to every propagated point until the next fix. | "drift", "calibration" |
| **Snap** | Replacing the correction and re-seeding the buffer when the new correction differs by more than 30 km (~1 px). Invisible in normal operation, visible only after a reboost or a long-stale TLE. | "jump", "reset" |
| **Blend / lerp** | Interpolating the correction from the old to the new value over 1 s when the change is 30 km or less. | "smooth", "tween" |
| **Ring buffer** | The 601 ECEF positions (±5 min at 1 Hz) that the 60 fps loop interpolates between. Re-seeded on every fix. | "cache", "track" |
| **Ground track** | The path the ISS traces over the Earth: ±45 min of propagated positions, drawn as one path. | "trail", "orbit line" |
| **Home city** | The one place the user picks. Drives the distance readout, the globe pin and pass prediction. Persisted in `iss.home.v1`. | "location", "observer" (observer is the maths-side name for the same point) |
| **Visible pass** | A pass with elevation ≥10°, the observer's Sun below −6° and the ISS sunlit at some point during the pass. Only these are listed. | "good pass", "flyover" |
| **Staleness tiers** | `live` (≤15 s), `stale` (>15 s), `lastKnown` (>2 min), `frozen` (>24 h). Drives the badge and whether propagation continues. | — |
| **Sub-solar point** | The latitude/longitude where the Sun is overhead at a given instant. Used to place the directional light for day/night shading. | "sun position", "terminator" |
| **Stub alias** | A Vite `resolve.alias` that replaces an unused heavy module (`three/webgpu`, `h3-js`) with a tiny local file, cutting ~185 KB gzip. | "shim", "polyfill" |
| **Cutover** | The single atomic commit that adds the browser app and retires the Python/Streamlit tree while retaining the updated static nginx container (`Dockerfile`, `docker/nginx.conf`) and GHCR workflow on port 8501. | "migration", "swap" |
| **Orbital speed** | The feed's `velocity` in km/h, shown with a km/s equivalent. Never derived from two polls. | "ground speed" |
| **Map** | The wayfinder index issue that lists decisions and the fog. | "epic", "tracker" |
| **Ticket** | A child issue of the map whose resolution is a decision. | "task" (unless labelled `wayfinder:task`) |
