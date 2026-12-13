#!/bin/sh
# update.sh (exe-host-update.timer) ships main: it fast-forwards the checkout to origin main and bootstraps when the commit is not the
# last one bootstrapped, retries a failed bootstrap, and refuses a diverged or hand-edited checkout without changing it. Local git
# repositories only; bootstrap is a stub. Run: sh tests/update-test.sh
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
export GIT_CONFIG_GLOBAL="$t/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.email t@example.invalid; git config --global user.name t; git config --global commit.gpgsign false
git config --global init.defaultBranch main
git init -q --bare "$t/origin.git"
git clone -q "$t/origin.git" "$t/up" 2>/dev/null
commit() { echo "$2" > "$t/up/$1"; git -C "$t/up" add "$1"; git -C "$t/up" commit -qm "$2"; git -C "$t/up" push -q origin HEAD:main; }
commit a one
git clone -q "$t/origin.git" "$t/vm"
printf '#!/bin/sh\necho boot >> "%s/calls"\n[ ! -f "%s/fail" ]\n' "$t" "$t" > "$t/bootstrap"; chmod +x "$t/bootstrap"
run() { : > "$t/calls"; EXE_HOST_UPDATE_LOCKED=1 EXE_HOST_DIR="$t/vm" EXE_HOST_DEPLOYED="$t/state/deployed" EXE_HOST_BOOTSTRAP="$t/bootstrap" \
  sh "$here/update.sh" "$@" >"$t/out" 2>&1; }
boots() { grep -c boot "$t/calls" || true; }
fail=0

run; [ "$(boots)" = 1 ] || { echo "FAIL: first run did not bootstrap (no stamp yet)"; fail=1; }
run; [ "$(boots)" = 0 ] || { echo "FAIL: up-to-date run bootstrapped again"; fail=1; }
commit b two
run --dry; [ "$(boots)" = 0 ] && [ "$(git -C "$t/vm" rev-parse HEAD)" != "$(git -C "$t/up" rev-parse HEAD)" ] \
  || { echo "FAIL: --dry changed something"; fail=1; }
run; [ "$(boots)" = 1 ] && [ "$(git -C "$t/vm" rev-parse HEAD)" = "$(git -C "$t/up" rev-parse HEAD)" ] \
  || { echo "FAIL: a new main commit was not fast-forwarded and bootstrapped"; cat "$t/out"; fail=1; }

commit c three; touch "$t/fail"
run || true; [ "$(boots)" = 1 ] || { echo "FAIL: bootstrap not attempted after a new commit"; fail=1; }
rm "$t/fail"
run; [ "$(boots)" = 1 ] || { echo "FAIL: a failed bootstrap was not retried on the next round"; fail=1; }
run; [ "$(boots)" = 0 ] || { echo "FAIL: bootstrapped again after the retry succeeded"; fail=1; }

commit d four; echo hand > "$t/vm/a"
if run; then echo "FAIL: a tracked hand edit did not refuse"; fail=1; fi
[ "$(boots)" = 0 ] && [ "$(cat "$t/vm/a")" = hand ] || { echo "FAIL: a refused run changed the checkout or bootstrapped"; fail=1; }
git -C "$t/vm" checkout -q -- a

echo local > "$t/vm/z"; git -C "$t/vm" add z; git -C "$t/vm" commit -qm local
before=$(git -C "$t/vm" rev-parse HEAD)
if run; then echo "FAIL: a diverged checkout did not refuse"; fail=1; fi
[ "$(boots)" = 0 ] && [ "$(git -C "$t/vm" rev-parse HEAD)" = "$before" ] || { echo "FAIL: a diverged checkout was moved or bootstrapped"; fail=1; }

[ $fail -eq 0 ] && echo "ok: update.sh ships main, retries a failed bootstrap, refuses diverged or edited checkouts"
exit $fail
