#!/bin/sh
# fleet: Tailscale Service svc:fleet (HTTPS 443) -> the fleet page host on loopback 127.0.0.1:7491 (fleet/server.ts: GET / the page, GET /healthz,
# PUT /tree from phobos). Only once the service is enabled (/etc/exe-host/fleet/enabled). Touches svc:fleet only: never `tailscale serve reset`.
[ -f /etc/exe-host/fleet/enabled ] || exit 0
tailscale serve --service=svc:fleet --https=443 http://127.0.0.1:7491
