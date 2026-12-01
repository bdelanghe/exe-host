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
import { empHubProblems } from "../vendor/schema-check.ts";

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
  expect([...h.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Summary", "Goals", "Repositories", "Other directories", "Links", "Meetings", "Context"]);
  // alpha has things to act on and gets its own h3; beta has nothing to report and is one line under "Nothing to report"
  expect(h).toContain("<h3>alpha: dirty</h3>");
  expect(h).not.toMatch(/<h3>beta/);
  // the Summary is the roll-up: a line per status with its count and the names, nothing for a status no repository has
  const summary = h.split("<h2>Summary</h2>")[1].split("<h2>")[0];
  expect(summary).toContain("<li>Dirty (1): alpha</li>");
  expect(summary).toContain("<li>No wip (1): beta</li>");
  expect(summary).not.toContain("Blocked");
  expect(h).toContain("Cake cut: no.");
  expect(h).toContain(`<time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time>`);
  expect(h).toContain("<title>Empathic hub</title>");
  expect(h).not.toContain("Last seen");
  // the facts the page exists for, for the fixture's alpha: wip vs main, extras, Bobby's projection branch, the worktree
  expect(h).toContain("2 commits ahead of and 1 commit behind origin/main");
  expect(h).toContain("<li>cake-cut/one</li>");
  expect(h).toContain("alpha.wt on wt-branch");
  expect(h).toContain(`<a href="https://github.com/empathic/alpha">alpha on GitHub</a>`);
  expect(h).not.toContain(">On GitHub<");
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
  expect(h).toContain("<h3>alpha: dirty</h3>");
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
  expect(h).toContain("<h3>alpha: dirty</h3>");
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
  expect(await (await h(new Request("http://x/"))).text()).toContain("<h3>alpha: dirty</h3>");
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

// reasons default to just the status (the collector derives both; the page only reads them)
const repo = (name: string, o: any = {}) => ({ reasons: [o.status ?? "no-wip"], ...repo0(name, o) });
const repo0 = (name: string, o: any = {}) => ({
  name, path: `/r/${name}`, github: `https://github.com/empathic/${name}`, defaultBranch: "main", branch: "main", head: "abc1234", lastCommit: OBSERVED,
  wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null },
  uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "no-wip", blockedBy: null, ...o,
});
const wipLevel = { local: true, origin: true, aheadOfMain: 0, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 };
const withRepos = (repos: any[]) => ({ ...JSON.parse(goldenRaw), repos });
const section = (h: string, title: string) => h.split(`<h3>${title}</h3>`)[1]?.split(/<h[123]>/)[0] ?? "";

test("a repository with no wip branch and nothing else is not 'needing attention'; an absent wip counts only beside something to act on", () => {
  const quiet = [repo("q1"), repo("q2", { wip: wipLevel, branch: "wip/bdelanghe", status: "clean", reasons: ["clean"] })];
  const h = render(withRepos(quiet), at(60), 900);
  expect(h).not.toContain("Needs attention");
  const s = section(h, "Nothing to report");
  expect(s).toContain("q1: on main, no wip branch.");
  expect(s).toContain("q2: on wip/bdelanghe, wip, level with main.");
  expect(s).toContain(`<a href="https://github.com/empathic/q1">q1 on GitHub</a>`);
  expect(count(s, /<li>/g)).toBe(2);
  expect(h).not.toContain("<h3>q1</h3>");
  // each real thing to act on turns it into a section of its own, and a missing wip is then said as well
  const cases: [any, string, string][] = [
    [{ status: "dirty", uncommitted: 2 }, "dirty", "<li>2 uncommitted files</li><li>no local wip branch</li>"],
    [{ status: "extra-branches", otherRemoteBranchesByBobby: ["y"] }, "extra branches", "1 other origin branch by Bobby"],
    [{ status: "ahead", wip: { ...wipLevel, aheadOfMain: 3 }, branch: "wip/bdelanghe" }, "ahead", "wip is 3 commits ahead of main"],
    [{ status: "needs-rebase", wip: { ...wipLevel, behindMain: 1 }, branch: "wip/bdelanghe" }, "needs rebase", "wip is 1 commit behind main"],
    [{ status: "off-wip", wip: { ...wipLevel, aheadOfMain: 2 }, branch: "main" }, "off wip", "checked out on main, not wip/bdelanghe"],
    [{ status: "unpushed", wip: { ...wipLevel, aheadOfOrigin: 2 }, branch: "wip/bdelanghe" }, "unpushed", "wip is 2 commits ahead of origin&#39;s copy of it, not pushed"],
    [{ status: "unpushed", wip: { ...wipLevel, origin: false, aheadOfMain: 1 }, branch: "wip/bdelanghe" }, "unpushed", "wip branch not on origin, not pushed"],
    [{ status: "blocked", blockedBy: "Alex reviews the cut", reasons: ["blocked"] }, "blocked", "<li>blocked: Alex reviews the cut</li>"],
  ];
  for (const [o, label, said] of cases) {
    const x = render(withRepos([repo("busy", o)]), at(60), 900);
    expect(x).toContain(`<h3>busy: ${label}</h3>`);
    expect(x).toContain(said);
    expect(x).not.toContain("Nothing to report");
  }
});

test("the Summary rolls the statuses up, blocked first with the reason, and each line names its repositories", () => {
  const h = render(withRepos([
    repo("a", { status: "needs-rebase", reasons: ["needs-rebase"] }), repo("b", { status: "needs-rebase", reasons: ["needs-rebase"] }),
    repo("c", { status: "blocked", reasons: ["blocked"], blockedBy: "wait for <Alex>" }), repo("d", { status: "clean", reasons: ["clean"] }), repo("e"),
  ]), at(60), 900);
  const lines = [...h.split("<h2>Summary</h2>")[1].split("<h2>")[0].matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
  expect(lines).toEqual([`5 repositories under ${golden.root}`, "Blocked (1): c (wait for &lt;Alex&gt;)", "Needs rebase (2): a, b", "No wip (1): e", "Clean (1): d"]);
  expect(h).toContain("<h3>c: blocked</h3>");
  expect(h).toContain("<h3>a: needs rebase</h3>");
});

test("the roll-up lists a repository under every reason, blocked first, a line only when non-empty; the heading keeps the first", () => {
  const h = render(withRepos([
    repo("lobby", { status: "dirty", reasons: ["dirty", "needs-rebase", "ahead"], uncommitted: 1, wip: { ...wipLevel, behindMain: 2, aheadOfMain: 1 } }),
    repo("toolpath", { status: "needs-rebase", reasons: ["needs-rebase"], wip: { ...wipLevel, behindMain: 1 } }),
    repo("galaxy", { status: "blocked", reasons: ["blocked", "unpushed"], blockedBy: "Find who grants write", wip: { ...wipLevel, aheadOfOrigin: 1 } }),
  ]), at(60), 900);
  const lines = [...h.split("<h2>Summary</h2>")[1].split("<h2>")[0].matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
  expect(lines).toEqual([`3 repositories under ${golden.root}`, "Blocked (1): galaxy (Find who grants write)", "Dirty (1): lobby", "Needs rebase (2): lobby, toolpath", "Unpushed (1): galaxy", "Ahead (1): lobby"]);
  expect(h).toContain("<h3>lobby: dirty</h3>");
  // sections run in status order: blocked, then dirty, then needs rebase
  expect(h.indexOf("<h3>galaxy: blocked</h3>")).toBeLessThan(h.indexOf("<h3>lobby: dirty</h3>"));
  expect(h.indexOf("<h3>lobby: dirty</h3>")).toBeLessThan(h.indexOf("<h3>toolpath: needs rebase</h3>"));
});

test("PUT /tree refuses a payload whose status contradicts its reasons or blockedBy", async () => {
  const bad = JSON.parse(goldenRaw); bad.repos[0].status = "blocked"; bad.repos[0].reasons = ["blocked", "dirty"]; bad.repos[0].blockedBy = null;
  const r = await mk(fresh())(put(JSON.stringify(bad)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("blockedBy");
});

test("reasons are a short list, never a comma-joined sentence", () => {
  const h = render(withRepos([repo("g", { status: "blocked", reasons: ["blocked", "ahead"], blockedBy: "Find who pushes it.", wip: { ...wipLevel, aheadOfMain: 4 }, branch: "wip/bdelanghe" })]), at(60), 900);
  expect(h).toContain("<li>blocked: Find who pushes it.</li><li>wip is 4 commits ahead of main</li>");
  expect(h).not.toContain("it., wip");
});

test("a quiet repository with other local branches names them, five at most, then 'and N more' as plain text", () => {
  const few = render(withRepos([repo("q", { status: "clean", otherLocalBranches: ["b1", "b2"] })]), at(60), 900);
  expect(few).toContain("2 other local branches: b1, b2");
  const many = render(withRepos([repo("q", { status: "clean", otherLocalBranches: ["b1", "b2", "b3", "b4", "b5", "b6", "b7"] })]), at(60), 900);
  expect(many).toContain("7 other local branches: b1, b2, b3, b4, b5 and 2 more");
  expect(many).not.toContain("b6");
});

test("cake cut says yes, no or unknown", () => {
  const h = render(withRepos([repo("p", { status: "dirty", uncommitted: 1, cake: true }), repo("q", { status: "dirty", uncommitted: 1, cake: false })]), at(60), 900);
  expect(h).toContain("Cake cut: yes.");
  expect(h).toContain("Cake cut: no.");
});

test("repositories with something to act on come first; the quiet ones are one plain list under one heading, no toggles", () => {
  const h = render(withRepos([repo("a-quiet"), repo("b-busy", { uncommitted: 1, status: "dirty" }), repo("c-quiet")]), at(60), 900);
  expect(h.indexOf("<h3>b-busy: dirty</h3>")).toBeLessThan(h.indexOf("<h3>Nothing to report</h3>"));
  expect(count(h, /<h3>Nothing to report<\/h3>/g)).toBe(1);
  expect(section(h, "Nothing to report")).toMatch(/^<ul><li>a-quiet:.*<\/li><li>c-quiet:.*<\/li><\/ul>$/);
  expect(h).not.toMatch(/<details|<summary|hidden/i);
  // all busy: no quiet heading
  expect(render(withRepos([repo("z", { uncommitted: 1, status: "dirty" })]), at(60), 900)).not.toContain("Nothing to report");
});

test("link text names the repository; a goal document link says Document, or 'Planning topic' for Zulip", () => {
  const g = withRepos([repo("one"), repo("two", { uncommitted: 1, status: "dirty" })]);
  g.goals = { status: "ok", note: "", items: [
    { id: "goal:a", name: "Alpha goal", status: null, account: null, owner: null, next: null, doc: "https://example.test/doc/a.md", observedAt: null, why: ["cycle"] },
    { id: "goal:b", name: "Bravo goal", status: null, account: null, owner: null, next: null, doc: "https://empathic.zulipchat.com/#narrow/stream/1-x/topic/y", observedAt: null, why: ["cycle"] },
  ] };
  const h = render(g, at(60), 900);
  expect(h).toContain(`<a href="https://github.com/empathic/one">one on GitHub</a>`);
  expect(h).toContain(`<a href="https://github.com/empathic/two">two on GitHub</a>`);
  expect(h).toContain(`<a href="https://example.test/doc/a.md">Document</a>`);
  expect(h).toContain(`<a href="https://empathic.zulipchat.com/#narrow/stream/1-x/topic/y">Planning topic</a>`);
  expect(h).not.toMatch(/>https?:\/\//);
});

test("uncommitted null (git status timed out) renders as 'unknown', not 0, and the schema accepts it", () => {
  const g = withRepos([repo("slow", { uncommitted: null, problems: ["could not read status"], status: "unreadable" })]);
  const h = render(g, at(60), 900);
  expect(h).toContain("Uncommitted files: unknown.");
  expect(h).not.toContain("Uncommitted files: 0");
  // an unreadable repository has its own section with the problem text, and is never in the quiet list
  expect(h).toContain("<h3>slow: unreadable</h3>");
  expect(h).toContain("<li>unreadable: could not read status</li>");
  expect(h).not.toContain("Nothing to report");
  const schema = JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8"));
  expect(empHubProblems(schema, g)).toEqual([]);
});

test("the schema bounds list sizes and string length, and the vendored schema is the home one", async () => {
  const schema = JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8"));
  expect(empHubProblems(schema, withRepos(Array.from({ length: 501 }, (_, i) => repo(`r${i}`)))).join()).toContain("more than 500 items");
  expect(empHubProblems(schema, withRepos([repo("x".repeat(2001))])).join()).toContain("longer than 2000");
  expect(empHubProblems(schema, withRepos([repo("x", { head: "x".repeat(2000) })]))).toEqual([]);
  const state = fresh(), h = mk(state);
  expect((await h(put(JSON.stringify(withRepos([repo("x".repeat(2001))]))))).status).toBe(422);
});

test("every response carries X-Content-Type-Options: nosniff", async () => {
  const h = mk(fresh());
  for (const u of ["/", "/healthz", "/nope", "/tree"]) expect((await h(new Request(`http://x${u}`))).headers.get("x-content-type-options")).toBe("nosniff");
});

test("HEAD / answers like GET / (status and headers) without a body", async () => {
  const state = fresh(), h = mk(state);
  await h(put(goldenRaw));
  const get = await h(new Request("http://x/"));
  const head = await h(new Request("http://x/", { method: "HEAD" }));
  expect(head.status).toBe(200);
  expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
  expect(head.headers.get("content-security-policy")).toBe(get.headers.get("content-security-policy"));
  expect(head.headers.get("x-content-type-options")).toBe("nosniff");
  expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(await get.text())));
  expect(await head.text()).toBe("");
});

test("page() itself throws on a shape it cannot take (the PUT render check and the notice page rely on it)", () => {
  expect(() => page({ observedAt: OBSERVED, host: "h", repos: null }, at(0), 900)).toThrow();
});

// ---- goals surface: groups, labelled text nodes, Context and Meetings sections
const goal = (o: any) => ({ id: "goal:x", name: "X", status: "open", account: "work", owner: "bobby", next: "do x", doc: null, observedAt: "2026-11-30T19:00:00Z", repo: null, why: ["surface"], ...o });
const withGoals = (items: any[], extra: any = {}) => { const g = JSON.parse(goldenRaw); g.goals = { status: "ok", note: "", items }; delete g.meetings; delete g.meetingsStatus; return Object.assign(g, extra); };
const h2section = (h: string, name: string) => (h.split(`<h2>${name}</h2>`)[1] ?? "").split("<h2>")[0];

test("goals are grouped under a heading per status group, in the payload's order; each item has the labelled nodes and no other text", () => {
  const h = render(withGoals([
    goal({ id: "goal:p", name: "P", status: "in-progress", priority: 1, repo: "clax", doc: "https://example.test/p.md", context: "said p" }),
    goal({ id: "goal:o", name: "O", status: "open" }),
    goal({ id: "goal:b", name: "B", status: "blocked", next: null }),
    goal({ id: "goal:w", name: "W", status: "waiting-on-bobby" }),
    goal({ id: "goal:d", name: "D", status: "done" }),
  ]), at(60), 900);
  const goals = h2section(h, "Goals");
  expect([...goals.matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1])).toEqual(["In progress", "Open", "Blocked", "Other status", "Done"]);
  const p = goals.split("<h3>Open</h3>")[0];
  expect(p).toContain(`<li id="goal-p"><p>Goal (the outcome wanted): P</p><p>Next: do x</p><p>Facts: Owner: bobby. Priority: 1. Repository: clax. Observed: <time datetime="2026-11-30T19:00:00Z">30 Nov 2026, 19:00 UTC</time>.</p><p><a href="https://example.test/p.md">Document</a> <a href="#context-p">Context</a></p></li>`);
  expect(goals).toContain("Next: none recorded.");
  expect(goals).toContain("Facts: Status: waiting-on-bobby. Owner: bobby.");
  expect(goals).toContain("Facts: Status: done. Owner: bobby.");
  expect(goals).not.toContain("Facts: Status: open");
  // no link to a context that does not exist
  expect(goals.split('<li id="goal-o">')[1].split("</li>")[0]).not.toContain("#context-");
});

test("a payload without the new fields (an older collector) renders with Goals and no Meetings or Context section", () => {
  const g = JSON.parse(goldenRaw); delete g.meetings; delete g.meetingsStatus;
  for (const x of g.goals.items) { delete x.priority; delete x.context; delete x.surface; }
  expect(empHubProblems(JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8")), g)).toEqual([]);
  const h = render(g, at(60), 900);
  expect([...h.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Summary", "Goals", "Repositories", "Other directories", "Links"]);
  expect(h).toContain("Goal (the outcome wanted):");
  expect(h).not.toContain("Priority:");
  expect(h).not.toContain(">Context<");
});

test("a payload with context and meetings renders the Context section, the Meetings section, and the links between them and the goals", () => {
  const h = render(JSON.parse(goldenRaw), at(60), 900);
  const goalId = golden.goals.items.find((x: any) => x.context).id as string;
  const slug = goalId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^goal-/, "");
  // Meetings come before Context, both after Links
  expect(h.indexOf("<h2>Links</h2>")).toBeLessThan(h.indexOf("<h2>Meetings</h2>"));
  expect(h.indexOf("<h2>Meetings</h2>")).toBeLessThan(h.indexOf("<h2>Context</h2>"));
  const ctx = h2section(h, "Context");
  expect(ctx).toContain(`<h3 id="context-${slug}">`);
  expect(ctx).toContain(`<blockquote><p>`);
  expect(ctx).toContain(`<a href="#goal-${slug}">Back to the goal</a>`);
  expect(h2section(h, "Goals")).toContain(`<a href="#context-${slug}">Context</a>`);
  const m = h2section(h, "Meetings");
  expect(m).toContain("<h3>Cycle Planning</h3>");
  expect(m).toContain("<p>Date: <time datetime=\"2026-11-30T13:00:00-05:00\">30 Nov 2026, 18:00 UTC</time></p>");
  expect(m).toContain(">Notes</a>");
  expect(m).toContain(">Recording</a>");
  expect(m).toMatch(/<a href="#goal-cycle-2026-11-30-claxbot-ability-to-pay">/);
  // every in-page link has its target
  for (const [, id] of h.matchAll(/href="#([^"]+)"/g)) expect(h).toContain(`id="${id}"`);
});

test("context, a meeting's text and a goal's text with HTML metacharacters are escaped, and a bad meeting URL is no link", () => {
  const evil = `<script>alert(1)</script> & "q" 'a' <img src=x onerror=1>`;
  const g = withGoals([goal({ id: "goal:e", name: evil, context: evil, next: evil })], {
    meetings: [{ id: "meeting:e", name: evil, startTime: null, summary: evil, notesUrl: "javascript:alert(1)", recordingUrl: null, goals: ["goal:e", "goal:gone"] }],
    meetingsStatus: { status: "ok", note: "" },
  });
  const h = render(g, at(60), 900);
  expect(h).not.toMatch(/<script|<img|href="javascript/);
  expect(h2section(h, "Context")).toContain("<blockquote><p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot; &#39;a&#39; &lt;img src=x onerror=1&gt;</p></blockquote>");
  expect(h2section(h, "Meetings")).toContain("Date: unknown");
  expect(h2section(h, "Meetings")).toContain("<li>goal:gone</li>");
  expect(empHubProblems(JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8")), g)).toEqual([]);
});

test("a meetings read that failed says so under Meetings and leaves the goals", () => {
  const g = JSON.parse(goldenRaw); g.meetings = []; g.meetingsStatus = { status: "unavailable", note: "facto answered 503" };
  const h = render(g, at(60), 900);
  expect(h2section(h, "Meetings")).toContain("Meetings could not be read this time: facto answered 503.");
  expect(h2section(h, "Goals")).toContain("Goal (the outcome wanted):");
});

test("PUT /tree accepts a payload with the new fields and one without, and rejects a wrong-typed priority", async () => {
  const state = fresh(), h = mk(state);
  expect((await h(put(goldenRaw))).status).toBe(200);
  const old = JSON.parse(goldenRaw); delete old.meetings; delete old.meetingsStatus; for (const x of old.goals.items) { delete x.priority; delete x.context; delete x.surface; }
  expect((await h(put(JSON.stringify(old)))).status).toBe(200);
  const bad = JSON.parse(goldenRaw); bad.goals.items[0].priority = "high";
  expect((await h(put(JSON.stringify(bad)))).status).toBe(422);
});

// ---- health: the one-branch rule
const okHealth = { branches: 1, extraBranches: [], extraBranchCount: 0, worktrees: 1, stashes: 0, dirty: 0, onBranch: "wip/bdelanghe", wipAhead: 1, wipBehind: 0, wipPushed: true, ok: true };
const withHealth = (hs: Record<string, any>) => {
  const g = JSON.parse(goldenRaw);
  g.repos = Object.entries(hs).map(([name, h]) => ({ ...g.repos[0], name, github: null, wip: { ...g.repos[0].wip, local: true, origin: true }, health: { ...okHealth, ...h, ok: Object.keys(h).length === 0 } }));
  return g;
};

test("health: the Summary counts repositories that pass; Needs attention lists each failing repository with its specific facts, then those that pass", () => {
  const g = withHealth({
    healthy: {},
    extra: { branches: 4, extraBranches: ["a", "b"], extraBranchCount: 2 },
    stashed: { stashes: 3 },
    worktree: { worktrees: 3 },
    dirty: { dirty: 4 },
    behind: { wipBehind: 4 },
    unpushed: { wipPushed: false },
    off: { onBranch: "main" },
  });
  const h = render(g, at(60), 900);
  expect(h2section(h, "Summary")).toContain("<li>One-branch rule: 1 of 8 repositories pass</li>");
  const repos = h2section(h, "Repositories");
  const need = repos.split("<h3>Needs attention</h3>")[1].split("<h3>")[0];
  expect(need).toContain("<li>extra: fails the one-branch rule: 2 extra branches: a, b</li>");
  expect(need).toContain("<li>stashed: fails the one-branch rule: 3 stashes</li>");
  expect(need).toContain("<li>worktree: fails the one-branch rule: 2 extra worktrees</li>");
  expect(need).toContain("<li>dirty: fails the one-branch rule: 4 uncommitted files</li>");
  expect(need).toContain("<li>behind: fails the one-branch rule: 4 behind main</li>");
  expect(need).toContain("<li>unpushed: fails the one-branch rule: wip not pushed</li>");
  expect(need).toContain("<li>off: fails the one-branch rule: checked out on main, not wip/bdelanghe</li>");
  expect(need).not.toContain("healthy");
  expect(repos.split("<h3>Passes the one-branch rule</h3>")[1].split("<h3>")[0]).toBe("<ul><li>healthy: passes</li></ul>");
  expect(repos.indexOf("<h3>Needs attention</h3>")).toBeLessThan(repos.indexOf("<h3>Passes the one-branch rule</h3>"));
  expect(empHubProblems(JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8")), g)).toEqual([]);
});

test("health: all repositories passing says so; a payload without health (an older collector) still validates and renders with no rule line", () => {
  const all = render(withHealth({ one: {}, two: {} }), at(60), 900);
  expect(h2section(all, "Summary")).toContain("One-branch rule: 2 of 2 repositories pass");
  expect(all).toContain("No repository fails the one-branch rule.");
  const old = JSON.parse(goldenRaw); for (const r of old.repos) delete r.health;
  expect(empHubProblems(JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8")), old)).toEqual([]);
  const h = render(old, at(60), 900);
  expect(h).not.toContain("One-branch rule");
  expect(h).not.toContain("<h3>Needs attention</h3>");
  expect(h).toContain("<h3>alpha: dirty</h3>");
});

test("health: the golden carries health from the collector, and alpha fails it for the reasons the fixture has", () => {
  expect(golden.repos.every((r: any) => r.health && typeof r.health.ok === "boolean")).toBe(true);
  const h = render(golden, at(60), 900);
  expect(h).toContain("<li>alpha: fails the one-branch rule: ");
  expect(h).toMatch(/One-branch rule: 0 of 2 repositories pass/);
});
