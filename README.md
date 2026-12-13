# exe-host

The always-on host that replaces phobos for services Bobby uses while away. One exe.dev VM, on the personal tailnet by
exe.dev workload identity (no stored key), backups to Cloudflare R2. Everything on it is this repo: no hand-configured state.

Plan: `~/.lobby/ops/decisions/PLAN-2026-11-06-off-phobos-by-nov-12.md`. This repo is step 1 (the host and a proof service).

## What is where

| file | role |
| --- | --- |
| `setup.sh` | exe.dev first-boot script (`new --setup-script`). Size-limited: clones this repo, runs `bootstrap.sh`. No secrets. |
| `bootstrap.sh` | idempotent: docker, tailscale, restic; `docker compose up -d --build`; installs the timers. |
| `compose.yaml` | the services. One entry each: image (or build dir), loopback port, state under `/srv/state/<name>`. |
| `services.d/<name>.sh` | publishes one service on the tailnet (`tailscale serve`). Run by `join.sh`. |
| `join.sh` | joins the tailnet with exe.dev's token and runs `services.d/`; no-op while online; re-runs every 10 min (`exe-host-join.timer`). `join.sh publish` (end of `bootstrap.sh`) re-runs `services.d/` while online. |
| `backup.sh` | restic of `/srv/state` to R2, hourly (`exe-host-backup.timer`); `backup.sh restore DIR` for the drill. |
| `proof/` | the proof service: busybox httpd + a CGI that prints host, UTC time and a hit counter kept in `/srv/state/proof`. |

## facto-db: Neon on the tailnet (option B, Bobby's personal Neon project `facto`)

- `facto-db/` is pgbouncer (Debian package, built on the VM) as its own system user `facto-db` (uid 10001, read-only container, no capabilities). It listens on `127.0.0.1:5432` and forwards to Neon with `server_tls_sslmode=verify-full` (Neon needs TLS and SNI; a raw TCP forward would send the tailnet name as SNI and fail, which is why this is a proxy and not `tailscale serve` straight to Neon).
- Published as Tailscale Service `svc:facto-db` on TCP 5432 by `services.d/facto-db.sh`: clients use `postgres://<user>:<password>@facto-db.<tailnet>.ts.net:5432/<db>`. **Not run; the `tailscale serve --service=… --tcp=…` syntax is from memory and must be checked on the VM** (`tailscale serve --help`). Also unverified: that the service must be defined in the Tailscale admin console first, and that `tag:app-host`'s existing `svc:*` autoApprovers cover `svc:facto-db` (no tailnet-policy change is made here; break-glass to confirm).
- The upstream host and credentials never touch the repo. A fleet-run job reads the facto-db upstream item in 1Password and pipes four lines (host, dbname, user, password) to `sudo exe-host-facto-db-config` on the VM, which writes `/etc/exe-host/facto-db/{upstream.ini,userlist.txt}` (mode 0600, owned by `facto-db`) and starts the container. Clients use the same user and password.
- Session pooling, because facto's sqlx pool uses prepared statements. Not tested against facto.
- **Second step, not done:** a Neon IP allow list admitting only exe-host's egress IP (<egress IP> per the ssh host line; verify with `curl ifconfig.me` from the VM). Needs a paid plan: a Needs-you row with the price.

## Tags and ACLs

