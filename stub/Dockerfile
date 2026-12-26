# ── Dev: used by docker-compose for local development ────────────────────────
FROM node:22-alpine AS dev

RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# bin/lib/mirror.ts shells out to `git ls-files`, and its spec runs in this
# container under bin/test-unit. After the install layer on purpose, so adding
# it does not invalidate the cached node_modules. Dev/test only.
RUN apk add --no-cache git

# `bin/test-unit` runs the runner's and the commands' specs in this container,
# and they run the real scripts: the runner is bash, and every command's
# shebang is `env -S`, which BusyBox's env does not take. Dev/test only, after
# the install layer like git.
RUN apk add --no-cache bash coreutils

EXPOSE 3000 24678

CMD ["pnpm", "dev", "--host", "0.0.0.0"]

# ── Prod: multi-stage build for deployment ───────────────────────────────────
FROM node:22-alpine AS deps

RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build

COPY . .
RUN pnpm build

FROM node:22-alpine AS prod

# node:22-alpine leaves NODE_ENV unset, so without this line every library
# guard that keys off `process.env.NODE_ENV === 'production'` is disarmed in
# production.
ENV NODE_ENV=production

WORKDIR /app

COPY --from=build /app/.output .output

EXPOSE 3000

CMD ["node", ".output/server/index.mjs"]
