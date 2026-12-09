#!/bin/sh
# backup.sh must not file-copy facto-pg's live data directory (a file copy of a running Postgres is not a restorable
# backup; it is ~88 GB). Instead it takes a pg_dump while facto-pg runs, before restic, into a directory that IS
# backed up. Stubs restic and docker on PATH and points backup.sh at temp config and dump dirs.
# Run: sh tests/backup-excludes-pg-test.sh
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/bin" "$t/etc"
printf 'RESTIC_REPOSITORY=s3:x\nRESTIC_PASSWORD=p\n' > "$t/etc/backup.env"
printf 'AWS_ACCESS_KEY_ID=a\nAWS_SECRET_ACCESS_KEY=s\nAWS_SESSION_TOKEN=t\nCRED_EXPIRES=%s\n' $(( $(date +%s) + 3600 )) \
  > "$t/etc/r2-cred.env"
# Every stub call lands in one file, in order.
printf '#!/bin/sh\necho "restic $*" >> "%s/calls"\n' "$t" > "$t/bin/restic"
cat > "$t/bin/docker" <<STUB
#!/bin/sh
echo "docker \$*" >> "$t/calls"
case "\$1" in
  ps) [ "\$PG" = down ] || echo cid1 ;;
  exec) [ "\$PG" = broken ] && exit 1; [ "\$PG" = empty ] && exit 0; echo "DUMP-\$PG" ;;
esac
STUB
# df: the real one, unless DF_FREE names the free KiB to report.
real_df=$(command -v df)
cat > "$t/bin/df" <<STUB
#!/bin/sh
[ -n "\${DF_FREE:-}" ] || exec "$real_df" "\$@"
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfs 100 100 %s 100%% /\n' "\$DF_FREE"
STUB
chmod +x "$t/bin/restic" "$t/bin/docker" "$t/bin/df"

fail=0
no() { echo "FAIL: $*"; fail=1; }
hours=24
run() { : > "$t/calls"; PG=$1 PATH="$t/bin:$PATH" EXE_HOST_ETC="$t/etc" EXE_HOST_PG_DUMP_DIR="$t/dump" EXE_HOST_PG_DUMP_HOURS=$hours sh "$here/backup.sh"; }
backup_line() { grep '^restic backup ' "$t/calls" || true; }

# 1. facto-pg runs: dump first, then restic; the data dir is excluded, the dump dir is not.
run one || no "backup.sh failed with facto-pg up"
line=$(backup_line)
[ -n "$line" ] || no "restic backup was not run"
case " $line " in *" /srv/state "*) ;; *) no "/srv/state is no longer backed up: $line" ;; esac
case " $line " in *" --exclude /srv/state/facto-pg "*) ;; *) no "facto-pg's live data directory is in the backup: $line" ;; esac
[ "$(printf '%s\n' "$line" | grep -o -- '--exclude' | wc -l | tr -d ' ')" = 1 ] || no "something besides the data directory is excluded: $line"
[ "$(cat "$t/dump/facto.dump" 2>/dev/null)" = DUMP-one ] || no "no dump was written while facto-pg runs"
dump_at=$(grep -n '^docker exec .* pg_dump ' "$t/calls" | head -n 1 | cut -d: -f1)
restic_at=$(grep -n '^restic backup ' "$t/calls" | head -n 1 | cut -d: -f1)
[ -n "$dump_at" ] && [ -n "$restic_at" ] && [ "$dump_at" -lt "$restic_at" ] || no "pg_dump did not run before restic backup"

# 2. A fresh dump is not taken again within the window.
run two || no "backup.sh failed on the second run"
grep -q '^docker exec ' "$t/calls" && no "a fresh dump was taken again within the window"
[ "$(cat "$t/dump/facto.dump")" = DUMP-one ] || no "the fresh dump was replaced"

# 3. A failed or empty dump: the last good dump stays, the rest is still backed up, and the run exits non-zero.
hours=0   # the window is over: dump again
for how in broken empty; do
  if run "$how" 2>/dev/null; then no "a $how pg_dump did not fail the run"; fi
  [ -n "$(backup_line)" ] || no "a $how pg_dump stopped the backup of everything else"
  [ "$(cat "$t/dump/facto.dump")" = DUMP-one ] || no "a $how pg_dump replaced the last good dump"
  [ ! -e "$t/dump/.facto.dump.new" ] || no "a $how pg_dump left its temp file behind"
done

# 3b. No room for another dump beside the last one: no dump is started, the rest is backed up, the run exits non-zero.
if DF_FREE=0 run three 2>/dev/null; then no "a full disk did not fail the run"; fi
grep -q '^docker exec ' "$t/calls" && no "pg_dump was started with no room for it"
[ -n "$(backup_line)" ] || no "a full disk stopped the backup of everything else"
[ "$(cat "$t/dump/facto.dump")" = DUMP-one ] || no "a full disk lost the last good dump"

# 3c. facto-pg is set up (its password file exists) but not running: the run exits non-zero, the rest is backed up.
mkdir -p "$t/etc/facto-pg"; : > "$t/etc/facto-pg/password"
if run down 2>/dev/null; then no "facto-pg set up but down did not fail the run"; fi
[ -n "$(backup_line)" ] || no "facto-pg set up but down stopped the backup of everything else"
rm -rf "$t/etc/facto-pg"

# 4. facto-pg is not set up and not running: no dump is attempted, and the backup runs as before.
rm -rf "$t/dump"
run down || no "backup.sh failed with facto-pg down"
grep -q '^docker exec ' "$t/calls" && no "pg_dump was attempted with facto-pg down"
[ -n "$(backup_line)" ] || no "restic backup was not run with facto-pg down"

[ "$fail" = 0 ] && echo "ok: backup-excludes-pg"
exit "$fail"
