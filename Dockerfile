# Multi-stage All-in-One Production Image (React client/dist + Express REST + WebSocket + Redis + Supabase)
FROM node:22-alpine AS builder
WORKDIR /app

# Copy manifests first for clean Docker layer caching
COPY package.json ./
COPY client/package.json client/package-lock.json ./client/
COPY server/package.json server/package-lock.json ./server/

RUN npm --prefix client ci --include=dev && npm --prefix server ci --include=dev

# Pass Vite build-time env vars (from Railway/Docker/Render build args)
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_PUBLISHABLE_KEY=$VITE_SUPABASE_PUBLISHABLE_KEY

COPY client ./client
COPY server ./server

RUN npm --prefix client run build && npm --prefix server run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

COPY package.json ./
COPY server/package.json server/package-lock.json ./server/
RUN npm --prefix server ci --omit=dev

COPY --from=builder /app/client/dist ./client/dist
COPY --from=builder /app/server/dist ./server/dist

EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["node", "server/dist/index.js"]
