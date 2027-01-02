FROM node:22.15-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.18.3 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/platform/package.json packages/platform/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY apps/client/package.json apps/client/package.json
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY apps/extension/package.json apps/extension/package.json
COPY services/sync-server/package.json services/sync-server/package.json

RUN pnpm install --frozen-lockfile --filter @everywhere-auth/sync-server...

COPY packages/platform packages/platform
COPY packages/core packages/core
COPY services/sync-server services/sync-server

RUN pnpm --filter @everywhere-auth/sync-server build

FROM node:22.15-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DB_PATH=/data/sync.db

RUN addgroup -S ewa && adduser -S ewa -G ewa && mkdir -p /data && chown ewa:ewa /data && chmod 700 /data

# dist/server.mjs is a self-contained pure-ESM bundle (zero runtime node_modules required)
COPY --from=builder --chown=ewa:ewa /app/services/sync-server/dist/server.mjs ./dist/server.mjs

USER ewa
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/health || exit 1

CMD ["node", "dist/server.mjs"]
