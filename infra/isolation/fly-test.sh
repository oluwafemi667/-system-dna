#!/usr/bin/env bash
# THE FLY GATE. Runs the isolation matrix inside a real, throwaway Fly Machine and saves the result.
#
#   export FLY_ACCESS_TOKEN=...      (or run `fly auth login` first). Never paste a token into chat or a file.
#   infra/isolation/fly-test.sh --org YOUR_ORG [--region iad] [--keep]
#
# What it does:
#   1. creates a throwaway app (no services, no volumes) and ONE machine from the official node:22-bookworm-slim image
#   2. copies the sandbox and the matrix into it, builds the seccomp helper there
#   3. runs infra/isolation/matrix.mjs INSIDE the machine: first unconfined (the baseline, which must be able
#      to reach the network and its own control listeners), then confined by apps/extractor/sandbox/launch.sh
#   4. saves the JSON report and the raw log under infra/isolation/results/
#   5. destroys the app (and with it the machine) unless --keep
#
# What it can and cannot show:
#   - Fly Machines have no "no network" setting. This tests the design we actually use: the extractor runs as a
#     confined child of the worker inside a one-job-per-machine VM, in an empty network namespace.
#   - It passes only if the confined run reaches nothing AND the unconfined baseline reached something,
#     otherwise the "cannot reach" results would prove nothing.
# Cost: one shared-cpu machine for a few minutes. Cents.
set -euo pipefail

ORG=""; REGION="iad"; KEEP=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --org) ORG="$2"; shift 2;;
    --region) REGION="$2"; shift 2;;
    --keep) KEEP=1; shift;;
    *) echo "unknown option $1" >&2; exit 2;;
  esac
done
[[ -n "$ORG" ]] || { echo "--org is required" >&2; exit 2; }
command -v fly >/dev/null 2>&1 || command -v flyctl >/dev/null 2>&1 || { echo "install flyctl first" >&2; exit 2; }
FLY="$(command -v fly || command -v flyctl)"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
APP="sd-iso-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
RES="$ROOT/infra/isolation/results"; mkdir -p "$RES"
LOG="$RES/fly-$STAMP.log"; REPORT="$RES/fly-$STAMP.json"
BUNDLE="$(mktemp -d)/bundle.tgz"

"$FLY" auth whoami >/dev/null || { echo "not logged in: run 'fly auth login' or set FLY_ACCESS_TOKEN" >&2; exit 2; }

cleanup() { if [[ $KEEP == 0 ]]; then "$FLY" apps destroy "$APP" -y >/dev/null 2>&1 && echo "destroyed app $APP" || echo "COULD NOT DESTROY $APP: delete it in the dashboard" >&2; else echo "kept app $APP"; fi; }
trap cleanup EXIT

tar -czf "$BUNDLE" -C "$ROOT" apps/extractor/sandbox/launch.sh apps/extractor/sandbox/init.sh apps/extractor/sandbox/seccomp-exec.c infra/isolation/probe.mjs infra/isolation/matrix.mjs

echo "creating app $APP in org $ORG"
"$FLY" apps create "$APP" --org "$ORG" -y >/dev/null
echo "starting machine in $REGION"
MID="$("$FLY" machine run node:22-bookworm-slim sleep 1800 \
  --app "$APP" --region "$REGION" --vm-memory 2048 --vm-cpus 2 --restart no --detach \
  --metadata purpose=isolation-test \
  --file-local "/tmp/bundle.tgz=$BUNDLE" 2>&1 | tee -a "$LOG" | sed -n 's/.*Machine ID: *\([a-z0-9]*\).*/\1/p' | head -1)"
[[ -n "$MID" ]] || { echo "could not read the machine id, see $LOG" >&2; exit 3; }
sleep 15

ex() { "$FLY" machine exec "$MID" "$1" --app "$APP" --timeout "${2:-600}" 2>&1 | tee -a "$LOG"; }

echo "--- environment" | tee -a "$LOG"
ex "sh -c 'uname -r; id; cat /proc/self/cgroup | head -3; cat /sys/fs/cgroup/cgroup.controllers 2>&1 | head -1; which unshare setpriv prlimit pivot_root mountpoint timeout'"
echo "--- build" | tee -a "$LOG"
ex "sh -c 'mkdir -p /opt/sd && cd /opt/sd && tar xzf /tmp/bundle.tgz && apt-get update -qq && apt-get install -y -qq --no-install-recommends gcc libc6-dev >/dev/null && cd apps/extractor/sandbox && gcc -O2 -Wall -o seccomp-exec seccomp-exec.c && chmod +x launch.sh init.sh seccomp-exec && echo built'" 900
echo "--- matrix" | tee -a "$LOG"
# Targets that matter on Fly: public DNS and internet, the metadata-style address, the private network resolver, and the internal API.
API6="$(ex "getent hosts _api.internal" 30 | awk 'NR==1{print $1}' || true)"
EXT="1.1.1.1:443,8.8.8.8:53,[2606:4700:4700::1111]:443,169.254.169.254:80,[fdaa::3]:53${API6:+,[$API6]:4280}"
ex "sh -c 'cd /opt/sd && node infra/isolation/matrix.mjs --external \"$EXT\" --json /tmp/report.json; echo matrix-exit=\$?'" 900
ex "cat /tmp/report.json" 60 | sed -n '/^{/,$p' > "$REPORT" || true

node - "$REPORT" <<'JS'
const fs = require("fs");
let r;
try { r = JSON.parse(fs.readFileSync(process.argv[2], "utf8")); } catch { console.error("\nGATE NOT SATISFIED: no readable report was produced. See the log."); process.exit(1); }
const informative = r.externalReachableFromBaseline.length > 0;
console.log(`\n${r.passed}/${r.passed + r.failed} checks passed on kernel ${r.host.kernel}, cgroup ${r.cgroup}`);
console.log(`External targets the UNCONFINED baseline reached: ${r.externalReachableFromBaseline.join(", ") || "none"}`);
for (const f of r.results.filter((x) => !x.pass)) console.log(`FAIL ${f.id}: ${JSON.stringify(f.evidence)}`);
if (r.failed) { console.log("\nGATE NOT SATISFIED: confinement checks failed."); process.exit(1); }
if (!informative) { console.log("\nGATE NOT SATISFIED: the baseline could reach no external target, so 'cannot reach' proves nothing."); process.exit(1); }
console.log("\nGATE SATISFIED for the process-level network isolation test on this Fly Machine.");
JS
