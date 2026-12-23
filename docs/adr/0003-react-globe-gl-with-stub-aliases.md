# 0003. Render the globe with react-globe.gl and two stub aliases

- Status: Accepted
- Date: 2026-12-23
- Ticket: [Decide what renders the globe in the shipped app](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/14)

## Context

Three renderers were on the table, with measured bundles:

- `react-globe.gl` 2.38.0 + three: **596 KB gzip**, or **411 KB** with
  `three/webgpu` and `h3-js` stubbed.
- `globe.gl` directly: saves only ~13 KB; not worth dropping the React wrapper
  unless React itself goes.
- A bespoke three.js scene: **211 KB**, but re-implements coordinate transforms,
  arcs, ground track, HTML markers, camera transitions and raycasting.

web.dev's mid-range mobile budget is 100-200 KB of critical-path JS, so every
option is over it. The library also runs an unconditional `requestAnimationFrame`
loop with no dirty-flag mode, and ships a 4096×2048/1.43 MB texture by default.
The prototype ticket was not built, so phone frame rate is unmeasured.

## Decision

Use **`react-globe.gl` 2.38.0** with `three/webgpu` and `h3-js` replaced by tiny
local stub modules in Vite. It ships every layer this app needs (paths, arcs,
HTML markers, tiles, custom objects), so one implementation session can finish
the feature set. Pay the weight; mitigate it.

Required runtime settings: `antialias: false`, `setPixelRatio(1)`,
`enablePointerInteraction: false`, `showAtmosphere: false`, all
`*TransitionDuration: 0`, a self-hosted 2048×1024 Blue Marble texture,
`pauseAnimation()`/`resumeAnimation()` on tab visibility, a `ResizeObserver` for
width/height, `touch-action: pan-y` on the wrapper, and imperative `Object3D`
updates for the ISS (no per-frame React state).

Rejected: `globe.gl` direct (no meaningful saving); bespoke three.js as the
first choice (too much code for a toy). Bespoke three.js is the **fallback** if
a real-phone smoke test misses 60 fps.

## Consequences

- Bundle is 2-4× the mobile budget; first paint depends on a 411 KB download and
  a texture decode. Accepted for a toy, with a placeholder first paint.
- The library never idles while visible; the tab-hidden pause is the only
  mitigation. A visible idle tab still renders continuously.
- Pinning the wrapper accepts its aging transitive three-globe engine; no npm
  overrides in v1.
- Coastlines/borders that Basemap gave free are gone; the globe is an unlabelled
  Blue Marble.
- The phone frame-rate risk is explicit and must be closed by a smoke test, not
  assumed away.
