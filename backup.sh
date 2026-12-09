#!/bin/sh
# Back up /srv/state to Cloudflare R2 with restic (encrypted client-side).
# Two root-only files, 0600, in /etc/exe-host:
#   backup.env    static: RESTIC_REPOSITORY, RESTIC_PASSWORD (written once by the fleet-run job from 1Password)
#   r2-cred.env   short-lived: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN, CRED_EXPIRES (epoch seconds)
#                 minted by a CI job and pushed here; nothing long-lived R2 is stored anywhere. See README and
#                 RECOMMEND-2026-11-07-exe-host-backup-credential.md. The file's source is swappable (a broker door later).
#   backup.sh            snapshot, then prune (keep 7 daily / 4 weekly / 6 monthly)
#   backup.sh restore D  restore the latest snapshot into directory D (restore drill)
set -eu
ETC=${EXE_HOST_ETC:-/etc/exe-host}
. "$ETC/backup.env"
[ -r "$ETC/r2-cred.env" ] || { echo "backup: no R2 credential at $ETC/r2-cred.env (pusher has not run)" >&2; exit 1; }
. "$ETC/r2-cred.env"
if [ "$(date +%s)" -ge "${CRED_EXPIRES:?r2-cred.env has no CRED_EXPIRES}" ]; then
  echo "backup: R2 credential expired (CRED_EXPIRES=$CRED_EXPIRES); the pusher is not refreshing it" >&2
  exit 1
fi
export RESTIC_REPOSITORY RESTIC_PASSWORD AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN

restic snapshots >/dev/null 2>&1 || restic init

if [ "${1:-}" = restore ]; then
  restic restore latest --target "${2:?restore target dir}"
  exit 0
fi

# Postgres is backed up as a logical dump, not as files: while facto-pg runs, pg_dump writes /srv/state/facto-pg-dump/
# facto.dump (custom format, uncompressed so restic can deduplicate it), at most once per EXE_HOST_PG_DUMP_HOURS.
# Written to a temp name and moved into place, so a failed dump never replaces the last good one. A failed dump does
# not stop the backup of everything else; it makes this run exit non-zero at the end, so the unit shows failed.
PG_DUMP_DIR=${EXE_HOST_PG_DUMP_DIR:-/srv/state/facto-pg-dump}
PG_DUMP_HOURS=${EXE_HOST_PG_DUMP_HOURS:-24}
pg_failed=""
pg=$(docker ps -q --filter label=com.docker.compose.service=facto-pg --filter status=running 2>/dev/null | head -n 1) || pg=""
if [ -n "$pg" ]; then
  mkdir -p "$PG_DUMP_DIR"
  chmod 0700 "$PG_DUMP_DIR"
  # 0 hours means "dump on every run" (find's -mmin -0 is not portable).
  if [ "$PG_DUMP_HOURS" -le 0 ] || [ -z "$(find "$PG_DUMP_DIR" -name facto.dump -mmin "-$((PG_DUMP_HOURS * 60))" 2>/dev/null)" ]; then
    rm -f "$PG_DUMP_DIR/.facto.dump.new"
    if docker exec -i "$pg" pg_dump -Fc -Z0 -U facto facto > "$PG_DUMP_DIR/.facto.dump.new" && [ -s "$PG_DUMP_DIR/.facto.dump.new" ]; then
      mv "$PG_DUMP_DIR/.facto.dump.new" "$PG_DUMP_DIR/facto.dump"
    else
      rm -f "$PG_DUMP_DIR/.facto.dump.new"
      pg_failed=1
      echo "backup: pg_dump of facto-pg failed; the last good dump (if any) is kept and the rest is still backed up" >&2
    fi
  fi
fi

# facto-pg's live data directory is excluded: a file copy of a running Postgres is not a restorable backup and it is
# ~88 GB. The dump above is what covers it (README, Backups).
restic backup /srv/state --exclude /srv/state/facto-pg --tag exe-host
restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune
[ -z "$pg_failed" ] || exit 1
