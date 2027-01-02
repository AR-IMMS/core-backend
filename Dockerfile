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

# Temporary Debian security overlays:
# - libc6=2.41-12+deb13u6 for CVE-2026-136270 (DSA-6693-1)
# - libssl3t64=3.5.10-1~deb13u1 for CVE-2026-107494 & CVE-2026-124709
# Remove the corresponding entry and stage when the pinned Distroless image
# includes these versions.
FROM ${RUNTIME_IMAGE} AS runtime-base

FROM ${BUILD_IMAGE} AS debian-security

WORKDIR /tmp/debian-security
COPY --from=runtime-base /var/lib/dpkg/status.d/libc6 /tmp/runtime-libc6-status
COPY --from=runtime-base /var/lib/dpkg/status.d/libssl3t64 /tmp/runtime-libssl3t64-status

RUN set -eux; \
    grep -Fx 'Version: 2.41-12+deb13u5' /tmp/runtime-libc6-status; \
    grep -Fx 'Version: 3.5.9-1~deb13u1' /tmp/runtime-libssl3t64-status; \
    apt-get update; \
    apt-get download libc6=2.41-12+deb13u6 libssl3t64=3.5.10-1~deb13u1; \
    mkdir -p /security-patch/var/lib/dpkg/status.d; \
    for spec in "libc6:2.41-12+deb13u6" "libssl3t64:3.5.10-1~deb13u1"; do \
      pkg="${spec%%:*}"; \
      expected="${spec#*:}"; \
      set -- "${pkg}"_*.deb; \
      test "$#" -eq 1; \
      test "$(dpkg-deb --field "$1" Version)" = "$expected"; \
      dpkg-deb --extract "$1" /security-patch; \
      { dpkg-deb --field "$1"; printf 'Status: install ok installed\n'; } \
          > "/security-patch/var/lib/dpkg/status.d/${pkg}"; \
    done

FROM runtime-base AS runtime

COPY --from=debian-security /security-patch/ /

ENV NODE_ENV=production
WORKDIR /app

COPY --from=production-dependencies --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=build --chown=65532:65532 /app/dist ./dist
COPY --chown=65532:65532 package.json ./package.json

USER 65532:65532

EXPOSE 8080

ENTRYPOINT ["/nodejs/bin/node"]
CMD ["dist/main.js"]