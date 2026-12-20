#!/bin/sh
# repos: Tailscale Service svc:repos (HTTPS 443) -> the same hub page host as svc:emp-hub, on loopback 127.0.0.1:7492. The hub page's new name (Bobby 2026-12-20);
# svc:emp-hub stays published and, once REPOS_LIVE=1, redirects its pages here (phobos still PUTs /tree to the old name). Only once the emp-hub service is enabled
# and /etc/exe-host/emp-hub/repos exists. Touches svc:repos only: never `tailscale serve reset`. NEEDS svc:repos defined and auto-approved in tailnet-policy first.
[ -f /etc/exe-host/emp-hub/enabled ] && [ -f /etc/exe-host/emp-hub/repos ] || exit 0
tailscale serve --service=svc:repos --https=443 http://127.0.0.1:7492
