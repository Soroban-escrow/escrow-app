# syntax=docker/dockerfile:1

# node:26-alpine
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
RUN npm install -g pnpm@12.16.1
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY e2e/package.json e2e/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/contract-client/package.json packages/contract-client/package.json

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @skillescrow/contract-client build \
  && pnpm --filter @skillescrow/api exec prisma generate \
  && pnpm --filter @skillescrow/api build:vercel \
  && pnpm --filter @skillescrow/api build:worker

# node:26-alpine
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
COPY --from=build /app/packages ./packages

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3001/livez').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# Same image runs either the API server (default) or the background worker:
#   API:    node apps/api/dist/server.mjs
#   Worker: node apps/api/dist/worker.mjs (override/disable HEALTHCHECK via --no-healthcheck)
CMD ["node", "apps/api/dist/server.mjs"]
