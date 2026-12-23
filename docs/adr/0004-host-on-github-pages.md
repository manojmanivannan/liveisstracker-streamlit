# 0004. Host the static app on GitHub Pages

- Status: Accepted
- Date: 2026-12-23
- Ticket: [Decide stack, build, testing and hosting](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/10)

## Context

The current app is published as a container image to GHCR and deployed to
Streamlit Cloud. The replacement has no server code: it is a `dist/` directory
of static files. The repo is public and already on GitHub.

## Decision

Host on **GitHub Pages**, deployed by GitHub Actions from `master`.

- Vite `base: '/liveisstracker-streamlit/'`; one-time setting **Pages → Source:
  GitHub Actions**; URL `https://manojmanivannan.github.io/liveisstracker-streamlit/`.
- One workflow, `.github/workflows/deploy.yml`: `npm ci`, typecheck, test,
  build, `configure-pages`, `upload-pages-artifact` of `dist`, `deploy-pages`.
  Permissions `contents: read`, `pages: write`, `id-token: write`; concurrency
  group `pages`.
- `publish-image.yml` is deleted in the cutover (ADR-0005).

Rejected: keeping GHCR + nginx (adds a container for static files and a pull
step for no benefit); Cloudflare Pages (another account/DNS for no benefit).

## Consequences

- Deploys are free and need no secrets beyond the built-in token.
- `base` is repo-specific; renaming the repository breaks the URL and the base
  path together. Renaming stays out of scope.
- Pages has no custom headers, no redirects and no server-side logic; acceptable
  because the app needs none.
- The old GHCR image tags remain published and frozen; they are not updated.

## Amendment (2026-12-23)

GitHub Pages remains the primary static host. Per user direction during cutover
implementation (matching ADR-0005), `Dockerfile`, `.dockerignore`,
`docker/nginx.conf`, and `.github/workflows/publish-image.yml` were retained
rather than deleted, and updated to build and serve the static Vite/React/TS
SPA via unprivileged nginx (UID `10001`) on port `8501`.
