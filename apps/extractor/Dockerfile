# syntax=docker/dockerfile:1
# Extractor runtime image. Build from the REPOSITORY ROOT:
#   docker build -f apps/extractor/Dockerfile -t sd-extractor .
# STATUS: never built in the authoring environment (no Docker daemon was available). The Fly isolation gate
# is separate and still required (see infra/fly/README.md).

# ---- build stage: compiles seccomp-exec, bundles the extractor into one file -------------------------------
FROM node:22.23.5-bookworm AS build
RUN npm install -g pnpm@12.21.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/config ./packages/config
COPY packages/secrets ./packages/secrets
COPY apps/extractor ./apps/extractor
RUN pnpm install --frozen-lockfile --filter "@system-dna/extractor..."
RUN pnpm --filter "@system-dna/extractor..." build \
 && test -x apps/extractor/sandbox/seccomp-exec \
 && test -s apps/extractor/dist/sd-extract.mjs

# ---- runtime stage: only what the sandbox needs ------------------------------------------------------------
FROM node:22.23.5-bookworm-slim AS runtime
# util-linux (unshare, setpriv, prlimit, mount, pivot_root) ships in bookworm-slim. Nothing is installed here,
# and package managers are removed so the image holds no tooling an escaped process could use.
RUN set -eux; \
    for t in unshare setpriv prlimit mount pivot_root; do command -v "$t" >/dev/null; done; \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* \
           /var/lib/apt/lists/* /usr/bin/apt /usr/bin/apt-get /usr/bin/dpkg 2>/dev/null || true
WORKDIR /opt/sd
COPY --from=build /repo/apps/extractor/sandbox/launch.sh /repo/apps/extractor/sandbox/init.sh /repo/apps/extractor/sandbox/seccomp-exec ./sandbox/
COPY --from=build /repo/apps/extractor/dist/sd-extract.mjs ./payload/sd-extract.mjs
RUN chmod 0755 sandbox/launch.sh sandbox/init.sh sandbox/seccomp-exec \
 && chmod 0444 payload/sd-extract.mjs \
 && chown -R root:root /opt/sd
# The launcher must start as root (it creates namespaces and mounts); the extractor itself runs as uid 61234
# inside the sandbox. The worker calls: /opt/sd/sandbox/launch.sh --ro-bind /opt/sd/payload -- node /opt/sd/payload/sd-extract.mjs --out /out
CMD ["/bin/sleep", "infinity"]
