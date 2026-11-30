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
  expect([...h.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(["Summary", "Goals", "Repositories", "Other directories", "Links"]);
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

test("link text names the repository; a goal document link uses the goal name, or 'Planning topic' for Zulip", () => {
  const g = withRepos([repo("one"), repo("two", { uncommitted: 1, status: "dirty" })]);
  g.goals = { status: "ok", note: "", items: [
    { id: "goal:a", name: "Alpha goal", status: null, account: null, owner: null, next: null, doc: "https://example.test/doc/a.md", observedAt: null, why: ["cycle"] },
    { id: "goal:b", name: "Bravo goal", status: null, account: null, owner: null, next: null, doc: "https://empathic.zulipchat.com/#narrow/stream/1-x/topic/y", observedAt: null, why: ["cycle"] },
  ] };
  const h = render(g, at(60), 900);
  expect(h).toContain(`<a href="https://github.com/empathic/one">one on GitHub</a>`);
  expect(h).toContain(`<a href="https://github.com/empathic/two">two on GitHub</a>`);
  expect(h).toContain(`<a href="https://example.test/doc/a.md">Alpha goal</a>`);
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
