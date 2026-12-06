# ---- Stage 1: install production dependencies ----
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# npm ci installs exactly what is in the lockfile, so builds are reproducible
RUN npm ci --omit=dev && npm cache clean --force

# ---- Stage 2: runtime image (no npm cache, no build tooling) ----
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts

# Numeric UID, not "USER node". Kubernetes runAsNonRoot can only verify a NUMERIC user.
# With a username it refuses to start the pod ("image has non-numeric user").
# UID 1000 is the "node" user that already exists in the base image.
USER 1000:1000
EXPOSE 3000
# exec form: node is PID 1 and receives SIGTERM directly (no shell swallowing it)
CMD ["node", "src/server.js"]
