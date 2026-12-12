// The fleet page host (svc:fleet): phobos PUSHES the framed fleet tree to PUT /tree; GET / renders the last good tree with vendor/render.ts (the
// renderer phobos-page uses); GET /healthz says ok and the tree's age. It fetches nothing and holds no credential.
//   - Listens on 127.0.0.1 only (host networking). `tailscale serve` terminates TLS and sets Tailscale-User-Login; that header is trusted only because
//     nothing but loopback reaches this port. OWNER_LOGIN (default empty) is the one login allowed to write: empty refuses every write.
//   - PUT /tree: owner header, size cap (MAX_BYTES), JSON, schema (vendor/fleet-tree.schema.json), then an atomic replace of $STATE/tree.json.
//   - PUT also renders the candidate before storing it: a tree that passes the schema but cannot be rendered is a 422 and the stored tree stays.
//   - GET /: the last good tree, never a blank or error page. When the tree is missing, or past its own ipsov:staleAfter (or ipso:staleAfter, the label before home's rename; both are read) (else observedAt + STALE_AFTER,
//     default 900 s), a "last seen <time>" notice sits above the content; a stored tree that fails to render serves the same notice page (200).
//   - GET /sitemap.xml: the pages this server serves (just "/"), as a sitemaps.org <urlset> of absolute https URLs (BASE_URL, else https://<Host>), application/xml.
//   - Every response carries Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { html, esc } from "./vendor/render.ts";
import { fleetTreeProblems } from "./vendor/schema-check.ts";

export type Config = { state: string; owner: string; staleAfter: number; maxBytes: number; schema: unknown; now: () => number };
const VENDORED_SCHEMA = JSON.parse(readFileSync(new URL("./vendor/fleet-tree.schema.json", import.meta.url), "utf8"));
export const config = (env: Record<string, string | undefined> = process.env, now = () => Date.now()): Config => ({
  state: env.STATE ?? "/state", owner: env.OWNER_LOGIN ?? "", staleAfter: Number(env.STALE_AFTER ?? 900), maxBytes: Number(env.MAX_BYTES ?? 2 * 1024 * 1024),
  schema: VENDORED_SCHEMA, now,
});

// Two spellings of one vocabulary. home renamed the JSON-LD label ipso -> ipsov (same IRI, https://ipso.bounded.tools/vocab#), and this host meets both: pushed
// trees from before and after the rename, and vendored code (vendor/, overwritten by vendor.sh) from before and after it. This file is NOT vendored, so the
// handling lives here and survives a re-vendor. A tree is rewritten to the label the vendored code reads (found in the vendored schema) before the schema check
// and the renderer see it; the stored copy stays exactly as pushed, so a later re-vendor needs no migration of state.
const LABEL_RE = /^ipsov?(?=:)/;
export const vendoredLabel = (schema: any): "ipso" | "ipsov" =>
  (schema?.$defs?.page?.required ?? []).some((k: unknown) => typeof k === "string" && k.startsWith("ipsov:")) ? "ipsov" : "ipso";
