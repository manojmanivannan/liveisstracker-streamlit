# 0005. Cut over to the browser app in one atomic commit

- Status: Accepted
- Date: 2026-12-23
- Ticket: [Retire Streamlit: cutover, repo and CI](https://github.com/manojmanivannan/liveisstracker-streamlit/issues/12)

## Context

The repo is named `liveisstracker-streamlit` and currently holds a Python app,
a Dockerfile, a GHCR publish workflow and four never-merged research branches.
The new app is a Vite project at the repo root. Keeping both trees alive during
a transition would leave a half-working `master` and two competing READMEs.

## Decision

Do the cutover as **one atomic commit** on `master`:

- Add the Vite/React/TS app, tests, PWA config and `.github/workflows/deploy.yml`.
- Delete `track_iss.py`, `command_line.py`, `issTrack/`, `PlotMap/`, `dbsql/`,
  `mylogger/`, `requirements.txt`, `packages.txt`, `Dockerfile`,
  `.dockerignore` and `publish-image.yml`.
- Rewrite `README.md`, `CLAUDE.md` and `.gitignore` for the Node app.
- No Python survives; test fixtures are checked-in TLE/JSON text. Git history
  preserves the old app. `fix-streamlit` and the `research/*` branches are left
  untouched and unmerged. Old GHCR image tags stay published.
- After the push, delete the `manojmanivannan-liveisstracker` app in the
  share.streamlit.io dashboard manually; the repo cannot do it. The old URL
  fails once `track_iss.py` is gone — accepted, no redirect or stub.

Author app-first and verify `npm ci && npm run typecheck && npm test && npm run build`
before staging the deletions, then push once.

## Consequences

- `master` is never half an app; a `git revert` of the cutover restores the
  Python app and its workflow in one step.
- History and the `research/*` branches remain the only home of the old
  implementation.
- The deployed Streamlit Cloud app is an out-of-repo resource: forgetting the
  manual deletion leaves a broken URL, not a running duplicate.
- The repository keeps its `-streamlit` name; renaming remains out of scope.

## Amendment (2026-12-23)

Per user direction during cutover implementation, `Dockerfile`, `.dockerignore`,
`docker/nginx.conf`, and `.github/workflows/publish-image.yml` were retained
rather than deleted, and updated to build and serve the static Vite/React/TS
SPA via unprivileged nginx (UID `10001`) on port `8501` alongside the GitHub
Pages deployment.
