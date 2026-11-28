# syntax=docker/dockerfile:1

# ---------- Stage 1: build the TypeScript ----------
FROM node:26-alpine AS build
WORKDIR /app

# Copy only the dependency files first, so Docker re-uses this layer
# until package.json or package-lock.json change.
COPY package.json package-lock.json ./
# bcrypt is a native module: the build tools are only needed if no prebuilt binary exists.
# They stay in this stage and never reach the final image.
RUN apk add --no-cache python3 make g++ && npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---------- Stage 2: production dependencies only ----------
FROM node:26-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN apk add --no-cache python3 make g++ && npm ci --omit=dev && npm cache clean --force

# ---------- Stage 3: the image that actually runs ----------
FROM node:26-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000

# Security: scanners (Trivy) check everything in the image, including tools we never use.
# 1) apk upgrade: take the newest patched Alpine packages instead of the ones frozen in the base image.
# 2) remove npm, npx, corepack and yarn: the app starts with "node" directly, and the copies of
#    npm's own dependencies that ship inside the node image are a common source of findings.
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
              /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*

# Root owns the files and the app can only read them, so a hacked process cannot change the code.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# The migration runner looks for ./migrations next to ./dist
COPY migrations ./migrations

# The official node image already has an unprivileged user called "node".
USER node

EXPOSE 3000

# Marks the container unhealthy if /health stops answering with 200.
# Uses Node itself (no curl/wget needed in the image).
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Exec form (not "npm start"): node is PID 1 and receives SIGTERM directly for a clean shutdown.
CMD ["node", "dist/server.js"]