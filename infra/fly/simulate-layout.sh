#!/usr/bin/env bash
# Simulates the runtime layout of the extractor image (/opt/sd/{sandbox,payload}) without Docker and runs a
# generated fixture archive through the real sandbox. Run as root from the repo root, after `pnpm build`.
# This validates the layout and the launcher contract. It does NOT validate the Dockerfile.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SIM=/var/tmp/sd-layout-$$   # not /tmp: the sandbox mounts its own tmpfs over /tmp
OUT=$SIM/job-out
cleanup() { mountpoint -q "$OUT" 2>/dev/null && umount "$OUT" || true; rm -rf "$SIM"; }
trap cleanup EXIT
mkdir -p "$SIM/opt/sd/sandbox" "$SIM/opt/sd/payload" "$SIM/repo/o-r-1/src"
cp "$ROOT"/apps/extractor/sandbox/{launch.sh,init.sh,seccomp-exec} "$SIM/opt/sd/sandbox/"
cp "$ROOT/apps/extractor/dist/sd-extract.mjs" "$SIM/opt/sd/payload/"
chmod 0755 "$SIM"/opt/sd/sandbox/* ; chmod 0444 "$SIM/opt/sd/payload/sd-extract.mjs"
printf 'export const a = 1;\n' > "$SIM/repo/o-r-1/src/a.ts"
tar -czf "$SIM/a.tgz" -C "$SIM/repo" o-r-1
NODE="$(command -v node)"; NODE_ROOT="$(dirname "$(dirname "$NODE")")"
EXTRA=(); case "$NODE_ROOT" in /usr|/) ;; *) EXTRA=(--ro-bind "$NODE_ROOT");; esac
status=0
"$SIM/opt/sd/sandbox/launch.sh" --out "$OUT" --ro-bind "$SIM/opt/sd/payload" "${EXTRA[@]}" -- "$NODE" "$SIM/opt/sd/payload/sd-extract.mjs" --out /out < "$SIM/a.tgz" > "$SIM/stdout" || status=$?
grep -q '"ok":true' "$SIM/stdout" || { echo "simulate-layout: FAIL (exit $status)"; cat "$SIM/stdout"; exit 1; }
test -f "$OUT/tree/src/a.ts" || { echo "simulate-layout: FAIL (no output tree)"; exit 1; }
echo "simulate-layout: OK (layout and launcher contract only; the image itself is unbuilt)"
