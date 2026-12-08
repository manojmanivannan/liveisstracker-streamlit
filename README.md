# Live ISS Tracker Application

The application is a simple dashboard using python which lets you track the location of the International Space station in real-time.

This app is deployed on https://share.streamlit.io/. 
Check it out [here](https://manojmanivannan-liveisstracker.streamlitapp.com/)

## Container image

Every push to `master` builds the `Dockerfile` on GitHub Actions and publishes
`ghcr.io/manojmanivannan/liveisstracker-streamlit:latest` (plus an immutable
`sha-<commit>` tag), so a machine only has to pull the image.

```bash
docker run --rm -p 8501:8501 \
  -v "$PWD/mapbox-token:/run/secrets/mapbox-token:ro" \
  ghcr.io/manojmanivannan/liveisstracker-streamlit:latest
```

Then open <http://localhost:8501>.

The mounted file is optional: the app reads the Mapbox token from the path in
`MAPBOX_TOKEN` (set to `/run/secrets/mapbox-token` in the image). Without it the
flat Mapbox view is unavailable; the orthographic view and pass predictions
still work. The image runs as UID 10001 and needs no writable volume.

Also this project is adapted from my oringal project hosted in <a href="https://gitlab.com/manojm18/liveisstracker"><img src="https://about.gitlab.com/images/press/logo/png/gitlab-logo-gray-stacked-rgb.png" alt="drawing" align="center" width="50"/></a>, which uses docker containers (app + mysql) integrated with Gitlab's CI/CD
