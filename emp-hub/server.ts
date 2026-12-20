// The Empathic hub page host (svc:emp-hub): phobos PUSHES one JSON payload to PUT /tree (programs/emp-hub/collect.ts in bdelanghe/home); GET <path> renders
// the last good payload as one of render.ts's screens; GET /healthz says ok and the payload's age. It fetches nothing and holds no credential. Same shape
// as fleet/server.ts, now routed: this file only parses the pathname and calls render.ts.
//   - Listens on 127.0.0.1 only (host networking). `tailscale serve` terminates TLS and sets Tailscale-User-Login; that header is trusted only because
//     nothing but loopback reaches this port. OWNER_LOGIN (default empty) is the one login allowed to write: empty refuses every write.
//   - PUT /tree: owner header, size cap (MAX_BYTES), JSON, schema (vendor/emp-hub.schema.json), a render check (every screen reachable from the menu must
//     render without throwing), then an atomic replace of $STATE/tree.json.
//   - GET <path>, HEAD <path>: the last good payload's screen at that route, never a blank or error page. It always says when it was observed; past
//     STALE_AFTER seconds (default 900, 15 minutes) it says "Last seen <time>" in a status notice above the content. No payload yet = "Last seen: never".
//     A stored payload that fails to render serves the notice page (200). An unknown route, or one that resolves to nothing, is a 404 screen.
//   - GET /sitemap.xml: every screen crawlAll reaches from "/" for the stored payload (just "/" with no payload), as a sitemaps.org <urlset> of absolute https URLs
//     (BASE_URL, else https://<Host>), application/xml.
//   - Every response carries X-Content-Type-Options: nosniff and Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'. The page loads no script, font or image.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { empHubProblems } from "./vendor/schema-check.ts";
import { crawlAll, renderRoute } from "./render.ts";

export type Config = { state: string; owner: string; staleAfter: number; maxBytes: number; schema: unknown; now: () => number; cycleLive: boolean; reposLive: boolean };
export const config = (env: Record<string, string | undefined> = process.env, now = () => Date.now()): Config => ({
  state: env.STATE ?? "/state", owner: env.OWNER_LOGIN ?? "", staleAfter: Number(env.STALE_AFTER ?? 900), maxBytes: Number(env.MAX_BYTES ?? 2 * 1024 * 1024),
  schema: JSON.parse(readFileSync(new URL("./vendor/emp-hub.schema.json", import.meta.url), "utf8")), now,
  // CYCLE_LIVE=1 once svc:cycle answers: only then does /cycle on another name redirect (before that it would send Bobby to a name that does not resolve)
  cycleLive: env.CYCLE_LIVE === "1",
  // REPOS_LIVE=1 once svc:repos answers: only then does every page on the old emp-hub name redirect to repos.<tailnet>
  reposLive: env.REPOS_LIVE === "1",
});

const treePath = (c: Config) => `${c.state}/tree.json`;
const readTree = (c: Config): any | null => { try { return JSON.parse(readFileSync(treePath(c), "utf8")); } catch { return null; } };
const observedOf = (t: any): string | null => (typeof t?.observedAt === "string" ? t.observedAt : null);
const CSP = "default-src 'none'; style-src 'unsafe-inline'";
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff" } });
// one log line for a refused write: the login seen, control characters stripped, 80 characters at most
const seen = (v: string | null) => (v === null ? "(none)" : v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 80));

// the screen for a stored payload (or none) at `pathname`, at `nowMs`: a payload that passes the schema but cannot be rendered serves the notice page
export function render(tree: any | null, pathname: string, nowMs: number, staleAfter: number): { status: 200 | 404; html: string } {
  return renderRoute(tree, pathname, nowMs, staleAfter);
}

// /sitemap.xml: the same walk the PUT check makes (crawlAll), so the list is whatever the server serves for this payload, never a kept list.
const xmlEsc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const sitemap = (origin: string, paths: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>${xmlEsc(origin + p)}</loc></url>\n`).join("")}</urlset>\n`;

async function readCapped(req: Request, max: number): Promise<string | null> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > max) return null;
  const chunks: Uint8Array[] = []; let n = 0;
  const reader = req.body?.getReader();
  if (!reader) return "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

// The cycle pages have their own tailnet name (Bobby 2026-12-20: "move cycle to its own domain"): svc:cycle serves this same process, and the first label of the Host
// header says which name was asked. On cycle.<tailnet>, "/" and "/N" are the cycle list and its pages (the rendered "/cycle" and "/cycle/N" still work, as does
// "/goal/<slug>"); on any other name, "/cycle..." is a 302 to the cycle name. A host with no recognised label (a loopback test, an unknown name) serves as before.
// 302, not 301: a browser keeps no memory of a name Bobby may still change.
const CYCLE_LABEL = "cycle", REPOS_LABEL = "repos", OLD_LABEL = "emp-hub";
const labelOf = (host: string | null): { label: string; rest: string } | null => {
  const m = /^([a-z][a-z0-9-]*)\.([a-z0-9.-]+?)(?::\d+)?$/i.exec(host ?? ""); // a dotted IP (loopback) has no label
  return m ? { label: m[1].toLowerCase(), rest: m[2] } : null;
};
export const hostRoute = (host: string | null, pathname: string, live: { cycle: boolean; repos?: boolean }): { rewrite?: string; redirect?: string } => {
  const h = labelOf(host);
  if (!h) return {};
  if (h.label === CYCLE_LABEL) {
    if (pathname === "/") return { rewrite: "/cycle" };
    if (/^\/[0-9]+$/.test(pathname)) return { rewrite: `/cycle${pathname}` };
    return {};
  }
  const m = /^\/cycle(\/[0-9]+)?$/.exec(pathname);
  if (m && live.cycle) return { redirect: `https://${CYCLE_LABEL}.${h.rest}${m[1] ?? "/"}` };
  // The repositories page is named repos.<tailnet> (Bobby 2026-12-20); the old name stays and redirects every page there. /tree (phobos's PUT) and /healthz are
  // not pages and are never redirected (the handler answers them before this runs for writes; /healthz is exempt here).
  if (h.label === OLD_LABEL && live.repos && pathname !== "/healthz") return { redirect: `https://${REPOS_LABEL}.${h.rest}${pathname}` };
  return {};
};