export const VENDOR_LABEL = vendoredLabel(VENDORED_SCHEMA);
// Rewrites property names, @type values and the @context prefix definition; never a text value. A key that already exists in the target spelling wins.
export function relabel(v: any, to: "ipso" | "ipsov", inContext = false): any {
  if (Array.isArray(v)) return v.map((x) => relabel(x, to, inContext));
  if (v === null || typeof v !== "object") return v;
  const out: Record<string, any> = {}; // a plain object, as the base's renderer sees it (a null-prototype object makes it throw when it turns an object into text)
  const rename = (k: string) => (LABEL_RE.test(k) || (inContext && (k === "ipso" || k === "ipsov")) ? k.replace(/^ipsov?/, to) : k);
  for (const [k, x] of Object.entries(v)) {
    const nk = rename(k);
    if (nk !== k && Object.hasOwn(v, nk)) continue;
    // defined, not assigned: assigning to `__proto__` would set the copy's prototype; this makes it an own key whatever it is called
    Object.defineProperty(out, nk, { enumerable: true, writable: true, configurable: true, value: k === "@type" ? (Array.isArray(x) ? x.map((t) => (typeof t === "string" && LABEL_RE.test(t) ? t.replace(/^ipsov?/, to) : t)) : typeof x === "string" && LABEL_RE.test(x) ? x.replace(/^ipsov?/, to) : x) : relabel(x, to, k === "@context") });
  }
  return out;
}
// What a PUT may not carry, so that one tree is checked, rendered and used for staleness, and the base's rejections still hold: a `__proto__` key anywhere, and
// both spellings of one key in one object (ipso:x with ipsov:x, or the two prefix definitions in @context). Returns the first problem, or null.
// Also nesting past MAX_DEPTH: this walk and relabel recurse, and a body of brackets under the size cap would otherwise overflow the stack (a 500, not a 422).
export const MAX_DEPTH = 64;
export function spellingProblem(v: any, path = "$", inContext = false, depth = 0): string | null {
  if (v === null || typeof v !== "object") return null;
  if (depth > MAX_DEPTH) return `nested deeper than ${MAX_DEPTH}`;
  if (Array.isArray(v)) { for (const [i, x] of v.entries()) { const p = spellingProblem(x, `${path}[${i}]`, inContext, depth + 1); if (p) return p; } return null; }
  for (const k of Object.keys(v)) {
    if (k === "__proto__") return `${path}: a __proto__ key`;
    const other = LABEL_RE.test(k) ? k.replace(/^ipsov?/, (m) => (m === "ipso" ? "ipsov" : "ipso")) : inContext && (k === "ipso" || k === "ipsov") ? (k === "ipso" ? "ipsov" : "ipso") : null;
    if (other !== null && Object.hasOwn(v, other)) return `${path}: both ${k} and ${other}`;
    const p = spellingProblem(v[k], `${path}.${k}`, k === "@context", depth + 1); if (p) return p;
  }
  return null;
}
// the page node of a tree already in the vendored label
const isFleetPage = (n: any) => Array.isArray(n["@type"]) && n["@type"].includes(`${VENDOR_LABEL}:FleetPage`);

const treePath = (c: Config) => `${c.state}/tree.json`;
const readTree = (c: Config): any | null => { try { return JSON.parse(readFileSync(treePath(c), "utf8")); } catch { return null; } };
const observedOf = (t: any): string | null => { const p = t?.["@graph"]?.find(isFleetPage); return typeof p?.["schema:dateModified"] === "string" ? p["schema:dateModified"] : null; };
const CSP = "default-src 'none'; style-src 'unsafe-inline'";
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP } });
// a page field by its local name; `t` is a tree already relabelled to the vendored label
const fieldOf = (t: any, k: string): string | null => { const p = t?.["@graph"]?.find(isFleetPage); const v = p?.[`${VENDOR_LABEL}:${k}`]; return typeof v === "string" ? v : null; };
// one log line for a refused write: the login seen, control characters stripped, 80 characters at most
const seen = (v: string | null) => (v === null ? "(none)" : v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 80));

