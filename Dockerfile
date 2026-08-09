# Coding WebUI — unified Codex + Claude Code dashboard.
# Single container. Drives the host's installed `claude` and `codex` CLIs by mounting
# their home dirs + binaries (see docker-compose.yml), so it reuses the machine's auth.

# ---- Build stage: install all deps (incl. devDeps) and build both projects. ----
FROM node:22-bookworm-slim AS build
ENV DEBIAN_FRONTEND=noninteractive
WORKDIR /app

COPY web/package.json web/package-lock.json* ./web/
RUN cd web && npm install --no-audit --no-fund --include=dev

COPY server/package.json server/package-lock.json* ./server/
RUN cd server && npm install --no-audit --no-fund --include=dev

COPY web ./web
COPY server ./server
RUN cd web && npm run build && \
    cd ../server && npm run build

# ---- Runtime stage: production deps only + built artifacts. ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    PATH=/usr/local/bin:/usr/bin:/bin:/root/.local/bin
WORKDIR /app

# Install the codex CLI globally in the image (it's a self-contained npm package).
# Claude Code is mounted from the host (see docker-compose.yml) so it stays in sync
# with the host's auth/version; mounting its self-contained binary works cleanly.
# ca-certificates is required so the CLIs can make HTTPS calls to their APIs
# (slim images ship without a CA bundle).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    npm install -g @openai/codex --no-audit --no-fund

# Production deps for the server.
COPY server/package.json server/package-lock.json* ./server/
RUN cd server && npm install --no-audit --no-fund --omit=dev

# Built outputs needed at runtime.
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/server/dist ./server/dist
COPY server/package.json ./server/package.json

EXPOSE 4173

# Health: the server exposes /api/health.
HEALTHCHECK --interval=30s --timeout=5s --start-period=8s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+ (process.env.PORT||4173) +'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/index.js"]