// The desk model (desk.bounded.tools, bounded-systems/desk src/render.js `elsewhere`): one question per host, and every page says where the other hosts are, in a muted
// "Also:" line. Only the live sibling names are listed (a link to a name that does not resolve yet is a dead door), and never the host being served.
export const withAlso = (html: string, host: string | null, c: { cycleLive: boolean; reposLive: boolean }): string => {
  const h = labelOf(host);
  if (!h) return html;
  const sib: [string, string, string][] = [];
  if (c.reposLive && h.label !== REPOS_LABEL) sib.push([REPOS_LABEL, "the repositories and what needs action", "repos"]);
  if (c.cycleLive && h.label !== CYCLE_LABEL) sib.push([CYCLE_LABEL, "this cycle's goals", "cycle"]);
  if (!sib.length) return html;
  const line = `<div class="screen" style="min-height:0;padding-top:0"><p class="lede">Also: ${sib.map(([l, what]) => `<a href="https://${l}.${h.rest}/">${l}.${h.rest}</a> &mdash; ${what}`).join("; ")}.</p></div>`;
  return html.includes("</body>") ? html.replace("</body>", `${line}</body>`) : html;
};

export const handler = (c: Config) => async (req: Request): Promise<Response> => {
  let { pathname } = new URL(req.url);
  const hr = req.method === "GET" || req.method === "HEAD" ? hostRoute(req.headers.get("host"), pathname, { cycle: c.cycleLive, repos: c.reposLive }) : {};
  if (hr.redirect) return new Response(null, { status: 302, headers: { location: hr.redirect, "cache-control": "no-store" } });
  if (hr.rewrite) pathname = hr.rewrite;
  if (pathname === "/healthz" && req.method === "GET") {
    const t = readTree(c), at = t ? observedOf(t) : null;
    return at ? text(`ok observed ${at} age ${Math.max(0, Math.round((c.now() - Date.parse(at)) / 1000))}s\n`) : text("ok no payload yet\n");
  }
  if (pathname === "/sitemap.xml" && req.method === "GET") {
    const origin = (process.env.BASE_URL ?? `https://${req.headers.get("host") ?? new URL(req.url).host}`).replace(/\/+$/, "");
    let paths = ["/"];
    try { paths = crawlAll(readTree(c), c.now(), c.staleAfter); } catch { /* a stored payload that cannot be crawled serves the notice page at "/" only */ }
    return new Response(sitemap(origin, paths), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff" } });
  }
  if (pathname === "/tree") {
    if (req.method !== "PUT") return text("PUT only\n", 405);
    const login = req.headers.get("tailscale-user-login");
    if (!c.owner) { console.log(`emp-hub: 403 PUT /tree, writes disabled; Tailscale-User-Login: ${seen(login)}`); return text("writes are disabled (OWNER_LOGIN is empty)\n", 403); }
    if (login !== c.owner) { console.log(`emp-hub: 403 PUT /tree, Tailscale-User-Login: ${seen(login)}`); return text("forbidden\n", 403); }
    const raw = await readCapped(req, c.maxBytes);
    if (raw === null) return text(`payload over ${c.maxBytes} bytes\n`, 413);
    let tree: unknown;
    try { tree = JSON.parse(raw); } catch { return text("not JSON\n", 400); }
    const problems = empHubProblems(c.schema, tree);
    if (problems.length) return text(`schema: ${problems.slice(0, 10).join("; ")}\n`, 422);
    try { crawlAll(tree as any, c.now(), c.staleAfter); } catch (e) { return text(`payload passes the schema but cannot be rendered: ${String((e as Error).message).slice(0, 120)}\n`, 422); }
    mkdirSync(c.state, { recursive: true });
    writeFileSync(`${treePath(c)}.tmp`, raw);
    renameSync(`${treePath(c)}.tmp`, treePath(c));
    return text("stored\n");
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const r = render(readTree(c), pathname, c.now(), c.staleAfter);
    const status = r.status, html = withAlso(r.html, req.headers.get("host"), c);
    const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff" };
    // HEAD answers like GET, without the body (content-length says how long the body would be)
    return req.method === "HEAD" ? new Response(null, { status, headers: { ...headers, "content-length": String(Buffer.byteLength(html)) } }) : new Response(html, { status, headers });
  }
  return text("not found\n", 404);
};

if (import.meta.main) {
  const c = config();
  const port = Number(process.env.PORT ?? 7492);
  Bun.serve({ hostname: "127.0.0.1", port, fetch: handler(c), maxRequestBodySize: c.maxBytes + 1024 });
  console.log(`emp-hub page on 127.0.0.1:${port}; writes ${c.owner ? `from ${c.owner}` : "disabled (OWNER_LOGIN empty)"}`);
}
