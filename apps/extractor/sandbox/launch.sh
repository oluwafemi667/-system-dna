#!/usr/bin/env bash
# Run a command as the extractor sandbox. Must start as root (it creates namespaces and mounts).
#
#   launch.sh --out DIR [options] -- COMMAND [ARGS...]
#
# What the confined process gets:
#   - no network: a new network namespace with nothing in it (not even a working loopback)
#   - no other processes: new PID namespace, fresh /proc
#   - no host filesystem: a new root holding only read-only binds of what it needs, plus
#     /out (a size-limited tmpfs, the only writable place that survives the process) and /tmp
#   - no privileges: uid 61234, no supplementary groups, empty capability bounding set,
#     no_new_privs, seccomp denylist (seccomp-exec)
#   - limits: rlimits, cgroup memory/pids/cpu where cgroups are writable, wall-clock timeout
#   - a scrubbed environment: nothing from the caller's environment is passed on
# stdin, stdout and stderr are inherited, so the compressed archive can be piped straight in.
#
# Options:
#   --out DIR            job scratch directory (created if missing). A tmpfs is mounted on it.
#   --out-mb N [--discard-out]           size of that tmpfs in MiB (default 1100, smaller than the 1.5 GiB cap)
#   --out-inodes N       inode limit of that tmpfs (default 300000)
#   --mem-mb N           memory limit in MiB (default 2048)
#   --pids N             process limit (default 64)
#   --cpu-seconds N      CPU time limit (default 120)
#   --timeout N          wall-clock limit in seconds, enforced by KILL (default 180)
#   --ro-bind PATH       extra read-only bind (repeatable). The command's own files go here.
#   --uid N              unprivileged uid (default 61234)
# Exit codes: the command's own, 124 on timeout, 125 on sandbox setup failure.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DISCARD=0; OUT=""; OUT_MB=1100; OUT_INODES=300000; MEM_MB=2048; PIDS=64; CPU_S=120; TIMEOUT=180; UID_=61234
BINDS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT="$2"; shift 2;;
    --discard-out) DISCARD=1; shift;;
    --out-mb) OUT_MB="$2"; shift 2;;
    --out-inodes) OUT_INODES="$2"; shift 2;;
    --mem-mb) MEM_MB="$2"; shift 2;;
    --pids) PIDS="$2"; shift 2;;
    --cpu-seconds) CPU_S="$2"; shift 2;;
    --timeout) TIMEOUT="$2"; shift 2;;
    --ro-bind) BINDS+=("$2"); shift 2;;
    --uid) UID_="$2"; shift 2;;
    --) shift; break;;
    *) echo "launch.sh: unknown option $1" >&2; exit 125;;
  esac
done
[[ -n "$OUT" && $# -gt 0 ]] || { echo "launch.sh: --out and a command are required" >&2; exit 125; }
[[ "$(id -u)" == 0 ]] || { echo "launch.sh: must run as root" >&2; exit 125; }
for v in OUT_MB OUT_INODES MEM_MB PIDS CPU_S TIMEOUT UID_; do [[ "${!v}" =~ ^[0-9]+$ ]] || { echo "launch.sh: $v must be a number" >&2; exit 125; }; done
SECCOMP="$HERE/seccomp-exec"
BINDS+=("$HERE")   # the helper must exist inside the new root
[[ -x "$SECCOMP" ]] || { echo "launch.sh: $SECCOMP is not built (gcc -O2 -o seccomp-exec seccomp-exec.c)" >&2; exit 125; }

mkdir -p "$OUT"
mountpoint -q "$OUT" || mount -t tmpfs -o "size=${OUT_MB}m,nr_inodes=${OUT_INODES},mode=0700,uid=${UID_},gid=${UID_},nosuid,nodev,noexec" tmpfs "$OUT"

# cgroup: best effort, and reported either way so a test can tell what was actually applied.
CG=""; CG_NOTE="none"
if [[ -w /sys/fs/cgroup/cgroup.procs && -r /sys/fs/cgroup/cgroup.controllers ]]; then
  # cgroup v2
  CG="/sys/fs/cgroup/sd-extract-$$"
  if mkdir "$CG" 2>/dev/null; then
    echo "+memory +pids +cpu" > /sys/fs/cgroup/cgroup.subtree_control 2>/dev/null || true
    echo "$((MEM_MB * 1024 * 1024))" > "$CG/memory.max" 2>/dev/null && echo "$((MEM_MB * 1024 * 1024))" > "$CG/memory.swap.max" 2>/dev/null || true
    echo "$PIDS" > "$CG/pids.max" 2>/dev/null || true
    echo "100000 100000" > "$CG/cpu.max" 2>/dev/null || true
    CG_NOTE="v2"
  else CG=""; fi
elif [[ -d /sys/fs/cgroup/memory && -w /sys/fs/cgroup/memory ]]; then
  # cgroup v1
  CG_NOTE="v1"
  for c in memory pids cpu; do mkdir -p "/sys/fs/cgroup/$c/sd-extract-$$" 2>/dev/null || CG_NOTE="partial"; done
  echo "$((MEM_MB * 1024 * 1024))" > "/sys/fs/cgroup/memory/sd-extract-$$/memory.limit_in_bytes" 2>/dev/null || CG_NOTE="partial"
  echo "$((MEM_MB * 1024 * 1024))" > "/sys/fs/cgroup/memory/sd-extract-$$/memory.memsw.limit_in_bytes" 2>/dev/null || true
  echo "$PIDS" > "/sys/fs/cgroup/pids/sd-extract-$$/pids.max" 2>/dev/null || CG_NOTE="partial"
  CG="v1"
fi
join_cgroup() {
  case "$CG_NOTE" in
    v2) echo $$ > "$CG/cgroup.procs";;
    v1|partial) for c in memory pids cpu; do echo $$ > "/sys/fs/cgroup/$c/sd-extract-$PPID_ID/cgroup.procs" 2>/dev/null || true; done;;
  esac
}
cleanup_cgroup() {
  case "$CG_NOTE" in
    v2) rmdir "$CG" 2>/dev/null || true;;
    v1|partial) for c in memory pids cpu; do rmdir "/sys/fs/cgroup/$c/sd-extract-$$" 2>/dev/null || true; done;;
  esac
}
PPID_ID=$$
# The scratch tmpfs holds RAM. By default it is left mounted so the caller can collect the output, and the CALLER
# must then `umount "$OUT"`. With --discard-out the launcher unmounts it.
cleanup_out() { [[ "$DISCARD" == 1 ]] && umount "$OUT" 2>/dev/null || true; }
trap "cleanup_cgroup; rmdir /run/sd-root-1 2>/dev/null || true; cleanup_out" EXIT
join_cgroup   # children inherit this cgroup

echo "sandbox: cgroup=$CG_NOTE" >&2
export SD_OUT="$OUT" SD_UID="$UID_" SD_CPU_S="$CPU_S" SD_MEM_MB="$MEM_MB" SD_PIDS="$PIDS" SD_SECCOMP="$SECCOMP" SD_CGROUP="$CG_NOTE"
export SD_BINDS="${BINDS[*]:-}"

set +e
timeout -s TERM -k 5 "$TIMEOUT" \
  unshare --net --pid --fork --kill-child --mount --ipc --uts \
  -- "$HERE/init.sh" "$@"
rc=$?
set -e
[[ $rc == 124 || $rc == 137 ]] && rc=124
exit $rc
