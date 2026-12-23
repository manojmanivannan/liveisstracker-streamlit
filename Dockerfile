# Container image for the ISS Live Tracker static SPA.
#
# Built and published to ghcr.io/manojmanivannan/liveisstracker-streamlit by
# .github/workflows/publish-image.yml on every push to master, so a host only
# has to pull it.
#
# Serves the compiled Vite/React/TypeScript SPA via nginx on port 8501 as
# unprivileged UID 10001 (with all runtime temp/pid files under /tmp, so it
# also works with a read-only root filesystem). No Mapbox secret or Python
# runtime is required.

FROM node:24-alpine AS builder

WORKDIR /app

# Dependencies first, so editing app source does not invalidate this layer.
COPY package.json package-lock.json ./
RUN npm ci

# Copy only the source files needed for typechecking and building the SPA.
COPY index.html tsconfig.json vite.config.ts vitest.config.ts ./
COPY public ./public
COPY src ./src

# Default to root-relative paths for container serving on port 8501; override
# with --build-arg VITE_BASE=/subpath/ if mounted under a path prefix.
ARG VITE_BASE=/
ENV VITE_BASE=$VITE_BASE

RUN npm run build

FROM nginx:1.27-alpine

# Create unprivileged UID/GID 10001 matching the existing deployment convention
# and clear the default nginx site/assets.
RUN addgroup -g 10001 -S app \
    && adduser -u 10001 -S -G app -H -D app \
    && rm -f /etc/nginx/conf.d/default.conf \
    && rm -rf /usr/share/nginx/html/*

COPY docker/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /app/dist /usr/share/nginx/html

USER 10001:10001

EXPOSE 8501

# Run nginx directly without the base image's root-oriented entrypoint scripts.
ENTRYPOINT []
CMD ["nginx", "-g", "daemon off;"]
