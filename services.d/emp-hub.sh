#!/bin/sh
# emp-hub: Tailscale Service svc:emp-hub (HTTPS 443) -> the Empathic hub page host on loopback 127.0.0.1:7492 (emp-hub/server.ts: GET / the page, GET /healthz,
# PUT /tree from phobos). Only once the service is enabled (/etc/exe-host/emp-hub/enabled). Touches svc:emp-hub only: never `tailscale serve reset`.
[ -f /etc/exe-host/emp-hub/enabled ] || exit 0
tailscale serve --service=svc:emp-hub --https=443 http://127.0.0.1:7492
