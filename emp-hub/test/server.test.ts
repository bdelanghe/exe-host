// bun test emp-hub/test: the emp-hub page host on a golden payload (the collector's own output, vendored from bdelanghe/home). Run: cd emp-hub && bun test
// Checks: the payload renders as a site of short pages that do not scroll (the hub leads with what needs attention, then links to the sections; every
// goal, repository and meeting is its own page; every list holds at most BUDGET items and continues on a named next page; a long text continues on its
// own page); each page is plain semantic HTML (one h1, real links, no details/summary/toggle/script) with its observedAt; a stale or missing payload
// shows "Last seen" (never a blank or error page); PUT /tree needs the owner login (empty OWNER_LOGIN refuses all), the size cap, JSON and the schema,
// and replaces the payload atomically; /healthz says ok with the age; every value is escaped and only http(s) or a site path becomes a link; the
// vendored files match vendor/VENDORED.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, handler, render } from "../server.ts";
import { BUDGET, PROSE, chunks, esc, factoRepoLink, page, site } from "../render.ts";
import { empHubProblems } from "../vendor/schema-check.ts";

const here = import.meta.dir;
const goldenRaw = readFileSync(join(here, "golden.json"), "utf8");
const golden = JSON.parse(goldenRaw);
const schema = JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8"));
const OBSERVED = golden.observedAt as string; // 2026-11-30T20:00:00.000Z
const at = (s: number) => Date.parse(OBSERVED) + s * 1000;
const fresh = () => mkdtempSync(join(tmpdir(), "emp-hub-state-"));
const mk = (state: string, o: { owner?: string; now?: number; max?: number } = {}) =>
  handler({ ...config({ STATE: state, OWNER_LOGIN: o.owner ?? "owner@github", MAX_BYTES: String(o.max ?? 2097152) }, () => o.now ?? at(60)) });
const put = (body: string, login: string | null = "owner@github") => new Request("http://x/tree", { method: "PUT", body, headers: login ? { "tailscale-user-login": login } : {} });
const count = (h: string, re: RegExp) => (h.match(re) ?? []).length;
// one page of a payload (it must exist), and every page of it joined (for "this is said somewhere" and "this is said nowhere")
const pg = (t: any, path = "/", now = at(60)): string => { const h = page(t, now, 900, path); if (h === null) throw new Error(`no page ${path}`); return h; };
const whole = (t: any, now = at(60)): string => [...site(t, now, 900).values()].join("\n");
const main = (h: string) => h.split("</h1>")[1].split("<nav")[0];
const lis = (h: string) => [...h.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
const GOAL = "/goal/cycle-2026-11-30-claxbot-ability-to-pay";

// reasons default to just the status (the collector derives both; the page only reads them)
const repo = (name: string, o: any = {}) => ({ reasons: [o.status ?? "no-wip"], ...repo0(name, o) });
const repo0 = (name: string, o: any = {}) => ({
  name, path: `/r/${name}`, github: `https://github.com/empathic/${name}`, defaultBranch: "main", branch: "main", head: "abc1234", lastCommit: OBSERVED,
  wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null },
  uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "no-wip", blockedBy: null, ...o,
});
const wipLevel = { local: true, origin: true, aheadOfMain: 0, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 };
const withRepos = (repos: any[]) => ({ ...JSON.parse(goldenRaw), repos });
const goal = (o: any) => ({ id: "goal:x", name: "X", status: "open", account: "work", owner: "bobby", next: "do x", doc: null, observedAt: "2026-11-30T19:00:00Z", repo: null, why: ["surface"], ...o });
const withGoals = (items: any[], extra: any = {}) => { const g = JSON.parse(goldenRaw); g.goals = { status: "ok", note: "", items }; delete g.meetings; delete g.meetingsStatus; return Object.assign(g, extra); };
const okHealth = { branches: 1, extraBranches: [], extraBranchCount: 0, worktrees: 1, stashes: 0, dirty: 0, onBranch: "wip/bdelanghe", wipAhead: 1, wipBehind: 0, wipPushed: true, ok: true };
// a payload far bigger than the golden, made from it: many repositories, many goals, long lists and long texts
const big = () => {
  const g = JSON.parse(goldenRaw);
  const long = "One sentence of a goal's text that says what to do next. ".repeat(30).trim();
  g.repos = [...Array.from({ length: 20 }, (_, i) => repo(`busy${i}`, { status: "dirty", uncommitted: 2, otherLocalBranches: Array.from({ length: 9 }, (_, j) => `b${j}`) })), ...Array.from({ length: 20 }, (_, i) => repo(`quiet${i}`)),
    repo("stuck", { status: "blocked", reasons: ["blocked"], blockedBy: long })];
  g.goals.items = [...Array.from({ length: 15 }, (_, i) => goal({ id: `goal:c${i}`, name: `Cycle goal ${i}`, priority: i, why: ["cycle"], next: long, context: long })), ...Array.from({ length: 20 }, (_, i) => goal({ id: `goal:o${i}`, name: `Open goal ${i}` }))];
  g.meetings = [{ ...g.meetings[0], summary: long, goals: g.goals.items.slice(0, 15).map((x: any) => x.id) }];
  g.notRepos = Array.from({ length: 9 }, (_, i) => `dir${i}`);
  return g;
};

