# syntax=docker/dockerfile:1.7

ARG BUILD_IMAGE=node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs22-debian13:nonroot@sha256:c73ddeb03e1dc2d579aa111c83d6699c6b8b487e35c0c631d4a3a20229fc25ee

FROM ${BUILD_IMAGE} AS base

WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

RUN corepack enable

FROM base AS build

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN --mount=type=cache,target=/root/.cache/node/corepack \
    HUSKY=0 corepack pnpm install --frozen-lockfile

COPY . .

RUN HUSKY=0 corepack pnpm build

FROM base AS production-dependencies

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Remove the development-only prepare hook.
RUN node -e "const fs=require('node:fs'); const p=JSON.parse(fs.readFileSync('package.json','utf8')); delete p.scripts?.prepare; fs.writeFileSync('package.json', JSON.stringify(p));"

RUN --mount=type=cache,target=/root/.cache/node/corepack \
    HUSKY=0 corepack pnpm install --prod --frozen-lockfile

FROM ${RUNTIME_IMAGE} AS runtime

ENV NODE_ENV=production
WORKDIR /app

COPY --from=production-dependencies --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=build --chown=65532:65532 /app/dist ./dist
COPY --chown=65532:65532 package.json ./package.json

USER 65532:65532

EXPOSE 8080

ENTRYPOINT ["/nodejs/bin/node"]
CMD ["dist/main.js"]