- **Tailnet:** `<tailnet>` (personal; written out only where code needs it). Policy is code: `bdelanghe/tailnet-policy`, `policy.hujson`. Edit it by PR; a console edit is overwritten by the next apply and flagged by the drift job.
- **Tag:** `tag:app-host` (the existing app-host tag, with `svc:*` autoApprovers). `tag:host` is not used; tailnet-policy PR #16 is superseded.
- **Trust credential** (Tailscale admin, Settings, Trust credentials): type OpenID Connect, issuer = the exe.dev **Issuer**, subject = the exe.dev **Subject** exactly (never `*`), scope **Auth Keys: write** only (never OAuth Keys, Federated Keys or All), tag `tag:app-host`. One credential per exe.dev integration.
- **exe.dev integration** `tailscale-wif-host` (Identity Federation, consumer `tailscale`), attached to `vm:exe-host`. Metadata `client_id=<Client ID>`, `tags=tag:app-host`. Reachable only from an attached VM at `https://tailscale-wif-host.int.exe.xyz` (`/metadata`, `/token`, tokens last 5 minutes).
- **Node:** joins with `tailscale up --client-id=<id>?ephemeral=true&preauthorized=true --id-token=… --advertise-tags=tag:app-host --hostname=exe-host`. Ephemeral: Tailscale deletes it when it goes offline, and `exe-host-join.timer` re-joins it with a fresh token when it is back.
- **Reach:** `tag:app-host` already reaches Bobby's devices in the existing policy; no new ACL is needed. Live node: exe-host.<tailnet>.ts.net (<node tailnet IP>), smoke test from phobos passed.
- **First boot:** `bootstrap.sh` runs `systemctl enable --now tailscaled` before `exe-host-join` (tailscaled is installed disabled).
- **Not exposed:** exe.dev's own HTTPS proxy (`exe-host.exe.xyz`) is private by default and stays that way. Never `share set-public` a service that is meant for the tailnet. Services bind `127.0.0.1` only.

## Adding the next service

Each service keeps its tailnet name; the host is one node, so a name is a hostname on it or a port.

1. **Image.** Add `services:<name>` to `compose.yaml` with `build: ./<name>` (a Dockerfile in this repo) or `image: ghcr.io/…@sha256:…` (pin the digest). Bind `127.0.0.1:<port>:<port>`, state under `/srv/state/<name>:/state` so the hourly backup covers it. Secrets are never in the repo: an `env_file: /etc/exe-host/<name>.env` written by a fleet-run job from 1Password.
2. **Setup script.** `bootstrap.sh` is the setup script; it is idempotent, so add any package or unit the service needs there. `setup.sh` only changes if the first-boot hand-off changes.
3. **Tailnet name.** Add `services.d/<name>.sh` with a `tailscale serve --bg --http=<tailnet port> http://127.0.0.1:<port>` (or `--https=` for TLS, which needs HTTPS enabled in the tailnet DNS settings). The service is then `http://exe-host:<tailnet port>`.
   If a service must keep its old name (for example `facto-api`) and clients should not change, give it its own node: a second tailnet node needs its own `tailscale` state (a sidecar container or a second VM) with its own `--hostname`. Not proven yet; decide with the facto move (step 2).
4. **Ship.** PR here, merge, then on the VM `git -C /opt/exe-host pull && sudo /opt/exe-host/bootstrap.sh` (a fleet-run job; sessions cannot reach exe.dev). Then check from the phone with phobos's lid closed.
5. **Rollback.** Stop the service here (`docker compose stop <name>`, `tailscale serve --http=<port> off`); start the phobos copy again. Also remove the service's `services.d/` file or its `enabled` file: every bootstrap and every join re-runs `services.d/`, which would publish it again. The phobos copy is stopped, not deleted, until the move is confirmed.

## Backups

- Restic repository `s3:https://<account>.r2.cloudflarestorage.com/<bucket>/exe-host`, client-side encrypted (the restic password and the R2 keys live only in the backup item in 1Password and in `/etc/exe-host/backup.env`, mode 0600 root).
- Hourly snapshots of `/srv/state`; keep 7 daily, 4 weekly, 6 monthly.
- **Restore drill** (done once, recorded in the report): `sudo exe-host-backup restore /tmp/restore`, compare the proof counter.
- **Postgres** is backed up as a logical dump, not as files (`backup.sh` still excludes the live data directory `/srv/state/facto-pg`). While the `facto-pg` container runs, `backup.sh` writes `pg_dump -Fc -Z0 -U facto facto` to `/srv/state/facto-pg-dump/facto.dump` before restic runs, at most once every 24 hours (`EXE_HOST_PG_DUMP_HOURS`; `0` dumps on every run). A failed or empty dump keeps the last good one, the rest is still backed up, and the run exits non-zero so `exe-host-backup.service` shows failed. Restore: `backup.sh restore <dir>`, then `docker exec -i <facto-pg container> pg_restore -U facto -d facto --clean --if-exists < <dir>/srv/state/facto-pg-dump/facto.dump`. **Not run on the VM yet.** The new dump is written beside the last one on the disk Postgres uses, so it needs free space for a second dump (uncompressed, about the size of the data); `backup.sh` refuses to start a dump, and fails the run, when less is free than the last dump's size, and also when facto-pg is set up (`/etc/exe-host/facto-pg/password` exists) but not running. `pg_dump` connects over the container's local socket with no password, which holds for the image's default `pg_hba.conf`. One database (`facto`) and user (`facto`) are assumed; roles and other databases are not dumped. No WAL archiving, so up to a day of writes can be lost.

