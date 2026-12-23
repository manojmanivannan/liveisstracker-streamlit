# Sizing up `react-globe.gl`

Research for the ticket *"Size up react-globe.gl: capabilities, weight, mobile performance"*.
Measurements and version checks taken 2026-12-23. Bundle figures were produced locally with
esbuild 0.25 against `react-globe.gl@2.38.0`, `globe.gl@2.46.2`, `three@0.188.0`.

## Verdict

**Capable enough for every feature on the list; not light enough to be the default.** Nothing in the
feature set is a blocker — the library ships an official *satellites* example that is nearly this app,
a *custom layer* example that is exactly the "move an object every frame" pattern, and working
day/night and terminator examples. The problem is weight and an unconditional render loop: a default
bundle is **596 KB gzip** for globe + three (React external), which two aliases bring to **411 KB**,
against web.dev's **100–200 KB** critical-path JS budget for a mid-range phone. A bespoke three.js
scene doing the same job measures **211 KB gzip**.

The riskiest limitation: **`globe.gl` never idles.** It starts a `requestAnimationFrame` loop on mount
and calls `renderer.render(scene, camera)` every frame forever, with only a manual `pauseAnimation()`
to stop it. There is no "render on change" mode and no per-frame throttle below the display refresh
rate. "60fps on a mid-range phone" therefore becomes a floor of continuous GPU work — a 4096×2048
texture, an antialiased canvas at devicePixelRatio 2 — not a target the library helps you hit.

## Evidence

### 1. Package and maintenance state

| Fact | Value | Source |
|---|---|---|
| `react-globe.gl` latest | **2.38.0**, published **2026-05-16** | npm registry metadata |
| Peer dependency | `"react": "*"` (no upper bound) | same |
| Depends on | `globe.gl: ^2.46`, `react-kapsule: ^2.5`, `prop-types: 15` | same |
| `globe.gl` | 2.46.2, 2026-08-22; requires `three >=0.179 <1`, `three-globe ^2.45` | npm |
| `three-globe` | 2.45.7, 2026-11-30; peer `three >=0.154` | npm |
| Licence | MIT, all three packages | npm |
| Repo | 1,468 stars, 100 open issues, not archived | GitHub API |
| Commit cadence | 53 commits since 2025-01-01, last **2026-05-16**; almost all "Bump deps" | GitHub API |

The wrapper itself is 36 lines (`src/index.js`): `fromKapsule(GlobeKapsule, { methodNames, initPropNames })`.
It is a thin binding, so it inherits `globe.gl`'s capability wholesale and only risks falling behind on
dependency bumps. It has not been touched in 7 months while `three-globe` shipped in November; pinning
`react-globe.gl` therefore pins a *transitively older* engine unless you add an npm `overrides` entry.

### 2. React 19

- Declared compatible: peer `react: *`; `react-kapsule@2.6.0` declares `react >=16.13.1`.
- `react-kapsule` is built on `forwardRef`, which React 19 **keeps** (removal is planned, not shipped) —
  https://react.dev/blog/2024/12/05/react-19. `Globe.propTypes` is set but React 19 ignores propTypes.
- **Verified locally**: mounting `<Globe />` under `react@19.3.1` with `react-dom/client` inside jsdom ran
  the full kapsule path and only failed at `THREE.WebGLRenderer: Error creating WebGL context` — i.e.
  React reconciliation, `useMemo`, `useLayoutEffect` mount and kapsule init all worked. No React-version
  incompatibility was observed; the failure was the headless environment having no GL.
- **SSR hazard (verified)**: importing the package in Node throws `ReferenceError: window is not defined`
  from a transitive dependency (`three-conic-polygon-geometry`) at module scope. Fine for a Vite SPA;
  fatal for Next.js server rendering without a dynamic import.

### 3. Bundle size — measured, not quoted

esbuild, minified ESM, gzip -9. React/ReactDOM marked external unless noted.

| Build | minified | gzip |
|---|---|---|
| `react-globe.gl` + `three`, default | 2,122,249 B | **596,080 B** |
| `three` alone (full `three.module.js`) | 761 KB | 192,838 B |
| `react-dom/client` alone | — | 68,805 B |
| Prebuilt `react-globe.gl/dist/react-globe.gl.min.js` (UMD, three bundled) | 1.84 MB | 511,042 B |
| Same app, `three/webgpu` aliased to a stub | 1,670,954 B | **476,030 B** |
| …plus `h3-js` aliased to a stub | 1,451,815 B | **410,593 B** |
| Bespoke three scene (sphere + texture + line + lights + OrbitControls + GLTFLoader) | 827,987 B | **210,760 B** |

