#!/usr/bin/env bash
# Runs inside the new namespaces, as root, once. Builds the confined root, then drops everything
# and execs the command. Not meant to be run directly: use launch.sh.
set -euo pipefail
fail() { echo "sandbox-init: $*" >&2; exit 125; }

mount --make-rprivate /
NEW=/run/sd-root-$$
mkdir -p "$NEW" && mount -t tmpfs -o size=2m,mode=0755 tmpfs "$NEW"
mkdir -p "$NEW"/{usr,proc,dev,tmp,out,oldroot}

ro_bind() { # src [dst]
  local src="$1" dst="$NEW/${2:-$1}"
  [[ -e "$src" ]] || fail "missing bind source $src"
  if [[ -d "$src" ]]; then mkdir -p "$dst"; else mkdir -p "$(dirname "$dst")"; : > "$dst"; fi
  mount --bind "$src" "$dst"
  mount -o remount,bind,ro,nosuid,nodev "$dst"
}
ro_bind /usr
# Merged-/usr systems: /bin /lib /lib64 /sbin are symlinks into /usr. Elsewhere they are real directories.
for d in bin lib lib64 sbin; do
  if [[ -L "/$d" ]]; then ln -s "$(readlink "/$d")" "$NEW/$d"; elif [[ -d "/$d" ]]; then ro_bind "/$d"; fi
done
for b in $SD_BINDS; do ro_bind "$b"; done

# Only the device nodes the extractor can use.
for dev in null zero urandom; do : > "$NEW/dev/$dev"; mount --bind "/dev/$dev" "$NEW/dev/$dev"; done
mount -t proc -o nosuid,nodev,noexec proc "$NEW/proc"
mount -t tmpfs -o size=64m,nr_inodes=4096,mode=1777,nosuid,nodev,noexec tmpfs "$NEW/tmp"
mount --bind "$SD_OUT" "$NEW/out"
mount -o remount,bind,nosuid,nodev,noexec "$NEW/out"

hostname sandbox
cd "$NEW"
pivot_root . oldroot
cd /
umount -l /oldroot && rmdir /oldroot
mount -o remount,ro,bind /

# Everything below is the unprivileged side. env -i: the caller's environment never reaches the command.
exec env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent LANG=C.UTF-8 NODE_OPTIONS= \
  prlimit --nproc="$SD_PIDS" --nofile=256 --core=0 --cpu="$SD_CPU_S" --fsize=$((64 * 1024 * 1024)) --memlock=0 --as=$((SD_MEM_MB * 1024 * 1024)) \
  setpriv --reuid="$SD_UID" --regid="$SD_UID" --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs --pdeathsig=KILL \
  "$SD_SECCOMP" -- "$@"
