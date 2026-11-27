# One image: API, background jobs and the built web app (dist/web).
#
# The build stage runs on the builder's own platform: its output (a bundled
# server, scripts/bundle.mjs, and the web app) is plain JavaScript, so one
# build serves every target platform and the arm64 image needs no emulation.
# BuildKit sets BUILDPLATFORM; Docker's legacy builder does not, and builds
# this stage for amd64 then (on an arm64 host, that needs QEMU: use BuildKit).
ARG BUILDPLATFORM
FROM --platform=${BUILDPLATFORM:-linux/amd64} node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY scripts/bundle.mjs ./scripts/
COPY scripts/licenses ./scripts/licenses
COPY src ./src
COPY web ./web
RUN npm run build

# Distroless: Node and its runtime libraries, no shell and no package manager.
# Runs as the image's nonroot user (65532).
FROM gcr.io/distroless/nodejs26-debian13:nonroot
ENV NODE_ENV=production PORT=8080 HUB_CONFIG=/config/hub.config.yaml
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/src/github/queries ./src/github/queries
COPY drizzle ./drizzle
COPY package.json LICENSE ./
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The image's entrypoint is node itself.
CMD ["--enable-source-maps", "dist/index.js"]
