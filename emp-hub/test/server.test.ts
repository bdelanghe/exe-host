// bun test emp-hub/test: the emp-hub page host on a golden payload (the collector's own output, vendored from bdelanghe/home). Run: cd emp-hub && bun test
// Checks: a fresh payload renders as plain semantic HTML (one h1, an h2 per section, an h3 per repository, real links, no details/summary/toggle/script)
// with its observedAt and no notice; a stale or missing payload shows "Last seen" above the content (never a blank or error page); PUT /tree needs the
// owner login (empty OWNER_LOGIN refuses all), the size cap, JSON and the schema, and replaces the payload atomically; /healthz says ok with the age;
// every value is escaped and only http(s) becomes a link; the vendored files match vendor/VENDORED.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, handler, render } from "../server.ts";
import { page } from "../render.ts";

const here = import.meta.dir;
const goldenRaw = readFileSync(join(here, "golden.json"), "utf8");
const golden = JSON.parse(goldenRaw);
const OBSERVED = golden.observedAt as string; // 2026-11-30T20:00:00.000Z
const at = (s: number) => Date.parse(OBSERVED) + s * 1000;
const fresh = () => mkdtempSync(join(tmpdir(), "emp-hub-state-"));
const mk = (state: string, o: { owner?: string; now?: number; max?: number } = {}) =>
  handler({ ...config({ STATE: state, OWNER_LOGIN: o.owner ?? "owner@github", MAX_BYTES: String(o.max ?? 2097152) }, () => o.now ?? at(60)) });
const put = (body: string, login: string | null = "owner@github") => new Request("http://x/tree", { method: "PUT", body, headers: login ? { "tailscale-user-login": login } : {} });
const count = (h: string, re: RegExp) => (h.match(re) ?? []).length;