test("the hub: one h1, what needs attention first, then the sections; the observedAt; no notice", () => {
  const h = pg(golden);
  expect(count(h, /<h1>/g)).toBe(1);
  expect(h).toContain("<h1>Empathic hub</h1>");
  expect(h).toContain("<title>Empathic hub</title>");
  expect([...h.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Needs attention", "Sections"]);
  // attention is the first content after the status line: alpha has things to act on; beta's status is only no-wip, but it fails the one-branch rule
  expect(main(h)).toStartWith(`<p role="status">Observed <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time> on ${golden.host}.</p><h2>Needs attention</h2><ul><li><a href="/repo/alpha">alpha</a>: dirty.</li><li><a href="/repo/beta">beta</a>: fails the one-branch rule.</li></ul><h2>Sections</h2>`);
  expect([...h.split("<h2>Sections</h2>")[1].matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["/cycle This cycle", "/goals Other goals", "/repos Repositories", "/meetings Meetings", "/links Links"]);
  expect(h).toContain("2 repositories, 0 of 2 pass the one-branch rule");
  expect(h).not.toContain("Last seen");
  expect(h).not.toContain("ago");
  expect(h).not.toContain("<nav");
});

test("the hub with nothing to act on says so in the same place; more than three repositories continue on the attention list", () => {
  const calm = pg(withRepos([repo("q1"), repo("q2")]));
  expect(calm).toContain("<h2>Needs attention</h2><p>Nothing needs attention.</p><h2>Sections</h2>");
  const many = pg(withRepos(["a", "b", "c", "d"].map((n) => repo(n, { status: "dirty", uncommitted: 1 }))));
  expect(lis(many.split("<h2>Sections</h2>")[0])).toHaveLength(3);
  expect(many).toContain(`<p><a href="/repos/attention">More: every repository that needs attention</a></p>`);
});

for (const [name, make] of [["the golden", () => golden], ["a payload many times larger", big]] as const) {
  test(`no page scrolls, ${name}: every list is within the budget, every text within its length, every page is reached from the hub and leads back up`, () => {
    const s = site(make(), at(60), 900);
    const seen = new Set(["/"]), queue = ["/"];
    while (queue.length) for (const [, href] of s.get(queue.pop()!)!.matchAll(/href="(\/[^"]*)"/g)) {
      expect(s.has(href)).toBe(true); // every link to a page of the site has its page
      if (!seen.has(href)) { seen.add(href); queue.push(href); }
    }
    expect([...s.keys()].filter((p) => !seen.has(p))).toEqual([]);
    for (const [path, h] of s) {
      expect(count(h, /<h1>/g)).toBe(1);
      for (const [, list] of h.matchAll(/<ul>(.*?)<\/ul>/g)) expect(count(list, /<li>/g)).toBeLessThanOrEqual(BUDGET);
      // the text of a page, tags and the two fixed lines aside, stays short: a few list lines or one text of PROSE characters and its facts
      expect(main(h).replace(/<[^>]+>/g, " ").length).toBeLessThan(1400);
      expect(h).not.toMatch(/<details|<summary|aria-expanded|aria-controls|<button|<script|<input|show more|hidden|overflow:(auto|scroll)/i);
      if (path !== "/") expect(h).toMatch(/<nav aria-label="Up"><p>Up: .*<a href="\/">Empathic hub<\/a><\/p><\/nav>/);
    }
  });
}

test("a list longer than the budget continues on a named next page, which leads back", () => {
  const t = big(), s = site(t, at(60), 900);
  const p1 = s.get("/goals/open")!, p2 = s.get("/goals/open/2")!;
  expect(lis(p1)).toHaveLength(BUDGET);
  expect(p1).toContain(`<p><a href="/goals/open/2">More: Open, page 2</a></p>`);
  expect(p2).toContain("<h1>Open, page 2</h1>");
  expect(p2).toContain(`Up: <a href="/goals/open">Open</a>, <a href="/goals">Other goals</a>, <a href="/">Empathic hub</a>`);
  expect(s.has("/goals/open/4")).toBe(true);
  expect(s.has("/goals/open/5")).toBe(false);
  // all twenty are there once, in the payload's order
  expect([1, 2, 3, 4].flatMap((n) => [...s.get(n === 1 ? "/goals/open" : `/goals/open/${n}`)!.matchAll(/>Open goal (\d+)</g)].map((m) => Number(m[1])))).toEqual(Array.from({ length: 20 }, (_, i) => i));
  expect(s.get("/repos/quiet/4")).toContain("quiet19");
  expect(s.get("/repos/other/2")).toContain("<li>dir8</li>");
});

test("a long text continues on pages of its own, cut between sentences, with nothing lost", () => {
  const t = big(), s = site(t, at(60), 900), long = t.goals.items[0].next as string;
  expect(chunks(long).every((c) => c.length <= PROSE)).toBe(true);
  expect(chunks(long).join(" ")).toBe(long);
  expect(chunks("short.")).toEqual(["short."]);
  expect(chunks("x".repeat(1000)).join("")).toBe("x".repeat(1000));
  const g = s.get("/goal/c0")!;
  expect(g).toContain(`<p>Next: ${esc(chunks(long)[0])} <a href="/goal/c0/next">More: Next, continued</a></p>`);
  expect(s.get("/goal/c0/next")).toContain(`<h1>Next: Cycle goal 0, continued</h1>`);
  expect(s.get("/goal/c0/next")).toContain(`<p>${esc(chunks(long)[1])}</p>`);
  expect(s.get("/goal/c0/said")).toContain(`<a href="/goal/c0/said/more">More: what was said, continued</a>`);
  expect(s.get("/repo/stuck")).toContain(`<a href="/repo/stuck/blocked">More: Why stuck is blocked, continued</a>`);
  expect(s.get("/meeting/cycle-planning-2026-11-30")).toContain(`More: Summary, continued</a>`);
  // the golden: only the meeting's summary is longer than one page's text, and its two parts make the whole
  const gs = site(golden, at(60), 900);
  expect([...gs.keys()].filter((p) => /\/(next|blocked|summary|more)(\/\d+)?$/.test(p))).toEqual(["/meeting/cycle-planning-2026-11-30/summary"]);
  const parts = chunks(golden.meetings[0].summary);
  expect(parts).toHaveLength(2);
  expect(gs.get("/meeting/cycle-planning-2026-11-30")).toContain(`<p>Summary: ${esc(parts[0])} <a href="/meeting/cycle-planning-2026-11-30/summary">More: Summary, continued</a></p>`);
  expect(gs.get("/meeting/cycle-planning-2026-11-30/summary")).toContain(`<h1>Summary of the meeting Cycle Planning, continued</h1>`);
  expect(gs.get("/meeting/cycle-planning-2026-11-30/summary")).toContain(`<p>${esc(parts[1])}</p>`);
});

test("a payload past 15 minutes shows 'Last seen <time>' in a status notice above the last good content, on every page", () => {
  const h = pg(golden, "/", at(901));
  expect(h).toContain(`Last seen <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time>, 15 minutes ago`);
  expect(h).toContain(`class="notice" role="status"`);
  expect(h.indexOf("Last seen")).toBeLessThan(h.indexOf("<h2>"));
  expect(h).toContain(`<a href="/repo/alpha">alpha</a>: dirty.`);
  for (const x of site(golden, at(901), 900).values()) expect(x).toContain("Last seen");
  expect(pg(golden, "/", at(900))).not.toContain("Last seen");
  expect(pg(golden, "/repo/alpha", at(900))).toContain(`<p role="status">Observed`);
});

test("a missing, unreadable or unrenderable payload shows 'Last seen', not a blank or error page, at any path", async () => {
  expect(render(null, at(0), 900)).toContain("Last seen: never");
  expect(render(null, at(0), 900, "/repo/alpha")).toContain("Last seen: never");
  const state = fresh();
  const r = await mk(state)(new Request("http://x/"));
  expect(r.status).toBe(200);
  expect(await r.text()).toContain("Last seen: never");
  writeFileSync(join(state, "tree.json"), "{ not json");
  expect(await (await mk(state)(new Request("http://x/"))).text()).toContain("Last seen: never");
  // stored, valid JSON with a observedAt, but a shape the renderer cannot take
  writeFileSync(join(state, "tree.json"), JSON.stringify({ observedAt: OBSERVED, host: "phobos", repos: null }));
  for (const u of ["/", "/cycle"]) {
    const h = await (await mk(state)(new Request(`http://x${u}`))).text();
    expect(h).toContain("Last seen");
    expect(h).toContain("could not be rendered");
    expect(h).toContain("<h1>Empathic hub</h1>");
  }
});

test("site() itself throws on a shape it cannot take (the PUT render check and the notice page rely on it)", () => {
  expect(() => site({ observedAt: OBSERVED, host: "h", repos: null }, at(0), 900)).toThrow();
  expect(() => page({ observedAt: OBSERVED, host: "h", repos: null }, at(0), 900)).toThrow();
});

test("every value is escaped, and only http(s) becomes an outside link", () => {
  const evil = JSON.parse(goldenRaw), bad = `<script>alert(1)</script> & "q" 'a' <img src=x onerror=1>`;
  evil.repos[0].name = `<img src=x onerror=alert(1)>`;
  evil.repos[0].github = "javascript:alert(1)";
  evil.repos[0].branch = `"><script>x</script>`;
  evil.goals = { status: "ok", note: "", items: [goal({ id: "goal:e", name: bad, context: bad, next: bad, doc: "javascript:alert(2)" })] };
  evil.meetings = [{ id: "meeting:e", name: bad, startTime: null, summary: bad, notesUrl: "javascript:alert(1)", recordingUrl: null, goals: ["goal:e", "goal:gone"] }];
  evil.links = [{ name: "bad", url: "javascript:alert(3)", note: "" }, { name: "good", url: "https://github.com/empathic", note: "" }];
  expect(empHubProblems(schema, { ...evil, links: [evil.links[1]] })).toEqual([]);
  const s = site(evil, at(60), 900), h = [...s.values()].join("\n");
  expect(h).not.toMatch(/<img|<script|<b>|href="javascript/);
  expect(h).toContain(`<a href="https://github.com/empathic">good</a>`);
  expect(h).toContain("&lt;img src=x onerror=alert(1)&gt;");
  expect(s.get("/goal/e/said")).toContain("<blockquote><p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot; &#39;a&#39; &lt;img src=x onerror=1&gt;</p></blockquote>");
  expect(s.get("/meeting/e")).toContain("Date: unknown");
  expect(s.get("/meeting/e/goals")).toContain("<li>goal:gone</li>");
  // every href is an http(s) URL or a path of this site made of plain slug characters
  for (const [, href] of h.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^(https?:\/\/|\/[a-z0-9\/-]*$)/);
});

test("a goals read that failed says so, and the repositories are still there", () => {
  const g = JSON.parse(goldenRaw); g.goals = { status: "unavailable", note: "facto answered 503", items: [] };
  expect(pg(g, "/goals")).toContain("Goals could not be read this time: facto answered 503.");
  expect(pg(g)).toContain(`<a href="/goals">Goals</a>: could not be read this time.`);
  expect(pg(g)).toContain(`<a href="/repo/alpha">alpha</a>: dirty.`);
  expect(pg(g, "/repo/alpha")).toContain("<h1>alpha: dirty</h1>");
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
  expect(await (await h(new Request("http://x/"))).text()).toContain(`<a href="/repo/alpha">alpha</a>: dirty.`);
  expect((await h(new Request("http://x/tree"))).status).toBe(405);
});

test("a refused PUT does not replace the last good payload", async () => {
  const state = fresh(), h = mk(state);
  await h(put(goldenRaw));
  const bad = JSON.parse(goldenRaw); bad.repos[0].uncommitted = -5;
  expect((await h(put(JSON.stringify(bad)))).status).toBe(422);
  expect(readFileSync(join(state, "tree.json"), "utf8")).toBe(goldenRaw);
});

test("PUT /tree refuses a payload whose status contradicts its reasons or blockedBy", async () => {
  const bad = JSON.parse(goldenRaw); bad.repos[0].status = "blocked"; bad.repos[0].reasons = ["blocked", "dirty"]; bad.repos[0].blockedBy = null;
  const r = await mk(fresh())(put(JSON.stringify(bad)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("blockedBy");
});

test("PUT /tree accepts a payload with the new fields and one without, and rejects a wrong-typed priority", async () => {
  const state = fresh(), h = mk(state);
  expect((await h(put(goldenRaw))).status).toBe(200);
  const old = JSON.parse(goldenRaw); delete old.meetings; delete old.meetingsStatus; for (const x of old.goals.items) { delete x.priority; delete x.context; delete x.surface; }
  expect((await h(put(JSON.stringify(old)))).status).toBe(200);
  const bad = JSON.parse(goldenRaw); bad.goals.items[0].priority = "high";
  expect((await h(put(JSON.stringify(bad)))).status).toBe(422);
});

test("/healthz says ok with the payload's age, or that there is none", async () => {
  const state = fresh();
  expect(await (await mk(state)(new Request("http://x/healthz"))).text()).toBe("ok no payload yet\n");
  await mk(state)(put(goldenRaw));
  expect(await (await mk(state, { now: at(125) })(new Request("http://x/healthz"))).text()).toBe(`ok observed ${OBSERVED} age 125s\n`);
});

test("the server answers every page of the payload, a trailing slash too; a path with no page is a 404; every response carries the CSP and nosniff", async () => {
  const state = fresh(), h = mk(state);
  await h(put(goldenRaw));
  for (const path of site(golden, at(60), 900).keys()) {
    const r = await h(new Request(`http://x${path}`));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await r.text()).toBe(pg(golden, path));
  }
  expect(await (await h(new Request("http://x/repo/alpha/"))).text()).toBe(pg(golden, "/repo/alpha"));
  expect(await (await h(new Request("http://x/index.html"))).text()).toBe(pg(golden));
  for (const u of ["/nope", "/repo/gone", "/goals/open/9"]) expect((await h(new Request(`http://x${u}`))).status).toBe(404);
  expect((await h(new Request("http://x/cycle", { method: "POST" }))).status).toBe(404);
  for (const u of ["/", "/cycle", "/healthz", "/nope", "/tree"]) {
    const r = await h(new Request(`http://x${u}`));
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  }
});

test("HEAD answers like GET (status and headers) without a body", async () => {
  const state = fresh(), h = mk(state);
  await h(put(goldenRaw));
  for (const u of ["/", "/repo/alpha"]) {
    const get = await h(new Request(`http://x${u}`));
    const head = await h(new Request(`http://x${u}`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
    expect(head.headers.get("content-security-policy")).toBe(get.headers.get("content-security-policy"));
    expect(head.headers.get("x-content-type-options")).toBe("nosniff");
    expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(await get.text())));
    expect(await head.text()).toBe("");
  }
});

test("the vendored files match vendor/VENDORED", () => {
  const rec = Object.fromEntries(readFileSync(join(here, "../vendor/VENDORED"), "utf8").trim().split("\n").map((l) => l.split(" ") as [string, string]));
  for (const f of ["vendor/emp-hub.schema.json", "vendor/schema-check.ts", "test/golden.json"]) {
    expect(execFileSync("git", ["hash-object", join(here, "..", f)]).toString().trim()).toBe(rec[f]);
  }
});

// ---- repositories
test("a repository's page: its state in the h1, what needs attention, the facts, its branches and worktrees, its links, the way up", () => {
  const h = pg(golden, "/repo/alpha");
  expect(h).toContain("<title>alpha: dirty, Empathic hub</title>");
  expect(h).toContain("<h1>alpha: dirty</h1>");
  expect(h).toContain("<p>Needs attention:</p><ul><li>1 uncommitted file</li><li>wip is 1 commit behind main</li><li>1 other origin branch by Bobby</li><li>wip is 1 commit ahead of origin&#39;s copy of it, not pushed</li><li>2 other local branches</li></ul>");
  expect(h).toContain("<li>Checked out: wip/bdelanghe at 83b04f7.</li>");
  expect(h).toContain("2 commits ahead of and 1 commit behind origin/main");
  expect(h).toContain(`<li>Cake cut: no. Uncommitted files: 1. Last commit: <time datetime="2026-11-04T10:00:00Z">4 Nov 2026, 10:00 UTC</time>.</li>`);
  expect(h).toContain("<li>Other local branches: stray, wt-branch.</li>");
  expect(h).toContain("<li>Other origin branches by Bobby: cake-cut/one.</li>");
  expect(h).toContain("<li>Worktrees: alpha.wt on wt-branch.</li>");
  expect(h).toContain(`<a href="https://github.com/empathic/alpha">alpha on GitHub</a>, <a href="https://facto.tail556f5b.ts.net/?graph=pkg`);
  expect(h).toContain(`Up: <a href="/repos/attention">Needs attention</a>, <a href="/">Empathic hub</a>`);
  // beta fails only the one-branch rule: the rule's own facts are what needs attention; no GitHub URL, no outside links
  const b = pg(golden, "/repo/beta");
  expect(b).toContain("<h1>beta: fails the one-branch rule</h1>");
  expect(b).toContain("<p>Needs attention:</p><ul><li>1 extra branch: main</li><li>no local wip branch</li><li>checked out on main, not wip/bdelanghe</li></ul>");
  expect(b).toContain("<li>Other local branches: none.</li>");
  expect(b).not.toContain("on GitHub");
});

test("a repository with no wip branch and nothing else is not 'needing attention'; an absent wip counts only beside something to act on", () => {
  const t = withRepos([repo("q1"), repo("q2", { wip: wipLevel, branch: "wip/bdelanghe", status: "clean", reasons: ["clean"] })]);
  expect(whole(t)).not.toContain("Needs attention:");
  expect(pg(t, "/repos/attention")).toContain("<p>No repository needs attention.</p>");
  expect(lis(pg(t, "/repos/quiet"))).toEqual([`<a href="/repo/q1">q1</a>: on main, no wip branch.`, `<a href="/repo/q2">q2</a>: on wip/bdelanghe, wip, level with main.`]);
  const q = pg(t, "/repo/q1");
  expect(q).toContain("<h1>q1: nothing to report</h1>");
  expect(q).toContain("<p>Nothing to report: on main, no wip branch.</p>");
  expect(q).toContain(`<a href="https://github.com/empathic/q1">q1 on GitHub</a>`);
  expect(q).toContain(`Up: <a href="/repos/quiet">Nothing to report</a>`);
  // each real thing to act on puts it on the attention list, and a missing wip is then said as well
  const cases: [any, string, string][] = [
    [{ status: "dirty", uncommitted: 2 }, "dirty", "<li>2 uncommitted files</li><li>no local wip branch</li>"],
    [{ status: "extra-branches", otherRemoteBranchesByBobby: ["y"] }, "extra branches", "1 other origin branch by Bobby"],
    [{ status: "needs-rebase", wip: { ...wipLevel, behindMain: 1 }, branch: "wip/bdelanghe" }, "needs rebase", "wip is 1 commit behind main"],
    [{ status: "off-wip", wip: { ...wipLevel, aheadOfMain: 2 }, branch: "main" }, "off wip", "checked out on main, not wip/bdelanghe"],
    [{ status: "unpushed", wip: { ...wipLevel, aheadOfOrigin: 2 }, branch: "wip/bdelanghe" }, "unpushed", "wip is 2 commits ahead of origin&#39;s copy of it, not pushed"],
    [{ status: "unpushed", wip: { ...wipLevel, origin: false, aheadOfMain: 1 }, branch: "wip/bdelanghe" }, "unpushed", "wip branch not on origin, not pushed"],
    [{ status: "blocked", blockedBy: "Alex reviews the cut", reasons: ["blocked"] }, "blocked", "<li>blocked: Alex reviews the cut</li>"],
  ];
  for (const [o, label, said] of cases) {
    const x = withRepos([repo("busy", o)]);
    expect(pg(x, "/repo/busy")).toContain(`<h1>busy: ${label}</h1>`);
    expect(pg(x, "/repo/busy")).toContain(said);
    expect(pg(x, "/repos/attention")).toContain(`<li><a href="/repo/busy">busy</a>: ${label}.</li>`);
    expect(pg(x, "/repos/quiet")).toContain("Every repository has something to report.");
  }
});

test("reasons are a short list, never a comma-joined sentence; work on the wip is no attention item", () => {
  const h = pg(withRepos([repo("g", { status: "blocked", reasons: ["blocked", "ahead"], blockedBy: "Find who pushes it.", wip: { ...wipLevel, aheadOfMain: 4 }, branch: "wip/bdelanghe" })]), "/repo/g");
  expect(h).toContain("<p>Needs attention:</p><ul><li>blocked: Find who pushes it.</li></ul>");
  expect(h).not.toContain("wip is 4 commits ahead of main");
  expect(h).not.toContain("it., wip");
});

test("the attention list runs in status order, blocked first; the repositories page links to each list and says the author rule", () => {
  const t = withRepos([
    repo("lobby", { status: "dirty", reasons: ["dirty", "needs-rebase", "ahead"], uncommitted: 1, wip: { ...wipLevel, behindMain: 2, aheadOfMain: 1 } }),
    repo("toolpath", { status: "needs-rebase", reasons: ["needs-rebase"], wip: { ...wipLevel, behindMain: 1 } }),
    repo("galaxy", { status: "blocked", reasons: ["blocked", "unpushed"], blockedBy: "Find who grants write", wip: { ...wipLevel, aheadOfOrigin: 1 } }),
  ]);
  expect(lis(pg(t, "/repos/attention"))).toEqual([`<a href="/repo/galaxy">galaxy</a>: blocked.`, `<a href="/repo/lobby">lobby</a>: dirty.`, `<a href="/repo/toolpath">toolpath</a>: needs rebase.`]);
  // the roll-up lists a repository under every reason, a line only when non-empty
  expect(lis(pg(t, "/repos/status"))).toEqual(["Blocked (1): galaxy", "Dirty (1): lobby", "Needs rebase (2): lobby, toolpath", "Unpushed (1): galaxy", "Work on the wip (1): lobby"]);
  const r = pg(golden, "/repos");
  expect(r).toContain(`<p>2 repositories under ${golden.root}. Branches count as Bobby's by this rule: commits by the owner&#39;s configured git identities.</p>`);
  expect([...main(r).matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["/repos/attention", "/repos/quiet", "/repos/status", "/repos/rule", "/repos/other"]);
  expect(pg(golden, "/repos/other")).toContain("<li>not-git</li>");
  expect(lis(pg(golden, "/repos/status"))).toEqual(["Dirty (1): alpha", "Needs rebase (1): alpha", "Extra branches (1): alpha", "Unpushed (1): alpha", "Work on the wip (1): alpha", "No wip (1): beta"]);
});

test("the roll-up names blocked first, clean by count only, and at most five names to a line; why a repository is blocked is on its own page", () => {
  const t = withRepos([
    repo("a", { status: "needs-rebase", reasons: ["needs-rebase"] }), repo("b", { status: "needs-rebase", reasons: ["needs-rebase"] }),
    repo("c", { status: "blocked", reasons: ["blocked"], blockedBy: "wait for <Alex>" }), repo("d", { status: "clean", reasons: ["clean"] }),
    ...["e", "f", "g", "h", "i", "j"].map((n) => repo(n)),
  ]);
  expect(lis(pg(t, "/repos/status"))).toEqual(["Blocked (1): c", "Needs rebase (2): a, b", "No wip (6): e, f, g, h, i and others", "Clean (1): listed under Nothing to report"]);
  expect(pg(t, "/repo/c")).toContain("<li>blocked: wait for &lt;Alex&gt;</li>");
});

test("up to five branches are one sentence on the repository's page; more are a list page of their own", () => {
  const few = withRepos([repo("q", { status: "clean", reasons: ["clean"], otherLocalBranches: ["b1", "b2"] })]);
  expect(pg(few, "/repo/q")).toContain("<li>Other local branches: b1, b2.</li>");
  const many = withRepos([repo("q", { status: "clean", reasons: ["clean"], otherLocalBranches: ["b1", "b2", "b3", "b4", "b5", "b6", "b7"] })]);
  expect(pg(many, "/repo/q")).toContain(`<li><a href="/repo/q/local-branches">Other local branches of q</a>.</li>`);
  expect(lis(pg(many, "/repo/q/local-branches"))).toEqual(["b1", "b2", "b3", "b4", "b5", "b6"]);
  expect(lis(pg(many, "/repo/q/local-branches/2"))).toEqual(["b7"]);
});

test("cake cut says yes or no; uncommitted null (git status timed out) renders as 'unknown', not 0, and the schema accepts it", () => {
  const c = withRepos([repo("p", { status: "dirty", uncommitted: 1, cake: true }), repo("q", { status: "dirty", uncommitted: 1, cake: false })]);
  expect(pg(c, "/repo/p")).toContain("Cake cut: yes.");
  expect(pg(c, "/repo/q")).toContain("Cake cut: no.");
  const g = withRepos([repo("slow", { uncommitted: null, problems: ["could not read status"], status: "unreadable" })]);
  const h = pg(g, "/repo/slow");
  expect(h).toContain("Uncommitted files: unknown.");
  expect(h).not.toContain("Uncommitted files: 0");
  // an unreadable repository is on the attention list with the problem text, never in the quiet list
  expect(h).toContain("<h1>slow: unreadable</h1>");
  expect(h).toContain("<li>unreadable: could not read status</li>");
  expect(h).toContain("<li>Read problems: could not read status.</li>");
  expect(pg(g, "/repos/quiet")).not.toContain("slow");
  expect(empHubProblems(schema, g)).toEqual([]);
});

test("the schema bounds list sizes and string length, and the vendored schema is the home one", async () => {
  expect(empHubProblems(schema, withRepos(Array.from({ length: 501 }, (_, i) => repo(`r${i}`)))).join()).toContain("more than 500 items");
  expect(empHubProblems(schema, withRepos([repo("x".repeat(2001))])).join()).toContain("longer than 2000");
  expect(empHubProblems(schema, withRepos([repo("x", { head: "x".repeat(2000) })]))).toEqual([]);
  expect((await mk(fresh())(put(JSON.stringify(withRepos([repo("x".repeat(2001))]))))).status).toBe(422);
});

// ---- health: the one-branch rule
const withHealth = (hs: Record<string, any>) => {
  const g = JSON.parse(goldenRaw);
  g.repos = Object.entries(hs).map(([name, h]) => ({ ...g.repos[0], name, github: null, wip: { ...g.repos[0].wip, local: true, origin: true }, health: { ...okHealth, ...h, ok: Object.keys(h).length === 0 } }));
  return g;
};

test("health: the rule's page says what it checks and how many pass; healthFacts gives each failing repository its specific facts", async () => {
  const { healthFacts } = await import("../render.ts");
  const g = withHealth({ healthy: {}, extra: { branches: 4, extraBranches: ["a", "b"], extraBranchCount: 2 }, stashed: { stashes: 3 }, worktree: { worktrees: 3 }, dirty: { dirty: 4 }, behind: { wipBehind: 4 }, unpushed: { wipPushed: false }, off: { onBranch: "main" } });
  const facts = Object.fromEntries(g.repos.map((r: any) => [r.name, healthFacts(r, "wip/bdelanghe").join("; ")]));
  expect(facts).toEqual({ healthy: "", extra: "2 extra branches: a, b", stashed: "3 stashes", worktree: "2 extra worktrees", dirty: "4 uncommitted files", behind: "4 behind main", unpushed: "wip not pushed", off: "checked out on main, not wip/bdelanghe" });
  const rule = pg(g, "/repos/rule");
  expect(rule).toContain("<p>The one-branch rule checks branch shape only");
  expect(rule).toContain(`<p>1 of 8 repositories pass. The ones that fail are under <a href="/repos/attention">Needs attention</a>, each with its reasons.</p>`);
  expect(pg(g)).toContain("8 repositories, 1 of 8 pass the one-branch rule");
  expect(empHubProblems(schema, g)).toEqual([]);
  const all = withHealth({ one: {}, two: {} });
  expect(pg(all, "/repos/rule")).toContain("<p>2 of 2 repositories pass. No repository fails the one-branch rule.</p>");
  // the golden carries health from the collector
  expect(golden.repos.every((r: any) => r.health && typeof r.health.ok === "boolean")).toBe(true);
  expect(pg(golden, "/repos/rule")).toContain("0 of 2 repositories pass");
});

test("health: a payload without it (an older collector) still validates and renders with no rule page or rule count", () => {
  const old = JSON.parse(goldenRaw); for (const r of old.repos) delete r.health;
  expect(empHubProblems(schema, old)).toEqual([]);
  const s = site(old, at(60), 900);
  expect(s.has("/repos/rule")).toBe(false);
  expect([...s.values()].join("")).not.toContain("one-branch rule");
  expect(s.get("/repo/alpha")).toContain("<h1>alpha: dirty</h1>");
  expect(s.get("/repo/beta")).toContain("<h1>beta: nothing to report</h1>");
});

test("a repository that fails only on stashes or extra worktrees needs attention, headed 'fails the one-branch rule', listing them", () => {
  const g = withRepos([repo("stashy", { status: "clean", reasons: ["clean"], wip: wipLevel, branch: "wip/bdelanghe", health: { ...okHealth, stashes: 3, ok: false } })]);
  expect(pg(g, "/repo/stashy")).toContain("<h1>stashy: fails the one-branch rule</h1>");
  expect(pg(g, "/repo/stashy")).toContain("<p>Needs attention:</p><ul><li>3 stashes</li></ul>");
  expect(pg(g)).toContain(`<a href="/repo/stashy">stashy</a>: fails the one-branch rule.`);
  const w = withRepos([repo("wt", { status: "ahead", reasons: ["ahead"], wip: { ...wipLevel, aheadOfMain: 1 }, branch: "wip/bdelanghe", health: { ...okHealth, worktrees: 3, ok: false } })]);
  expect(pg(w, "/repo/wt")).toContain("<h1>wt: fails the one-branch rule</h1>");
  expect(pg(w, "/repo/wt")).toContain("<li>2 extra worktrees</li>");
});

test("a healthy repository whose only status is 'ahead' has nothing to report, and a wip level with main that is local only has nothing to push", () => {
  for (const health of [okHealth, undefined]) {
    const t = withRepos([repo("ahd", { status: "ahead", reasons: ["ahead"], wip: { ...wipLevel, aheadOfMain: 1 }, branch: "wip/bdelanghe", health })]);
    expect(lis(pg(t, "/repos/quiet"))).toEqual([`<a href="/repo/ahd">ahd</a>: on wip/bdelanghe, wip 1 commit ahead of main, on origin.`]);
    expect(pg(t)).toContain("Nothing needs attention.");
    expect(lis(pg(t, "/repos/status"))).toEqual(["Work on the wip (1): ahd"]);
  }
  const loc = withRepos([repo("loc", { status: "clean", reasons: ["clean"], wip: { ...wipLevel, origin: false }, branch: "wip/bdelanghe" })]);
  expect(pg(loc, "/repos/quiet")).toContain("loc</a>: on wip/bdelanghe, wip, level with main, local only (nothing to push).");
});

test("each repository links to its facto record through the payload's own facto link; none without that link or a GitHub URL", () => {
  const links = [{ name: "facto", url: "https://facto.example/" }];
  const a = factoRepoLink({ name: "clax", github: "https://github.com/empathic/clax" }, links);
  expect(a).toStartWith('<a href="https://facto.example/?graph=pkg&amp;lang=cypher&amp;q=MATCH+%28n%3ARepo%29+WHERE+n.name+%3D+%27empathic%2Fclax%27');
  expect(a).toEndWith(">clax in facto</a>");
  expect(factoRepoLink({ name: "clax", github: "https://github.com/empathic/clax" }, [])).toBe("");
  expect(factoRepoLink({ name: "clax", github: null }, links)).toBe("");
  expect(factoRepoLink({ name: "x", github: "https://github.com/o/it's" }, links)).toBe("");
  expect(pg(golden, "/repo/alpha")).toContain(">alpha in facto</a>");
});

// ---- goals
test("This cycle lists the cycle's goals by priority (none last) then id, each a link with its status; the rest go under Other goals by status group", () => {
  const t = withGoals([
    goal({ id: "goal:z-none", name: "ZNone", status: "open", why: ["cycle"] }),
    goal({ id: "goal:b-two", name: "BTwo", status: "in-progress", priority: 2, why: ["cycle"] }),
    goal({ id: "goal:a-none", name: "ANone", status: "blocked", why: ["cycle"] }),
    goal({ id: "goal:c-one", name: "COne", status: "done", priority: 1, why: ["cycle"] }),
    goal({ id: "goal:rest", name: "Rest", status: "open" }),
  ]);
  const c = pg(t, "/cycle");
  expect(c).toContain("<p>The goals set at cycle planning, in priority order. A status of open means not started.</p>");
  expect(lis(c)).toEqual([`<a href="/goal/c-one">COne</a>. Status: done. Priority: 1.`, `<a href="/goal/b-two">BTwo</a>. Status: in-progress. Priority: 2.`, `<a href="/goal/a-none">ANone</a>. Status: blocked.`, `<a href="/goal/z-none">ZNone</a>. Status: open.`]);
  expect(c).not.toContain("Rest");
  expect(pg(t, "/goals")).toContain(`<h1>Other goals</h1>`);
  expect(lis(pg(t, "/goals"))).toEqual([`<a href="/goals/open">Open</a>`]);
  expect(lis(pg(t, "/goals/open"))).toEqual([`<a href="/goal/rest">Rest</a>.`]);
  expect(pg(t)).toContain(`<a href="/goals">Other goals</a>: 1 open.`);
  expect(pg(t, "/goal/c-one")).toContain(`Up: <a href="/cycle">This cycle</a>, <a href="/">Empathic hub</a>`);
  expect(pg(t, "/goal/rest")).toContain(`Up: <a href="/goals/open">Open</a>, <a href="/">Empathic hub</a>`);
  // only cycle goals: Other goals says there are none
  const only = withGoals([goal({ id: "goal:c", name: "C", why: ["cycle"] })]);
  expect(main(pg(only, "/goals"))).toContain("<p>No other goals.</p>");
  expect(pg(only)).toContain(`<a href="/goals">Other goals</a>: none.`);
  // no goals at all: no cycle page, and the section is called Goals
  const none = withGoals([]);
  expect(site(none, at(60), 900).has("/cycle")).toBe(false);
  expect(pg(none, "/goals")).toContain("<h1>Goals</h1>");
  expect(pg(none, "/goals")).toContain("<p>No Empathic goals.</p>");
  expect(pg(none)).not.toContain("This cycle");
});

test("goals outside the cycle are grouped by status, one list page per group that has any; the last two groups name each status", () => {
  const t = withGoals([
    goal({ id: "goal:p", name: "P", status: "in-progress", priority: 1, repo: "clax", doc: "https://example.test/p.md", context: "said p" }),
    goal({ id: "goal:o", name: "O", status: "open" }),
    goal({ id: "goal:b", name: "B", status: "blocked", next: null }),
    goal({ id: "goal:w", name: "W", status: "waiting-on-bobby" }),
    goal({ id: "goal:d", name: "D", status: "done" }),
  ]);
  const idx = pg(t, "/goals");
  expect(idx).toContain("<h1>Goals</h1>");
  expect([...main(idx).matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["/goals/in-progress In progress", "/goals/open Open", "/goals/blocked Blocked", "/goals/other-status Other status", "/goals/done Done", "/goals/about How to read a goal"]);
  expect(pg(t, "/goals/about")).toContain("<p>Each goal gives the outcome wanted");
  expect(lis(pg(t, "/goals/in-progress"))).toEqual([`<a href="/goal/p">P</a>. Priority: 1.`]);
  expect(lis(pg(t, "/goals/other-status"))).toEqual([`<a href="/goal/w">W</a>. Status: waiting-on-bobby.`]);
  expect(lis(pg(t, "/goals/done"))).toEqual([`<a href="/goal/d">D</a>. Status: done.`]);
  // a goal's own page: the name is the h1, then Next, its facts, its document and the way to what was said
  expect(main(pg(t, "/goal/p"))).toBe(`<p role="status">Observed <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time> on phobos.</p><p>Next: do x</p><p>Facts: Status: in-progress. Owner: bobby. Priority: 1. Repository: clax. Text written: <time datetime="2026-11-30T19:00:00Z">30 Nov 2026, 19:00 UTC</time>.</p><p><a href="https://example.test/p.md">Document</a>, <a href="/goal/p/said">What was said when this goal was set</a>.</p>`);
  expect(pg(t, "/goal/p")).toContain("<h1>P</h1>");
  expect(pg(t, "/goal/b")).toContain("<p>Next: none recorded.</p>");
  // no link to a said page that does not exist
  expect(pg(t, "/goal/o")).not.toContain("/said");
  expect(site(t, at(60), 900).has("/goal/o/said")).toBe(false);
});

test("the golden's goal: its page, what was said, and the meeting it came from link to each other", () => {
  const s = site(golden, at(60), 900), g = s.get(GOAL)!;
  expect(g).toContain("<h1>Cycle 2026-11-30: ClaxBot ability to pay (Stripe). Board: BD - BUY MORE!</h1>");
  expect(g).toContain("<p>Next: Scope first: read clax docs/superpowers/specs/2026-10-21-claxbot-design.md");
  expect(g).toContain(`Planning topic</a>, <a href="${GOAL}/said">What was said when this goal was set</a>, <a href="/meeting/cycle-planning-2026-11-30">Meeting: Cycle Planning</a>.</p>`);
  const said = s.get(`${GOAL}/said`)!;
  expect(said).toContain("<h1>Said: Cycle 2026-11-30: ClaxBot ability to pay (Stripe). Board: BD - BUY MORE!</h1>");
  expect(said).toContain("<p>What was said when this goal was set. Reference, not a task: the task is the goal's Next line.</p><blockquote><p>whiteboard, Cycle Planning 2026-11-30</p></blockquote>");
  expect(said).toContain(`Up: <a href="${GOAL}">Cycle 2026-11-30: ClaxBot ability to pay (Stripe). Board: BD - BUY MORE!</a>, <a href="/">Empathic hub</a>`);
  expect(lis(s.get("/meetings")!)).toEqual([`<a href="/meeting/cycle-planning-2026-11-30">Cycle Planning</a>, <time datetime="2026-11-30T13:00:00-05:00">30 Nov 2026, 18:00 UTC</time>.`]);
  const m = s.get("/meeting/cycle-planning-2026-11-30")!;
  expect(m).toContain("<h1>Meeting: Cycle Planning</h1>");
  expect(m).toContain(`<p>Date: <time datetime="2026-11-30T13:00:00-05:00">30 Nov 2026, 18:00 UTC</time></p>`);
  expect(m).toContain("<p>Summary: Two-week cycle planning to Friday 11 December.");
  expect(m).toContain(`>Notes</a>, <a href="https://drive.google.com/file/d/1ZwiGMOEBlByQYG2YTDWwUhxxmV4FI5RX/view">Recording</a>, <a href="/meeting/cycle-planning-2026-11-30/goals">Goals from this meeting</a>.</p>`);
  expect(lis(s.get("/meeting/cycle-planning-2026-11-30/goals")!)).toContain(`<a href="${GOAL}">Cycle 2026-11-30: ClaxBot ability to pay (Stripe). Board: BD - BUY MORE!</a>`);
});

test("a payload without the new fields (an older collector) renders with goals and no meetings, priority or said pages", () => {
  const g = JSON.parse(goldenRaw); delete g.meetings; delete g.meetingsStatus;
  for (const x of g.goals.items) { delete x.priority; delete x.context; delete x.surface; }
  expect(empHubProblems(schema, g)).toEqual([]);
  const s = site(g, at(60), 900), h = [...s.values()].join("");
  expect([...s.keys()].filter((p) => /meeting|said/.test(p))).toEqual([]);
  expect(s.get("/")).not.toContain("Meetings");
  expect(s.get(GOAL)).toContain("<p>Next: ");
  expect(h).not.toContain("Priority:");
});

test("a meetings read that failed says so on the Meetings page and leaves the goals", () => {
  const g = JSON.parse(goldenRaw); g.meetings = []; g.meetingsStatus = { status: "unavailable", note: "facto answered 503" };
  expect(pg(g, "/meetings")).toContain("<p>Meetings could not be read this time: facto answered 503.</p>");
  expect(pg(g)).toContain(`<a href="/meetings">Meetings</a>: could not be read this time.`);
  expect(pg(g, GOAL)).toContain("<p>Next: ");
});

test("link text names what it leads to; a goal document link says Document, or 'Planning topic' for Zulip; no bare URL is link text", () => {
  const g = withRepos([repo("one"), repo("two", { uncommitted: 1, status: "dirty" })]);
  g.goals = { status: "ok", note: "", items: [
    { id: "goal:a", name: "Alpha goal", status: null, account: null, owner: null, next: null, doc: "https://example.test/doc/a.md", observedAt: null, why: ["cycle"] },
    { id: "goal:b", name: "Bravo goal", status: null, account: null, owner: null, next: null, doc: "https://empathic.zulipchat.com/#narrow/stream/1-x/topic/y", observedAt: null, why: ["cycle"] },
  ] };
  const h = whole(g);
  expect(h).toContain(`<a href="https://github.com/empathic/one">one on GitHub</a>`);
  expect(h).toContain(`<a href="https://github.com/empathic/two">two on GitHub</a>`);
  expect(h).toContain(`<a href="https://example.test/doc/a.md">Document</a>`);
  expect(h).toContain(`<a href="https://empathic.zulipchat.com/#narrow/stream/1-x/topic/y">Planning topic</a>`);
  expect(h).not.toMatch(/>https?:\/\//);
  expect(h).not.toContain(">On GitHub<");
  for (const l of golden.links) expect(pg(golden, "/links")).toContain(`<a href="${l.url}">${l.name}</a>: ${l.note}`);
});

test("a goal's text more than 6 hours older than the page's git reads says how much older; one dated later than them says the record's clock is wrong", () => {
  const t = withGoals([
    goal({ id: "goal:old", name: "Old", observedAt: "2026-11-30T06:00:00Z" }),
    goal({ id: "goal:edge", name: "Edge", observedAt: "2026-11-30T14:30:00Z" }),
    goal({ id: "goal:new", name: "New", observedAt: "2026-11-30T19:59:30Z" }),
    goal({ id: "goal:skew", name: "Skew", observedAt: "2026-11-30T20:00:45Z" }),
    goal({ id: "goal:future", name: "Future", observedAt: "2026-11-30T20:37:00Z" }),
  ]);
  expect(pg(t, "/goal/old", at(0))).toContain(`Text written: <time datetime="2026-11-30T06:00:00Z">30 Nov 2026, 06:00 UTC</time>, 14 hours before this page's git reads.`);
  expect(pg(t, "/goal/future", at(0))).toContain(`Text written: <time datetime="2026-11-30T20:37:00Z">30 Nov 2026, 20:37 UTC</time>, a time later than this page's git reads, so the record's clock is wrong.`);
  for (const id of ["edge", "new", "skew"]) expect(pg(t, `/goal/${id}`, at(0))).not.toContain("this page's git reads");
  // the golden's own goal text dated after its observedAt (2026-12-01T02:35:01Z against 2026-11-30T20:00) is said so
  expect(pg(golden, "/goal/cake-forge-trait-no-auth")).toContain("so the record's clock is wrong.");
});
