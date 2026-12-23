# CLAUDE.md

Vite/React/TypeScript static 3D SPA/PWA that tracks the ISS in real time, living
in a historically Streamlit-named repository. Hosted on GitHub Pages
(`.github/workflows/deploy.yml`) and packaged as an unprivileged static nginx
container image on port 8501 (`.github/workflows/publish-image.yml`). See
`README.md` for local scripts and container usage.

## Agent skills

### Issue tracker

Issues live as GitHub issues in this repo, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles under their default names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
