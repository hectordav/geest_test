# ---- build: compila TypeScript ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- prod-deps: solo dependencias de runtime ----
FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

# ---- runtime ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY db ./db
COPY api ./api
COPY explain ./explain
COPY assets ./assets
COPY package.json ./

EXPOSE 3000

# Migraciones idempotentes antes de arrancar (db/migrate.ts las corre en orden
# y salta las ya aplicadas vía la tabla schema_migrations).
CMD ["sh", "-c", "node dist/db/migrate.js && node dist/server.js"]
