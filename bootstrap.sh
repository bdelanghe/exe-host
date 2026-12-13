#!/bin/sh
# Idempotent. Installs docker, tailscale, restic; starts compose services; installs the backup and tailnet timers.
# Run by setup.sh at first boot; after that by exe-host-update.timer (update.sh) whenever origin main moves.
set -eu
cd /opt/exe-host

command -v docker >/dev/null 2>&1 || { apt-get update -y && apt-get install -y docker.io docker-compose-v2 || apt-get install -y docker.io docker-compose; }
command -v restic >/dev/null 2>&1 || { apt-get update -y && apt-get install -y restic; }
command -v jq >/dev/null 2>&1 || { apt-get update -y && apt-get install -y jq curl; }
command -v tailscale >/dev/null 2>&1 || curl -fsSL https://tailscale.com/install.sh | sh
systemctl enable --now docker tailscaled

mkdir -p /srv/state/proof /etc/exe-host
chmod 700 /etc/exe-host

# One Unix user per service, so no process has ambient control. facto-db owns /etc/exe-host/facto-db (uid 10001).
id facto-db >/dev/null 2>&1 || useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin facto-db
id facto-pg >/dev/null 2>&1 || useradd --system --uid 10003 --no-create-home --shell /usr/sbin/nologin facto-pg
id tatami >/dev/null 2>&1 || useradd --system --uid 10002 --no-create-home --shell /usr/sbin/nologin tatami
id facto >/dev/null 2>&1 || useradd --system --uid 10004 --no-create-home --shell /usr/sbin/nologin facto
id fleet >/dev/null 2>&1 || useradd --system --uid 10006 --no-create-home --shell /usr/sbin/nologin fleet
mkdir -p /srv/state/fleet /etc/exe-host/fleet
chown 10006:10006 /srv/state/fleet
# OWNER_LOGIN is the one tailnet login that may PUT /tree; empty refuses every write. Set it once (fleet-run job), bootstrap never overwrites it.
[ -f /etc/exe-host/fleet/env ] || { echo "OWNER_LOGIN=" > /etc/exe-host/fleet/env; chmod 644 /etc/exe-host/fleet/env; }
id emp-hub >/dev/null 2>&1 || useradd --system --uid 10007 --no-create-home --shell /usr/sbin/nologin emp-hub
mkdir -p /srv/state/emp-hub /etc/exe-host/emp-hub
chown 10007:10007 /srv/state/emp-hub
# OWNER_LOGIN is the one tailnet login that may PUT /tree; empty refuses every write. Set it once (fleet-run job), bootstrap never overwrites it.
[ -f /etc/exe-host/emp-hub/env ] || { echo "OWNER_LOGIN=" > /etc/exe-host/emp-hub/env; chmod 644 /etc/exe-host/emp-hub/env; }
mkdir -p /srv/state/facto-pg /etc/exe-host/facto-pg /opt/exe-host/src
chown 10003:10003 /srv/state/facto-pg
chown 10003:10003 /etc/exe-host/facto-pg
profiles=""
[ ! -f /etc/exe-host/facto-db/upstream.ini ] || profiles="$profiles,facto-db"
[ ! -f /etc/exe-host/facto-pg/password ] || profiles="$profiles,facto-pg"
[ ! -f /etc/exe-host/facto/enabled ] || profiles="$profiles,facto"
[ ! -f /etc/exe-host/tatami/enabled ] || profiles="$profiles,tatami"
[ ! -f /etc/exe-host/fleet/enabled ] || profiles="$profiles,fleet"
[ ! -f /etc/exe-host/emp-hub/enabled ] || profiles="$profiles,emp-hub"
export COMPOSE_PROFILES="${profiles#,}"
docker compose up -d --build

install -m 0755 backup.sh /usr/local/sbin/exe-host-backup
install -m 0755 join.sh /usr/local/sbin/exe-host-join
install -m 0755 update.sh /usr/local/sbin/exe-host-update
install -m 0755 facto-config.sh /usr/local/sbin/exe-host-facto-config
install -m 0755 facto-db-config.sh /usr/local/sbin/exe-host-facto-db-config
install -m 0644 systemd/*.service systemd/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now exe-host-backup.timer exe-host-join.timer exe-host-update.timer
# join.sh publishes services.d/*.sh only when it has to (re)join the tailnet, and exits early while the node is online, so publish what this pull
# added, changed or enabled now: every services.d script, each of which checks its own `enabled` file. A no-op off the tailnet (the join timer
# publishes on the next join). Idempotent; a failure is a warning, join.sh names the scripts that failed.
/usr/local/sbin/exe-host-join publish || echo "warning: some services were not published (see above; they are retried on the next bootstrap run or the next join)"
echo "bootstrap done: $(git rev-parse --short HEAD)"
