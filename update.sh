#!/bin/sh
# exe-host-update: ship main without a hand. Run by exe-host-update.timer (installed by bootstrap.sh as /usr/local/sbin/exe-host-update).
# Fetches origin main, fast-forwards /opt/exe-host to it, and runs bootstrap.sh whenever the checked-out commit is not the one the last
# successful bootstrap recorded, so a failed bootstrap is retried on the next round instead of being skipped because HEAD already moved.
# Refuses (exit 1, nothing changed) when the checkout has diverged from origin/main or has tracked edits: a hand change on the VM is never
# overwritten. Untracked files (src/, the facto build cache) are left alone. Merging to main is the deploy; there is no other gate.
#   exe-host-update          fetch, fast-forward, bootstrap when needed
#   exe-host-update --dry    say what it would do; change nothing
set -eu
dir="${EXE_HOST_DIR:-/opt/exe-host}"
stamp="${EXE_HOST_DEPLOYED:-/var/lib/exe-host/deployed}"
bootstrap="${EXE_HOST_BOOTSTRAP:-$dir/bootstrap.sh}"
branch="${EXE_HOST_BRANCH:-main}"
dry=0; [ "${1:-}" = --dry ] && dry=1

# One run at a time (the timer and a hand-run bootstrap job must not interleave).
if [ -z "${EXE_HOST_UPDATE_LOCKED:-}" ] && command -v flock >/dev/null 2>&1; then
  mkdir -p "$(dirname "$stamp")"
  # -E 0: when another run holds the lock, exit 0 (that run does the work).
  EXE_HOST_UPDATE_LOCKED=1 exec flock -n -E 0 "$(dirname "$stamp")/update.lock" "$0" "$@"
fi

g() { git -C "$dir" "$@"; }
g fetch -q origin "$branch"
head=$(g rev-parse HEAD)
want=$(g rev-parse "origin/$branch")

if [ "$head" != "$want" ]; then
  if ! g merge-base --is-ancestor "$head" "$want"; then
    echo "exe-host-update: refusing: $dir at $(g rev-parse --short HEAD) is not an ancestor of origin/$branch $(g rev-parse --short "$want") (diverged; fix by hand)" >&2
    exit 1
  fi
  if ! g diff --quiet HEAD -- || ! g diff --cached --quiet HEAD --; then
    echo "exe-host-update: refusing: $dir has tracked edits; not overwriting them:" >&2
    g status --short --untracked-files=no >&2
    exit 1
  fi
  if [ $dry -eq 1 ]; then echo "exe-host-update: would fast-forward $(g rev-parse --short HEAD)..$(g rev-parse --short "$want") and bootstrap"; exit 0; fi
  g merge -q --ff-only "$want"
  echo "exe-host-update: fast-forwarded to $(g log -1 --format='%h %s')"
  head=$want
fi

last=$(cat "$stamp" 2>/dev/null || true)
if [ "$last" = "$head" ]; then echo "exe-host-update: up to date at $(g rev-parse --short HEAD)"; exit 0; fi
if [ $dry -eq 1 ]; then echo "exe-host-update: would bootstrap $(g rev-parse --short HEAD) (last bootstrapped: ${last:-none})"; exit 0; fi
"$bootstrap"
mkdir -p "$(dirname "$stamp")"
echo "$head" > "$stamp.tmp" && mv "$stamp.tmp" "$stamp"
echo "exe-host-update: deployed $(g rev-parse --short HEAD)"
