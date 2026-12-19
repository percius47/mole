# Mole — multi-stage production image (no native C++ addons; uses node:sqlite)
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/design-system/package.json ./packages/design-system/
COPY apps/web/package.json ./apps/web/
COPY apps/landing/package.json ./apps/landing/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    MOLE_HOST=0.0.0.0 \
    MOLE_PORT=4318 \
    MOLE_DB_PATH=/data/traces.db \
    MOLE_UI_DIR=/app/apps/web/dist \
    MOLE_NO_SIGNAL_HANDLERS=0 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
COPY package.json package-lock.json* ./
COPY packages/design-system/package.json ./packages/design-system/
COPY apps/web/package.json ./apps/web/
COPY apps/landing/package.json ./apps/landing/
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/packages/design-system ./packages/design-system
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.MOLE_PORT||4318)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/cli/index.js", "start", "--no-open"]
