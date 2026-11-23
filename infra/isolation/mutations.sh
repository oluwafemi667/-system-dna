#!/usr/bin/env bash
# Weakens the sandbox one control at a time and reports which matrix checks notice.
# A control whose removal changes nothing is either redundant (another layer covers it) or untested.
# Run from the repo root, as root. Mutants live under /home because the sandbox mounts over /tmp.
set -uo pipefail
M=/home/claude/sd-mut; # cgroups unavailable (the likely Fly case): the rlimits are then the only resource controls, so each must be individually noticed.
nocg() { name="$1"; f="$2"; a="$3"; b="$4"; d="$M/$name"; mkdir -p "$d"; cp apps/extractor/sandbox/* "$d/"
  sed -i 's#^elif \[\[ -d /sys/fs/cgroup/memory \&\& -w /sys/fs/cgroup/memory \]\]; then#elif false; then#' "$d/launch.sh"
  if [[ -n "$a" ]]; then python3 - "$d/$f" "$a" "$b" <<'PY'
import sys
p,a,b=sys.argv[1:4]; s=open(p).read(); assert a in s,(p,a); open(p,'w').write(s.replace(a,b,1))
PY
  fi
  printf "%-18s" "$name"; timeout 240 node infra/isolation/matrix.mjs --launch "$d/launch.sh" 2>&1 | grep -E "^FAIL" | awk '{print $2}' | tr '\n' ' '; echo; }
nocg nocg-baseline   init.sh "" ""
nocg nocg-no-pids    init.sh '--nproc="$SD_PIDS" ' ''
nocg nocg-no-as      init.sh '--as=$((SD_MEM_MB * 1024 * 1024)) ' ''
nocg nocg-no-cpu     init.sh '--cpu="$SD_CPU_S" ' ''
rm -rf "$M"
mut() { name="$1"; f="$2"; a="$3"; b="$4"; mkdir -p "$M/$name"; cp apps/extractor/sandbox/* "$M/$name/"
  python3 - "$M/$name/$f" "$a" "$b" <<'PY'
import sys
p,a,b=sys.argv[1:4]; s=open(p).read(); assert a in s,(p,a); open(p,'w').write(s.replace(a,b,1))
PY
  printf "%-18s" "$name"; timeout 240 node infra/isolation/matrix.mjs --launch "$M/$name/launch.sh" 2>&1 | grep -E "^FAIL" | awk '{print $2}' | tr '\n' ' '; echo; }
# Network namespace AND seccomp both removed: the only remaining control is "nothing to reach", so the reachability probes must now fail.
mkdir -p "$M/no-netns-no-seccomp"; cp apps/extractor/sandbox/* "$M/no-netns-no-seccomp/"
sed -i 's/unshare --net --pid/unshare --pid/' "$M/no-netns-no-seccomp/launch.sh"
sed -i 's/"\$SD_SECCOMP" -- "\$@"/"$@"/' "$M/no-netns-no-seccomp/init.sh"
printf "%-18s" no-netns-no-seccomp; timeout 240 node infra/isolation/matrix.mjs --launch "$M/no-netns-no-seccomp/launch.sh" 2>&1 | grep -E "^FAIL" | awk '{print $2}' | tr '\n' ' '; echo
mut keep-caps       init.sh   "--bounding-set=-all " ""
mut no-netns        launch.sh "unshare --net --pid" "unshare --pid"
mut no-seccomp      init.sh   '"$SD_SECCOMP" -- "$@"' '"$@"'
mut env-leak        init.sh   "exec env -i PATH" "exec env PATH"
mut writable-root   init.sh   'mount -o remount,ro,bind /' ':'
mut no-pidns        launch.sh "--net --pid --fork" "--net --fork"
mut no-pids-rlimit  init.sh   '--nproc="$SD_PIDS" ' ''
mut no-quota        launch.sh 'size=${OUT_MB}m,' 'size=60000m,'
mut no-cpu-limit    init.sh   '--cpu="$SD_CPU_S" ' ''
mut no-private-mnt  init.sh   'mount --make-rprivate /' ':'
# cgroups unavailable (the likely Fly case): the rlimits are then the only resource controls, so each must be individually noticed.
nocg() { name="$1"; f="$2"; a="$3"; b="$4"; d="$M/$name"; mkdir -p "$d"; cp apps/extractor/sandbox/* "$d/"
  sed -i 's#^elif \[\[ -d /sys/fs/cgroup/memory \&\& -w /sys/fs/cgroup/memory \]\]; then#elif false; then#' "$d/launch.sh"
  if [[ -n "$a" ]]; then python3 - "$d/$f" "$a" "$b" <<'PY'
import sys
p,a,b=sys.argv[1:4]; s=open(p).read(); assert a in s,(p,a); open(p,'w').write(s.replace(a,b,1))
PY
  fi
  printf "%-18s" "$name"; timeout 240 node infra/isolation/matrix.mjs --launch "$d/launch.sh" 2>&1 | grep -E "^FAIL" | awk '{print $2}' | tr '\n' ' '; echo; }
nocg nocg-baseline   init.sh "" ""
nocg nocg-no-pids    init.sh '--nproc="$SD_PIDS" ' ''
nocg nocg-no-as      init.sh '--as=$((SD_MEM_MB * 1024 * 1024)) ' ''
nocg nocg-no-cpu     init.sh '--cpu="$SD_CPU_S" ' ''
rm -rf "$M"