test("a fresh payload renders: one h1, an h2 per section, an h3 per repository, the observedAt, no notice", () => {
  const h = render(golden, at(60), 900);
  expect(count(h, /<h1>/g)).toBe(1);
  expect([...h.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Summary", "Goals", "Repositories", "Other directories", "Links"]);
  for (const r of golden.repos) expect(h).toContain(`<h3>${r.name}</h3>`);
  expect(h).toContain(`<time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time>`);
  expect(h).toContain("<title>Empathic hub</title>");
  expect(h).not.toContain("Last seen");
  // the facts the page exists for, for the fixture's alpha: wip vs main, extras, Bobby's projection branch, the worktree
  expect(h).toContain("2 commits ahead of and 1 commit behind origin/main");
  expect(h).toContain("<li>cake-cut/one</li>");
  expect(h).toContain("alpha.wt on wt-branch");
  expect(h).toContain(`<a href="https://github.com/empathic/alpha">On GitHub</a>`);
  for (const l of golden.links) expect(h).toContain(`<a href="${l.url}">${l.name}</a>`);
  // an empty section says so
  const none = JSON.parse(goldenRaw); none.goals.items = []; none.notRepos = [];
  expect(render(none, at(60), 900)).toContain("No Empathic goals.");
});

test("no details, summary, accordion, toggle, button, script or 'show more' anywhere on the page", () => {
  for (const h of [render(golden, at(60), 900), render(golden, at(99999), 900), render(null, at(0), 900)]) {
    expect(h).not.toMatch(/<details|<summary|aria-expanded|aria-controls|<button|<script|<input|show more|hidden/i);
  }
});

test("a payload past 15 minutes shows 'Last seen <time>' in a status notice above the last good content", () => {
  const h = render(golden, at(901), 900);
  expect(h).toContain(`Last seen <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time>, 15 minutes ago`);
  expect(h).toContain(`role="status"`);
  expect(h.indexOf("Last seen")).toBeLessThan(h.indexOf("<h2>"));
  expect(h).toContain("<h3>alpha</h3>");
  expect(render(golden, at(900), 900)).not.toContain("Last seen");
  expect(render(golden, at(900), 900)).toContain("Observed");
});

test("a missing, unreadable or unrenderable payload shows 'Last seen', not a blank or error page", async () => {
  expect(render(null, at(0), 900)).toContain("Last seen: never");
  const state = fresh();
  const r = await mk(state)(new Request("http://x/"));
  expect(r.status).toBe(200);
  expect(await r.text()).toContain("Last seen: never");
  writeFileSync(join(state, "tree.json"), "{ not json");
  expect(await (await mk(state)(new Request("http://x/"))).text()).toContain("Last seen: never");
  // stored, valid JSON with a observedAt, but a shape the renderer cannot take
  writeFileSync(join(state, "tree.json"), JSON.stringify({ observedAt: OBSERVED, host: "phobos", repos: null }));
  const h = await (await mk(state)(new Request("http://x/"))).text();
  expect(h).toContain("Last seen");
  expect(h).toContain("could not be rendered");
  expect(h).toContain("<h1>Empathic hub</h1>");
});

test("every value is escaped, and only http(s) becomes a link", () => {
  const evil = JSON.parse(goldenRaw);
  evil.repos[0].name = `<img src=x onerror=alert(1)>`;
  evil.repos[0].github = "javascript:alert(1)";
  evil.repos[0].branch = `"><script>x</script>`;
  evil.goals = { status: "ok", note: "", items: [{ id: "goal:x", name: "<b>n</b>", status: null, account: "work", owner: null, next: null, doc: "javascript:alert(2)", observedAt: null, why: ["account work"] }] };
  evil.links = [{ name: "bad", url: "javascript:alert(3)", note: "" }, { name: "good", url: "https://github.com/empathic", note: "" }];
  const h = render(evil, at(60), 900);
  expect(h).not.toContain("<img");
  expect(h).not.toContain("<script");
  expect(h).not.toContain("<b>n</b>");
  expect(h).not.toMatch(/href="javascript/);
  expect(h).toContain(`<a href="https://github.com/empathic">good</a>`);
  expect(h).toContain("&lt;img src=x onerror=alert(1)&gt;");
});

test("a goals read that failed says so, and the repositories are still there", () => {
  const g = JSON.parse(goldenRaw); g.goals = { status: "unavailable", note: "facto answered 503", items: [] };
  const h = render(g, at(60), 900);
  expect(h).toContain("Goals could not be read this time: facto answered 503");
  expect(h).toContain("<h3>alpha</h3>");
});

test("PUT /tree: only the owner login, under the cap, JSON, schema-valid; empty OWNER_LOGIN refuses every write", async () => {
  const state = fresh(), h = mk(state);
  expect((await h(put(goldenRaw, null))).status).toBe(403);
  expect((await h(put(goldenRaw, "someone@github"))).status).toBe(403);
  expect((await mk(state, { owner: "" })(put(goldenRaw, ""))).status).toBe(403);
  expect((await mk(state, { max: 100 })(put(goldenRaw))).status).toBe(413);
  expect((await h(put("{ nope"))).status).toBe(400);
  const bad = JSON.parse(goldenRaw); delete bad.observedAt;
  const r = await h(put(JSON.stringify(bad)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("missing observedAt");
  expect(await (await h(new Request("http://x/"))).text()).toContain("Last seen: never"); // nothing was stored
  const ok = await h(put(goldenRaw));
  expect(ok.status).toBe(200);
  expect(readFileSync(join(state, "tree.json"), "utf8")).toBe(goldenRaw);
  expect(await (await h(new Request("http://x/"))).text()).toContain("<h3>alpha</h3>");
  expect((await h(new Request("http://x/tree"))).status).toBe(405);
});

test("a refused PUT does not replace the last good payload", async () => {
  const state = fresh(), h = mk(state);
  await h(put(goldenRaw));
  const bad = JSON.parse(goldenRaw); bad.repos[0].uncommitted = -5;
  expect((await h(put(JSON.stringify(bad)))).status).toBe(422);
  expect(readFileSync(join(state, "tree.json"), "utf8")).toBe(goldenRaw);
});

test("/healthz says ok with the payload's age, or that there is none", async () => {
  const state = fresh();
  expect(await (await mk(state)(new Request("http://x/healthz"))).text()).toBe("ok no payload yet\n");
  await mk(state)(put(goldenRaw));
  expect(await (await mk(state, { now: at(125) })(new Request("http://x/healthz"))).text()).toBe(`ok observed ${OBSERVED} age 125s\n`);
});

test("every response carries the CSP, and an unknown path is a 404", async () => {
  const h = mk(fresh());
  for (const u of ["/", "/healthz", "/nope"]) expect((await h(new Request(`http://x${u}`))).headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
  expect((await h(new Request("http://x/nope"))).status).toBe(404);
});

test("the vendored files match vendor/VENDORED", () => {
  const rec = Object.fromEntries(readFileSync(join(here, "../vendor/VENDORED"), "utf8").trim().split("\n").map((l) => l.split(" ") as [string, string]));
  for (const f of ["vendor/emp-hub.schema.json", "vendor/schema-check.ts", "test/golden.json"]) {
    expect(execFileSync("git", ["hash-object", join(here, "..", f)]).toString().trim()).toBe(rec[f]);
  }
});

test("page() itself throws on a shape it cannot take (the PUT render check and the notice page rely on it)", () => {
  expect(() => page({ observedAt: OBSERVED, host: "h", repos: null }, at(0), 900)).toThrow();
});
