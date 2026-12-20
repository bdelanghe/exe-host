#!/bin/sh
# cycle: Tailscale Service svc:cycle (HTTPS 443) -> the same hub page host as svc:emp-hub, on loopback 127.0.0.1:7492 (emp-hub/server.ts picks the cycle screens by the
# Host header's first label: "/" is the cycle list; /cycle on any other name redirects here). Only once the emp-hub service is enabled (/etc/exe-host/emp-hub/enabled)
# and /etc/exe-host/emp-hub/cycle exists. Touches svc:cycle only: never `tailscale serve reset`. NEEDS svc:cycle defined and auto-approved in tailnet-policy first.
[ -f /etc/exe-host/emp-hub/enabled ] && [ -f /etc/exe-host/emp-hub/cycle ] || exit 0
tailscale serve --service=svc:cycle --https=443 http://127.0.0.1:7492
