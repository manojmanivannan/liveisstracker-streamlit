# ISS Live Tracker

A keyless, static 3D web app and installable PWA that tracks the International Space Station in real time at 60 fps, computes distance to a chosen home city, and predicts upcoming visible overhead passes directly in the browser.

**Live app:** <https://manojmanivannan.github.io/liveisstracker-streamlit/>

## Local development

Requires Node.js 24+.

```bash
npm ci
npm run dev
```

Available scripts:

- `npm run dev` — start the Vite dev server
- `npm run typecheck` — run TypeScript type checking (`tsc --noEmit`)
- `npm test` — run unit tests with Vitest
- `npm run build` — typecheck and build the production bundle into `dist/`
- `npm run preview` — preview the production build locally

## Container image

Every push to `master` builds the multi-stage `Dockerfile` on GitHub Actions and publishes a static nginx image to GHCR:

- `ghcr.io/manojmanivannan/liveisstracker-streamlit:latest`
- `ghcr.io/manojmanivannan/liveisstracker-streamlit:sha-<commit>`

The image serves the compiled SPA on port `8501` as unprivileged UID `10001` with all runtime state under `/tmp`, so it supports a read-only root filesystem:

```bash
docker run --rm -p 8501:8501 --read-only --tmpfs /tmp \
  ghcr.io/manojmanivannan/liveisstracker-streamlit:latest
```

Then open <http://localhost:8501>.

The Docker build defaults to `VITE_BASE=/` for root-relative serving; override it with `--build-arg VITE_BASE=/subpath/` when hosting behind a path prefix.

## Attributions

- **Live position feed:** [wheretheiss.at](https://wheretheiss.at/)
- **TLE orbital elements:** [CelesTrak](https://celestrak.org/)
- **Earth texture (Blue Marble):** [NASA Earth Observatory](https://earthobservatory.nasa.gov/)
- **Home city search:** [OpenStreetMap](https://www.openstreetmap.org/) / [Nominatim](https://nominatim.openstreetmap.org/)

Adapted from the original project on [GitLab](https://gitlab.com/manojm18/liveisstracker).