## Cost

- exe.dev is a flat subscription with pooled resources, 50 VMs per plan: $15/mo (2 vCPU, 4 GiB, 100 GB disk, 200 GB bandwidth), $35/mo (4 vCPU, 8 GiB, 200 GB), $75/mo (8 vCPU, 16 GiB, 400 GB), $155/mo (16 vCPU, 32 GiB, 800 GB). (exe.dev/pricing, 2026-11-07.) This VM is within whatever plan already carries fleet-lab: no added cost for the proof.
- Step 2 changes this: facto-pg is 88 GB before pruning, so the 100 GB plan does not hold it with anything else. Plan on the $35 tier at least (or prune first).
- R2: $0.015 per GB-month stored, no egress fees, 10 GB free. The proof service backs up kilobytes: $0.

## Not proven yet

- exe.dev's CLI verbs for `integrations` and `new` were written from the published docs and have not been run by an agent (sessions cannot reach exe.dev). The first fleet-run job is the test; its output is recorded in the report.
- Image is built on the VM from this repo, not pulled from a registry. A GitHub Actions build to ghcr with a pinned digest is the next improvement.

## chitin (svc:chitin): router, notify-sink, chitin-approve (plan step 3)

- Its own compose project, `chitin/compose.yaml`, deployed to `/srv/chitin/` (not `/opt/exe-host`): `sudo docker compose -p chitin -f /srv/chitin/compose.yaml up -d`. `bootstrap.sh` never touches it, so facto work never restarts chitin and chitin never restarts facto.
- Code: the exact chitin build phobos runs, rsynced to `/srv/chitin/src/chitin@<store hash>` (`rsync -rl`: bun's node_modules are relative symlinks and must stay links), `current` = `/srv/chitin/src/chitin`. chitin-approve is built on the VM: `rust:1-bookworm`, `cargo build --release --locked` of `crates/chitin-approve` at the pinned rev, installed as `/srv/chitin/bin/chitin-approve`; `/srv/chitin/bin/chitin` is a two-line `exec bun /app/src/cli.ts`.
- Config: `/srv/chitin/config/lobby/seats.json` + `seats.d/` copied from phobos (public keys and policy only). State: `/srv/state/chitin` (uid 10005 `chitin`, 0700), so the hourly backup covers it.
- Front: Caddy `127.0.0.1:7490` (`chitin/Caddyfile`), published by `services.d/chitin.sh` once `/etc/exe-host/chitin/enabled` exists. facto never goes behind this Caddy.
- Health, all through `https://chitin.<tailnet>.ts.net`: `/healthz` (Caddy), `/router/healthz` and `/notify-sink/healthz` (the `healthz` container pings each unix socket live: pong is 200, anything else 503), `/approve/healthz` (chitin-approve's own).
- notify-sink runs with `TZ=Asia/Tokyo`: its quiet hours (22:00-08:00) follow the host zone.
- Rollback: `sudo docker compose -p chitin -f /srv/chitin/compose.yaml down`; `sudo tailscale serve --service=svc:chitin --https=443 off`. phobos's chitin is never stopped by this.

## fleet (svc:fleet): the fleet page, pushed by phobos

- Why here: `svc:fleet` must be advertised by a `tag:app-host` node (tailnet-policy); this is the one exe.dev node that is. The page is separate from every machine and keeps answering with phobos asleep.
- Compose service `fleet` (`fleet/`, profile `fleet`, loopback `127.0.0.1:7491`, host networking), published by `services.d/fleet.sh` once `/etc/exe-host/fleet/enabled` exists. `bootstrap.sh` adds the `fleet` user (uid 10006), `/srv/state/fleet` (the hourly backup covers it) and an `/etc/exe-host/fleet/env` with an empty `OWNER_LOGIN`.
- Data comes IN, nothing is fetched: phobos's `phobos-fleet-push` does `PUT https://fleet.<tailnet>.ts.net/tree` every 5 minutes with the framed JSON-LD fleet tree. A write is accepted only when `Tailscale-User-Login` (set by `tailscale serve`) equals `OWNER_LOGIN`; empty refuses all. The server binds loopback only, so nothing but local processes could forge the header. Size cap 2 MiB, schema-checked (`fleet/vendor/fleet-tree.schema.json`), replaced atomically as `/srv/state/fleet/tree.json`.
- `GET /` renders the last good tree; when it is missing, or past the tree's own `ipsov:staleAfter` (or `ipso:staleAfter`: both labels of the one vocabulary are read, so trees and vendored files from either side of home's rename work) (else observedAt + `STALE_AFTER`, 900 s), a "Last seen <time>" notice sits above the content; a stored tree that cannot be rendered serves the same notice (200), and a PUT whose tree passes the schema but cannot be rendered is a 422 that leaves the stored tree alone. Every response carries `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` (the page adds `script-src 'self'` for `/webmcp.js`); links are http(s) or in-page only. A refused write logs one line with the `Tailscale-User-Login` seen (stripped, 80 characters). `GET /healthz` is `ok observed <time> age <n>s` (or `ok no tree yet`).
- What an agent reads (the Sites checks: sitemap, JSON, WebMCP, events): `GET /sitemap.xml`; `GET /index.jsonld`, the stored tree as pushed (what `phobos-page --url https://fleet.<tailnet>.ts.net/ --json` reads); WebMCP, one read-only tool per section named after its `phobos-page` command, registered by `/webmcp.js` from the page's own `#webmcp-data` block; `GET /events`, an event stream with a `tree` event at once and one per stored push.
- To turn on, on a fresh VM, in this order (a fleet-run job): (1) `sudo /opt/exe-host/bootstrap.sh` once, which creates `/etc/exe-host/fleet` and its env file with an empty `OWNER_LOGIN`; (2) `echo OWNER_LOGIN=bdelanghe@github | sudo tee /etc/exe-host/fleet/env` (the login form chitin-approve uses; confirm it against a real PUT: the server logs the `Tailscale-User-Login` it sees on a 403) and `sudo touch /etc/exe-host/fleet/enabled`; (3) `sudo /opt/exe-host/bootstrap.sh` again, which starts the container and runs `services.d/fleet.sh` (bootstrap publishes it itself, because `join.sh` exits early while the node is online). The Service also needs its definition and auto-approval in tailnet-policy before it answers.
- Vendored from bdelanghe/home (private, so the image build cannot fetch it): `fleet/vendor/render.ts` (the same renderer phobos-page's fleet view uses), `schema-check.ts`, `fleet-tree.schema.json`, and the golden tree in `fleet/test/`. `fleet/vendor/VENDORED` records the home commit and blob shas; `sh fleet/vendor.sh <home checkout>` refreshes them. Tests: `cd fleet && bun test`.
- Rollback: `sudo docker compose stop fleet`; `sudo tailscale serve --service=svc:fleet --https=443 off`; `rm /etc/exe-host/fleet/enabled`. phobos's push just logs a failed line each round.

## emp-hub (svc:emp-hub): the Empathic hub page, pushed by phobos

- What it shows, targeted at this week's cycle (the owner's stated priority; a full site of every repository and goal was "far too much" and "less is fine"): a screen exists only when its state has an action. Routes: `/` (Home: at most six doors, in precedence order — what needs him now (blocked goals; repositories that fail the one-branch rule, or are blocked/unreadable/dirty/behind main), then this cycle's goals owned by the hub owner, by priority; overflow becomes one "More" door; below, this cycle's count and links to facto and GitHub for everything else), `/cycle[/N]` (every cycle goal, by priority, six per page), `/goal/<slug>` (only a cycle or a blocked goal: Do next, its document, its meeting's notes door), `/repo/<slug>` (only a repository needing attention: Do next derived from its facts, GitHub door, facto door), `/more[/N]` (Home's overflow). When the payload carries a pulse with activities (the organisation's GitHub activity, polled on phobos), Home's info line gains one "Pulse" door and the pulse routes open: `/pulse[/N]` (six sentences newest first, each a link to the event on GitHub), `/pulse/repos[/N]`, `/pulse/people[/N]`, `/pulse/kinds[/N]` (doors with counts) and `/pulse/repo/<slug>[/N]`, `/pulse/person/<slug>[/N]`, `/pulse/kind/<slug>[/N]` (one repository's, person's or kind's sentences); a payload without a pulse renders as before. A quiet repository or a non-cycle, non-blocked goal has no screen: its facts live in facto and on GitHub, which Home links to. Plain semantic HTML for a screen reader; a detail screen may scroll rather than paginate long text. No details/summary, toggle or script.
- Same shape as fleet: compose service `emp-hub` (`emp-hub/`, profile `emp-hub`, loopback `127.0.0.1:7492`, host networking, state `/srv/state/emp-hub`, uid 10007, read-only, no caps), published by `services.d/emp-hub.sh` once `/etc/exe-host/emp-hub/enabled` exists. `bootstrap.sh` adds the `emp-hub` user, the state dir and an `/etc/exe-host/emp-hub/env` with an empty `OWNER_LOGIN`.
- Data comes IN, nothing is fetched: phobos's `emp-hub-push` (bdelanghe/home `programs/emp-hub-push.nix`) does `PUT https://emp-hub.<tailnet>.ts.net/tree` every 5 minutes with one JSON payload built by `programs/emp-hub/collect.ts`. A write is accepted only when `Tailscale-User-Login` equals `OWNER_LOGIN`; empty refuses all. Size cap 2 MiB, schema-checked (`emp-hub/vendor/emp-hub.schema.json`), replaced atomically as `/srv/state/emp-hub/tree.json`.
- `GET /` and every route it links to render the last good payload and always say when it was observed; past 15 minutes (`STALE_AFTER`, 900 s) a "Last seen <time>" notice sits above the content of every screen; no payload yet reads "Last seen: never"; a stored payload that cannot be rendered serves the same notice (200); a route outside those above is a 404. `GET /healthz` is `ok observed <time> age <n>s` (or `ok no payload yet`). Every response carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`: the page loads no script, so there is no Clax overlay (its one-tag install needs a Clax container id and a CSP that allows the Clax origin; neither is declared for this page). HEAD answers like GET without a body.
- To turn on, in this order (a fleet-run job): (1) `sudo /opt/exe-host/bootstrap.sh` once (creates `/etc/exe-host/emp-hub/env` with an empty `OWNER_LOGIN`); (2) copy the `OWNER_LOGIN` value fleet uses into `/etc/exe-host/emp-hub/env` and `sudo touch /etc/exe-host/emp-hub/enabled`; (3) `sudo /opt/exe-host/bootstrap.sh` again, which starts the container and runs `services.d/emp-hub.sh`. The Service also needs `svc:emp-hub` defined and auto-approved in tailnet-policy (bdelanghe/tailnet-policy#26).
- Vendored from bdelanghe/home (private): `emp-hub/vendor/emp-hub.schema.json`, `schema-check.ts` and the golden payload in `emp-hub/test/`; `emp-hub/vendor/VENDORED` records the home commit and blob shas; `sh emp-hub/vendor.sh <home checkout>` refreshes them. The renderer (`emp-hub/render.ts`) is this service's own. Tests: `cd emp-hub && bun test`.
- Rollback: `sudo docker compose stop emp-hub`; `sudo tailscale serve --service=svc:emp-hub --https=443 off`; `rm /etc/exe-host/emp-hub/enabled`. phobos's push just logs a failed line each round.