Where the bytes go (esbuild metafile, minified): `three` **1.45 MB** of which `three.webgpu.js` 422 KB +
`three.nodes.js` 282 KB + `three.tsl.js` 14 KB are the optional WebGPU renderer that `three-render-objects`
imports unconditionally (`import { WebGPURenderer } from 'three/webgpu'`); `h3-js` **209 KB** (hexbin layer,
unused); `dompurify` 35 KB + `preact` 11 KB (tooltip rendering); `three-globe` 115 KB; `globe.gl` 12 KB;
`react-globe.gl` 13 KB.

web.dev's mobile budget for a 3 s TTI on slow 4G/Moto G4 is **200 KB of critical-path JavaScript**
(100 KB on slow 3G): https://web.dev/articles/your-first-performance-budget. The stock build is 3× that
before app code, React DOM or the texture.

### 4. Earth texture

- `globeImageUrl` takes any equirectangular image; no packing, no KTX2, no basis — a plain `TextureLoader`
  load with `colorSpace = SRGBColorSpace` (`three-globe/src/layers/globe.js`).
- The texture everyone copies, `three-globe/example/img/earth-blue-marble.jpg`, is **4096×2048, 1.43 MB**
  (read from the file header). `earth-night.jpg` is the same dimensions, 698 KB.
- Source and licence: NASA Earth Observatory's *Blue Marble: Next Generation*, Reto Stöckli / NASA GSFC
  (https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation), asking credit to
  "NASA Earth Observatory". NASA's media guidelines state its content "generally [is] not subject to
  copyright in the United States", excluding the insignia/logotype and third-party material —
  https://www.nasa.gov/nasa-brand-center/images-and-media/. So: public domain in practice, credit line
  required by courtesy, safe to self-host.
- Self-hosting is trivial: it is one static JPEG, and `globeImageUrl` accepts a relative URL. Downscaling to
  2048×1024 cuts GPU memory from ~33 MB RGBA (plus mipmaps) to ~8 MB with no visible loss on a phone.

### 5. Feature-by-feature

| Feature | How | Verdict |
|---|---|---|
| ISS as GLTF model | `customLayerData` + `customThreeObject: () => new THREE.Group()` then `GLTFLoader().loadAsync()` and `add()` into that group; `customThreeObjectUpdate` moves it | Works. Not built in — you supply three.js `Object3D`s. `GLTFLoader` adds tens of KB gzip and is not tree-shaken away. |
| ISS as simple marker | `objectsData` + `objectThreeObject` (default is a yellow sphere), or `pointsData`, or an HTML/SVG pin via `htmlElementsData` | Works, and is the cheap option |
| Home-city marker | Same three layers at `altitude 0`; `htmlElementsData` gives a crisp SVG pin with CSS size in px | Works |
| Distance line / arc home↔ISS | `arcsData` with `arcStroke` (TubeGeometry) or `pathsData` with two points | Works. **Must set `arcsTransitionDuration: 0` / `pathTransitionDuration: 0`** — defaults are 1000 ms tweens that fight per-frame updates |
| ISS ground track | `pathsData`, one path, `pathPointAlt` constant, `pathResolution` 1–2 | Works; a sampled ±45 min SGP4 track is ~20–100 points, one line object |
| Day/night terminator | Two official recipes: (a) `tilesData` with one 180°×180° tile at the sub-solar point (`solar-terminator` example, a `MeshLambertMaterial` at 0.3 opacity); (b) a custom `globeMaterial` fragment shader blending day/night textures (`day-night-cycle` example) | Cheap in (a) — one quad; (b) costs a second 4K texture and a shader. Lighting also already exists (ambient + directional, set by `globe.gl`), so moving the directional light to the sub-solar point gives crude shading for free |

Labels for readouts are a trap: the `labels` layer builds `TextGeometry` meshes from a font file, not DOM
text. Numeric UI belongs in HTML outside the canvas.

### 6. The animation path

