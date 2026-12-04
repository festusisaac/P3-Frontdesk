# syntax=docker/dockerfile:1.7
# API and worker image (same image; the worker runs `node dist/worker.js`). Build from the repo root:
#   docker build -f apps/api/Dockerfile -t p3-api .
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@9.15.0
ENV PNPM_HOME=/pnpm CI=true
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/api/prisma apps/api/prisma
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @p3/api...
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter @p3/shared build && pnpm --filter @p3/api build
# Self-contained production node_modules for the API only
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter @p3/api deploy --prod /out \
 && cd /out && npx prisma generate

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3001
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
