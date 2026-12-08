# Container image for the ISS tracker dashboard.
#
# Built and published to ghcr.io/manojmanivannan/liveisstracker-streamlit by
# .github/workflows/publish-image.yml on every push to master, so a host only
# has to pull it.
#
# python:3.13-slim is deliberate: basemap 2.0.0 publishes manylinux wheels for
# CPython up to 3.13 (none for 3.14), and the wheel carries the GEOS/PROJ
# support it needs, so there is no compiler or libgeos-dev in the image.
FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    HOME=/tmp \
    MPLCONFIGDIR=/tmp/mplconfig \
    XDG_CACHE_HOME=/tmp/cache \
    STREAMLIT_BROWSER_GATHER_USAGE_STATS=false \
    # The app treats this as a *path* to read the token from, not the token
    # itself. Mount the token there; without it the flat (Mapbox) view is
    # unavailable but the orthographic view still works.
    MAPBOX_TOKEN=/run/secrets/mapbox-token

WORKDIR /app

# Dependencies first, so editing the app source does not invalidate this layer.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Streamlit only writes caches, and those go under HOME (/tmp), so the app can
# run unprivileged. UID 10001 must match the `uid` of the mapbox-token sops
# secret in the deployment repo (nuc-nix modules/secrets.nix), or the
# read-only bind mount is unreadable inside the container.
RUN useradd --uid 10001 --no-create-home --user-group app
USER 10001

EXPOSE 8501

CMD ["streamlit", "run", "track_iss.py", \
     "--server.port=8501", \
     "--server.address=0.0.0.0", \
     "--server.headless=true"]