- **Render loop (source-verified)**: `globe.gl/src/globe.js` `_animationCycle` → `renderObjs.tick()` →
  `state.renderer.render(scene, camera)`, re-armed with `requestAnimationFrame` unconditionally. Mount
  starts it; `pauseAnimation()` calls `cancelAnimationFrame`, `resumeAnimation()` restarts it. Both are
  exposed on the React ref (`src/index.js` `methodNames`). There is **no dirty-flag rendering**.
- **React does not re-render on animation.** `react-kapsule` renders exactly one bare `div`
  (`React.createElement(wrapperElementType, { ref: domEl })`) and pushes changed props into the kapsule
  imperatively during render. The React tree is inert; the canvas is not React's.
- **Two ways to move the ISS**:
  1. *Declarative*: pass new `customLayerData` each frame. The official custom-layer example does
     `setData(data.slice())` inside rAF, which means **one React render + one kapsule digest per frame**.
     For one object this is survivable but wasteful; if the same array reference is mutated in place,
     kapsule sees no change and nothing moves.
  2. *Imperative (preferred)*: keep the `Object3D` from `customThreeObject`, then in your own rAF loop set
     `obj.position.set(...)` (or `globeRef.current.getCoords(lat, lng, alt)`). Because the render loop is
     already running, the change is drawn on the next frame with zero React involvement and zero digest.
- **Throttling**: the only throttle in the stack is the pointer raycaster
  (`pointerRaycasterThrottleMs: 50`, i.e. 20 Hz) and it only runs when `enablePointerInteraction` is true
  (default), which the README flags as a performance cost.

### 7. Mobile performance facts

- **Device pixel ratio is clamped to 2**: `renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))`
  (`three-render-objects/src/three-render-objects.js:448`). No prop to change it; call
  `globeRef.current.renderer().setPixelRatio(1)` yourself.
- **Antialias defaults to true** (`{ antialias: true, alpha: true }`), contradicting three.js's own
  default. Changing it is mount-only (`rendererConfig`). Issue #63 records a user's frame rate jumping
  after `rendererConfig={{ antialias: false }}`, and the maintainer's reply there confirms the layering:
  "globe.gl is just a wrapper around three-globe that includes all the ThreeJS scene/renderer/camera
  scaffolding as well as the orbit controls, and some raycasting".
- **Draw calls are not the problem.** Default scene: globe mesh (1), atmosphere glow mesh (1), optional
  graticules line segments (1), plus one per custom object/arc/path. Single digits. Globe geometry is a
  `SphereGeometry` with `360/globeCurvatureResolution` segments — 90×45 at the default 4, ~16k triangles.
  The cost is fill rate and texture memory, not geometry.
