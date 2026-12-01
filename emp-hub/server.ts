// The Empathic hub page host (svc:emp-hub): phobos PUSHES one JSON payload to PUT /tree (programs/emp-hub/collect.ts in bdelanghe/home); GET / and the pages
// it links to (render.ts: a goal, a repository, a meeting, each list) render the last good payload; GET /healthz says ok and the payload's age. It fetches nothing and holds no credential. Same shape as fleet/server.ts.
//   - Listens on 127.0.0.1 only (host networking). `tailscale serve` terminates TLS and sets Tailscale-User-Login; that header is trusted only because
//     nothing but loopback reaches this port. OWNER_LOGIN (default empty) is the one login allowed to write: empty refuses every write.
//   - PUT /tree: owner header, size cap (MAX_BYTES), JSON, schema (vendor/emp-hub.schema.json), a render check, then an atomic replace of $STATE/tree.json.
//   - GET /: the last good payload, never a blank or error page. It always says when it was observed; past STALE_AFTER seconds (default 900, 15 minutes)
//     it says "Last seen <time>" in a status notice above the content. No payload yet = "Last seen: never". A stored payload that fails to render serves the
//     notice page (200).
//   - Any other GET path is one of the payload's own pages (render.ts decides which exist: no page scrolls, so the hub links to short pages); a path the
//     payload has no page for is a 404. With no payload, or one that cannot be rendered, every such path is the notice page.
//   - HEAD answers like GET without a body.
//   - Every response carries X-Content-Type-Options: nosniff and Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'. The page loads no script, font or image.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { empHubProblems } from "./vendor/schema-check.ts";
import { page, site } from "./render.ts";

export type Config = { state: string; owner: string; staleAfter: number; maxBytes: number; schema: unknown; now: () => number };
export const config = (env: Record<string, string | undefined> = process.env, now = () => Date.now()): Config => ({
  state: env.STATE ?? "/state", owner: env.OWNER_LOGIN ?? "", staleAfter: Number(env.STALE_AFTER ?? 900), maxBytes: Number(env.MAX_BYTES ?? 2 * 1024 * 1024),
  schema: JSON.parse(readFileSync(new URL("./vendor/emp-hub.schema.json", import.meta.url), "utf8")), now,
});

const treePath = (c: Config) => `${c.state}/tree.json`;
const readTree = (c: Config): any | null => { try { return JSON.parse(readFileSync(treePath(c), "utf8")); } catch { return null; } };
const observedOf = (t: any): string | null => (typeof t?.observedAt === "string" ? t.observedAt : null);
const CSP = "default-src 'none'; style-src 'unsafe-inline'";
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff" } });
// one log line for a refused write: the login seen, control characters stripped, 80 characters at most
const seen = (v: string | null) => (v === null ? "(none)" : v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 80));

// the page at `path` for a stored payload (or none) at `nowMs`, null when there is no such page: a payload that passes the schema but cannot be rendered
// serves the notice page
export function render(tree: any | null, nowMs: number, staleAfter: number, path = "/"): string | null {
  try { return page(tree, nowMs, staleAfter, path); } catch { return page(tree, nowMs, staleAfter, path, true); }
}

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
    const t = readTree(c), at = t ? observedOf(t) : null;
    return at ? text(`ok observed ${at} age ${Math.max(0, Math.round((c.now() - Date.parse(at)) / 1000))}s\n`) : text("ok no payload yet\n");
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
    try { site(tree as any, c.now(), c.staleAfter); } catch (e) { return text(`payload passes the schema but cannot be rendered: ${String((e as Error).message).slice(0, 120)}\n`, 422); }
    mkdirSync(c.state, { recursive: true });
    writeFileSync(`${treePath(c)}.tmp`, raw);
    renameSync(`${treePath(c)}.tmp`, treePath(c));
    return text("stored\n");
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const html = render(readTree(c), c.now(), c.staleAfter, pathname === "/index.html" ? "/" : pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname);
    if (html === null) return text("not found\n", 404);
    const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff" };
    // HEAD answers like GET, without the body (content-length says how long the body would be)
    return req.method === "HEAD" ? new Response(null, { headers: { ...headers, "content-length": String(Buffer.byteLength(html)) } }) : new Response(html, { headers });
  }
  return text("not found\n", 404);
};

if (import.meta.main) {
  const c = config();
  const port = Number(process.env.PORT ?? 7492);
  Bun.serve({ hostname: "127.0.0.1", port, fetch: handler(c), maxRequestBodySize: c.maxBytes + 1024 });
  console.log(`emp-hub page on 127.0.0.1:${port}; writes ${c.owner ? `from ${c.owner}` : "disabled (OWNER_LOGIN empty)"}`);
}