const NOTICE_STYLE = `<style>.notice{border:2px solid var(--fg);padding:.5rem .75rem;margin:.75rem 0;font-weight:600}</style>`;
const notice = (msg: string) => `${NOTICE_STYLE}<p class="notice" role="status">${msg}</p>`;
const FIRST = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fleet</title>
<style>:root{color-scheme:light dark;--fg:#1b1b1f;--bg:#fff;font:16px/1.45 system-ui,sans-serif}@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--bg:#16161a}}body{background:var(--bg);color:var(--fg);margin:0}main{max-width:46rem;margin:auto;padding:0 1rem 1rem}h1{font-size:1.4rem}</style>
</head><body><main><h1>Fleet</h1>`;

// the page for a stored tree (or none) at `nowMs`: exported so the tests render it without a server
export function page(stored: any | null, nowMs: number, staleAfter: number): string {
  const tree = stored ? relabel(stored, VENDOR_LABEL) : null; // relabelled once: the notice, the render and the staleness all read this one tree
  const at = tree ? observedOf(tree) : null;
  if (!tree || !at) return `${FIRST}${notice("No fleet data has been received yet. Last seen: never.")}</main></body></html>\n`;
  let body: string;
  try { body = html(tree); } catch {
    return `${FIRST}${notice(`Last seen <time datetime="${esc(at)}">${esc(at)}</time>: the stored copy could not be rendered, so there is nothing newer to show.`)}</main></body></html>\n`;
  }
  // stale when past the tree's own staleAfter (ipsov: or ipso:); else observedAt + staleAfter seconds
  const own = Date.parse(fieldOf(tree, "staleAfter") ?? ""), limit = Number.isFinite(own) ? own : Date.parse(at) + staleAfter * 1000;
  if (!(nowMs > limit)) return body;
  const msg = `Last seen <time datetime="${esc(at)}">${esc(at)}</time>: the fleet has not reported since. What follows is the last good copy.`;
  return body.replace("<main>", `<main>${notice(msg)}`);
}

// /sitemap.xml: one <url> per served page, absolute https. The origin is BASE_URL when set, else the Host the request came in on (tailscale serve passes the tailnet name).
export const PAGES = ["/"];
const xmlEsc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const sitemap = (origin: string, paths: string[] = PAGES): string =>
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

export const handler = (c: Config) => async (req: Request): Promise<Response> => {
  const { pathname } = new URL(req.url);
  if (pathname === "/healthz" && req.method === "GET") {
    const t = readTree(c), seen = t ? observedOf(relabel(t, VENDOR_LABEL)) : null;
    return seen ? text(`ok observed ${seen} age ${Math.max(0, Math.round((c.now() - Date.parse(seen)) / 1000))}s\n`) : text("ok no tree yet\n");
  }
  if (pathname === "/sitemap.xml" && req.method === "GET") {
    const origin = (process.env.BASE_URL ?? `https://${req.headers.get("host") ?? new URL(req.url).host}`).replace(/\/+$/, "");
    return new Response(sitemap(origin), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP } });
  }
  if (pathname === "/tree") {
    if (req.method !== "PUT") return text("PUT only\n", 405);
    const login = req.headers.get("tailscale-user-login");
    if (!c.owner) { console.log(`fleet: 403 PUT /tree, writes disabled; Tailscale-User-Login: ${seen(login)}`); return text("writes are disabled (OWNER_LOGIN is empty)\n", 403); }
    if (login !== c.owner) { console.log(`fleet: 403 PUT /tree, Tailscale-User-Login: ${seen(login)}`); return text("forbidden\n", 403); }
    const raw = await readCapped(req, c.maxBytes);
    if (raw === null) return text(`payload over ${c.maxBytes} bytes\n`, 413);
    let pushed: unknown;
    try { pushed = JSON.parse(raw); } catch { return text("not JSON\n", 400); }
    const refused = spellingProblem(pushed);
    if (refused) return text(`schema: ${refused}\n`, 422);
    const tree = relabel(pushed, VENDOR_LABEL); // checked and rendered in the spelling the vendored code reads; the stored copy is `raw`, as pushed
    const problems = fleetTreeProblems(c.schema, tree);
    if (problems.length) return text(`schema: ${problems.slice(0, 10).join("; ")}\n`, 422);
    try { html(tree as any); } catch (e) { return text(`tree passes the schema but cannot be rendered: ${String((e as Error).message).slice(0, 120)}\n`, 422); }
    mkdirSync(c.state, { recursive: true });
    writeFileSync(`${treePath(c)}.tmp`, raw);
    renameSync(`${treePath(c)}.tmp`, treePath(c));
    return text("stored\n");
  }
  if ((pathname === "/" || pathname === "/index.html") && req.method === "GET") {
    return new Response(page(readTree(c), c.now(), c.staleAfter), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP } });
  }
  return text("not found\n", 404);
};

if (import.meta.main) {
  const c = config();
  const port = Number(process.env.PORT ?? 7491);
  Bun.serve({ hostname: "127.0.0.1", port, fetch: handler(c), maxRequestBodySize: c.maxBytes + 1024 });
  console.log(`fleet page on 127.0.0.1:${port}; writes ${c.owner ? `from ${c.owner}` : "disabled (OWNER_LOGIN empty)"}`);
}