- **No resize handling.** `width`/`height` default to `window.innerWidth`/`innerHeight` captured at init;
  `three-render-objects` only resizes when those props change. Orientation change and mobile URL-bar
  resize need a `ResizeObserver` in app code (issue #34, closed as "set them yourself").
- **Touch works but traps scroll.** Controls are `OrbitControls` hardcoded in `globe.gl` (`controlType:
  'orbit'`), so one-finger rotate and pinch-zoom/dolly work. A full-bleed globe blocks page scrolling;
  the accepted fix is CSS `touch-action: pan-y` on the canvas or a wrapper like `scroll-zoom-clamp`
  (issue #196).
- **Known failure mode**: WebGL context loss on navigation in Chrome/Safari/Next.js (issue #206, open,
  maintainer could not reproduce). There is no automatic context-restore handling in the library.
- Perf issues on the tracker are mostly about polygon/hexbing layers, not the globe itself (#28, #164,
  #177 — answered with "memoize your accessor props and your data arrays").

### 8. Versus `globe.gl` directly, and versus bespoke three.js

- `globe.gl` direct removes only `react-kapsule` + `prop-types` + `react-globe.gl` — ~13 KB min, noise.
  Not worth switching for weight; only worth it if you drop React entirely.
- **Bespoke three.js is materially lighter: 211 KB gzip vs 411–596 KB** for the same visible result, and
  the only path that sheds the WebGPU/h3/dompurify/preact weight without alias hacks. The cost is
  re-implementing coordinate transforms, arc/line geometry, data binding, hover/raycast and camera
  transitions — a few hundred lines for seven features on one globe.

### 9. What it cannot do that the Basemap orthographic view can

The current app (`PlotMap/MapBasePlot.py`) draws an `ortho` projection centred on the ISS each 5 s with
`fillcontinents`, `drawcountries`, `drawparallels`/`drawmeridians`, plus a point and a text annotation.

- **Cartography for free.** Basemap ships coastlines and borders; globe.gl shows an unlabelled textured
  sphere. Borders need a GeoJSON layer (~100 KB) or you ship a naked Blue Marble.
- **No WebGL requirement.** Basemap renders to a PNG, so it works where WebGL is blocked or the context is
  lost — the exact failure in issue #206. No ~33 MB GPU texture and no running GL context either.
- **Cheap crisp text and a flat view.** matplotlib annotates in figure space and Plotly/Mapbox gives a 2D
  map; globe.gl's label layer builds extruded 3D text from a font file, and it has no Mercator canvas.

Everything the current globe *shows* is reproducible — and the globe gains rotation, zoom and 60fps
motion — but the 2D cartographic detail and the no-GPU fallback are genuine losses.

## What this means for the spec

1. **Keep `react-globe.gl` for the prototype, but budget for ~480 KB gzip and treat 60fps as unproven
   until measured on hardware.** If the prototype misses on a real mid-range phone, the fallback is a
   bespoke three.js scene at ~211 KB, not `globe.gl` direct (which saves nothing).
2. **Write the aliases into the spec from day one**: Vite `resolve.alias` mapping `three/webgpu` to a stub
   exporting `WebGPURenderer` and `StorageInstancedBufferAttribute`, and `h3-js` to a stub. That is
   −185 KB gzip for two config lines, and it is only safe because neither the WebGPU renderer nor hexbins
   are used. Verify no runtime import of them survives.
3. **Animate imperatively.** Hold the ISS `Object3D` from `customThreeObject`, mutate its position in one
   rAF loop, and never put per-frame data through React state. Set every `*TransitionDuration` you touch
   to `0`.
4. **Mobile defaults to set**: `rendererConfig={{ antialias: false }}`, `setPixelRatio(1)` (or 1.5),
   `enablePointerInteraction={false}` unless tooltips are needed, `showAtmosphere` only if it earns its
   fill cost, a 2048×1024 self-hosted Blue Marble with a "NASA Earth Observatory" credit, `touch-action:
   pan-y` on the canvas, and a `ResizeObserver` feeding `width`/`height`.
5. **Pause the loop when the tab is hidden or a panel covers the globe** (`pauseAnimation`/`resumeAnimation`
   are on the ref); otherwise a phone will render 60fps of nothing while idle.
6. **First paint under 2 s is at risk from two things**: ~480 KB gzip of JS and a 1.4 MB JPEG decoded on
   the main thread. Ship a downscaled texture, `preload`/`fetchpriority=high` it, and consider rendering
   the globe with `globeImageUrl` unset (black sphere) until the texture resolves if the first frame
   matters more than the first impression.
7. **Do not rely on the wrapper being maintained.** Pin `react-globe.gl`, add npm `overrides` for
   `globe.gl`/`three-globe`/`three` so engine fixes land without waiting for a wrapper release, and expect
   `three` to be pinned by `globe.gl`'s `>=0.179 <1` range.

## Could not verify

- **Actual frame rate on a mid-range phone.** No device was available; all performance statements are
  from source, defaults and issue reports. Whether 60fps with a 2048–4096 px texture and DPR 2 holds is
  untested here and is the prototype's job.
- **Texture decode/upload timing** and the resulting first-paint cost — inferred from file size and
  dimensions, not measured.
- **That stubbing `three/webgpu` and `h3-js` is safe in every code path.** The build succeeds and shrinks;
  runtime behaviour of the stubbed modules was not exercised. `three-globe` only touches WebGPU classes
  when a WebGPU renderer is requested, which `globe.gl` never does, but that is inference from the import
  sites, not a runtime test.
- **Whether React 19 is *tested* by the maintainer.** No CI matrix or issue mentions it; compatibility is
  inferred from `peer: "*"`, `forwardRef`'s status, and the local jsdom mount that reached WebGL init.
- **Bundlephobia numbers** — the API was unreachable, so all sizes here are local esbuild measurements.
- Whether the `three-globe` example textures are *precisely* the NASA file or a re-encode; dimensions and
  visual identity match Blue Marble, but the repo carries no per-image provenance note.
