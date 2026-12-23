# A Dockerfile is a recipe for an image: a packaged, read-only copy of an app with
# everything it needs to run. A container is a running copy of an image.
#
# Two stages ("multi-stage build"):
#   build   - has TypeScript and dev tools; turns .ts into .js
#   runtime - only Node, production packages and the .js files. Smaller and safer.
# The build context is the repository root (see docker-compose.yml).

# ---------- Stage 1: build ----------
FROM node:22-alpine AS build
WORKDIR /app

# Copy the package files first. Docker caches each step, so `npm ci` only re-runs
# when the dependencies change, not on every code change.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY mock-hr ./mock-hr
RUN npx tsc -p mock-hr/tsconfig.json

# ---------- Stage 2: runtime ----------
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/build/mock-hr ./

# Don't run as root inside the container: if the app is ever exploited, the
# attacker gets an ordinary user, not root.
USER node

EXPOSE 4000
CMD ["node", "server.js"]
