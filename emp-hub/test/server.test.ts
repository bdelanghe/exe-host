// bun test emp-hub/test: the emp-hub page host on a golden payload (the collector's own output, vendored from bdelanghe/home). Run: cd emp-hub && bun test
// This cut is five routes only: / (Home), /cycle[/N], /goal/<slug> (cycle or blocked goals only), /repo/<slug> (needing-attention repos only),
// /more[/N] (Home's overflow). Checks: a crawl from "/" follows every door, resolving each to 200, with exactly one h1, a title, at most six things,
// no dead ends; precedence and the "More" door; nothing-needs-you; every other route (quiet repo, non-cycle open goal, /repos, /goals, /meetings,
// /links) is 404; duplicate repository names are both reachable; pagination boundaries; escaping; the stale/no-data notices; an older-collector
// payload never throws; PUT /tree's contract is unchanged.
// The pulse (/pulse[/N], /pulse/{repos,people,kinds}[/N], /pulse/{repo,person,kind}/<slug>[/N]) is tested at the end: the golden's pulse holds
// invented events only (people ana-example, ben-example, fixture-bot[bot]; repositories alpha and beta).
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, handler, render } from "../server.ts";
import { changelingDiffLink, crawlAll, factoRepoLink, parseRoute, renderRoute } from "../render.ts";
import { empHubProblems } from "../vendor/schema-check.ts";

const here = import.meta.dir;
const goldenRaw = readFileSync(join(here, "golden.json"), "utf8");
const golden = JSON.parse(goldenRaw);
const OBSERVED = golden.observedAt as string; // 2026-11-30T20:00:00.000Z
const at = (s: number) => Date.parse(OBSERVED) + s * 1000;
const fresh = () => mkdtempSync(join(tmpdir(), "emp-hub-state-"));
const mk = (state: string, o: { owner?: string; now?: number; max?: number } = {}) =>
  handler({ ...config({ CYCLE_LIVE: "1", STATE: state, OWNER_LOGIN: o.owner ?? "owner@github", MAX_BYTES: String(o.max ?? 2097152) }, () => o.now ?? at(60)) });
const put = (body: string, login: string | null = "owner@github") => new Request("http://x/tree", { method: "PUT", body, headers: login ? { "tailscale-user-login": login } : {} });
const count = (h: string, re: RegExp) => (h.match(re) ?? []).length;

// ---- the crawl: start at "/", follow every internal href, render it, assert no dead end, one h1, at most six things, a <title>.
type Screen = { path: string; html: string };
function crawl(tree: any, nowMs: number, staleAfter: number): Screen[] {
  const seen = new Set<string>(["/"]);
  const queue: string[] = ["/"];
  const screens: Screen[] = [];
  while (queue.length) {
    const path = queue.shift()!;
    const { status, html } = renderRoute(tree, path, nowMs, staleAfter);
    expect(status, `door ${path} must resolve to a 200 screen, not a dead end`).toBe(200);
    expect(count(html, /<h1[^>]*>/g), `${path}: exactly one h1`).toBe(1);
    expect(count(html, /<title>/g), `${path}: exactly one title`).toBe(1);
    expect(count(html, /<li class="thing">/g), `${path}: at most six things`).toBeLessThanOrEqual(6);
    expect(html, `${path}: no details/summary/accordion/toggle/script`).not.toMatch(/<details|<summary|aria-expanded|aria-controls|<button|<script|<input|show more/i);
    screens.push({ path, html });
    for (const m of html.matchAll(/href="(\/[^"]*)"/g)) if (!seen.has(m[1])) { seen.add(m[1]); queue.push(m[1]); }
  }
  // every link text on a given screen is unique and non-empty
  for (const s of screens) {
    const texts = [...s.html.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
    expect(new Set(texts).size, `${s.path}: link text repeats: ${texts.join(" | ")}`).toBe(texts.length);
    for (const t of texts) expect(t.length, `${s.path}: a link with empty text`).toBeGreaterThan(0);
  }
  return screens;
}

test("the crawl from / resolves every door, one h1 and a title per screen, at most six things, no dead ends", () => {
  const screens = crawl(golden, at(60), 900);
  expect(screens.length).toBeGreaterThan(0);
});

test("Home never exceeds six things, in precedence order: blocked goals and needing-attention repositories first, then this cycle's goals owned by the hub owner", () => {
  const g = JSON.parse(goldenRaw);
  // alpha fails the one-branch rule already (golden); add a blocked goal and make both cycle goals owned by "bobby" (golden's cycle goals are owned by bobby)
  g.goals.items.push({ id: "goal:blocked1", name: "Blocked goal", status: "blocked", account: "work", owner: "bobby", next: "unblock", doc: null, observedAt: OBSERVED, repo: null, why: [] });
  const h = renderRoute(g, "/", at(60), 900).html;
  expect(count(h, /<li class="thing">/g)).toBeLessThanOrEqual(6);
  const order = [...h.matchAll(/<li class="thing">[\s\S]*?<b>([^<]+)<\/b>/g)].map((m) => m[1]);
  // blocked goal and the failing repo (precedence a) come before the cycle goals (precedence b)
  expect(order.indexOf("Blocked goal")).toBeLessThan(order.indexOf("alpha"));
  expect(order.indexOf("alpha")).toBeLessThan(order.findIndex((o) => o.startsWith("Cycle")));
});

test("more than six needing items: Home shows five doors plus a 'More' door, and /more lists the rest, paged at six", () => {
  const g = JSON.parse(goldenRaw);
  for (let i = 0; i < 8; i++) g.repos.push({ name: `blocked${i}`, path: `/r/b${i}`, github: null, defaultBranch: "main", branch: "main", head: "a", lastCommit: OBSERVED, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "blocked", reasons: ["blocked"], blockedBy: "waiting" });
  const h = renderRoute(g, "/", at(60), 900).html;
  expect(count(h, /<li class="thing">/g)).toBe(6);
  expect(h).toContain(">More<");
  expect(h).toMatch(/More.*\d+ others/s);
  const more = renderRoute(g, "/more", at(60), 900);
  expect(more.status).toBe(200);
  expect(count(more.html, /<li class="thing">/g)).toBe(6);
  const screens = crawl(g, at(60), 900);
  expect(screens.some((s) => s.path === "/more/2")).toBe(true);
});

test("when nothing needs him and he owns no cycle goal, Home says so and has no action doors", () => {
  const g = JSON.parse(goldenRaw);
  for (const r of g.repos) { delete r.health; r.status = "clean"; r.reasons = ["clean"]; r.blockedBy = null; }
  g.goals.items = [];
  const h = renderRoute(g, "/", at(60), 900).html;
  expect(h).toContain("Nothing needs you right now.");
  expect(h).not.toContain('class="door"');
});

test("a quiet repository, a non-cycle open goal, and the removed routes (/repos, /goals, /meetings, /links) are all 404", () => {
  const g = JSON.parse(goldenRaw);
  g.repos[1].health = { branches: 1, extraBranches: [], extraBranchCount: 0, worktrees: 1, stashes: 0, dirty: 0, onBranch: "wip/bdelanghe", wipAhead: 0, wipBehind: 0, wipPushed: true, ok: true };
  g.repos[1].status = "clean"; g.repos[1].reasons = ["clean"];
  g.goals.items.push({ id: "goal:open1", name: "Open non-cycle goal", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: [] });
  expect(renderRoute(g, "/repo/beta", at(60), 900).status).toBe(404);
  expect(renderRoute(g, "/goal/open1", at(60), 900).status).toBe(404);
  for (const p of ["/repos", "/goals", "/meetings", "/links", "/repos/quiet", "/goals/open"]) expect(renderRoute(g, p, at(60), 900).status, p).toBe(404);
});

test("two repositories sharing a name both get their own slug and are both reachable, independently", () => {
  const g = JSON.parse(goldenRaw);
  g.repos = [
    { name: "dup", path: "/r/dup1", github: "https://github.com/empathic/dup1", defaultBranch: "main", branch: "main", head: "a", lastCommit: OBSERVED, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "dirty", reasons: ["dirty"], blockedBy: null, uncommitted2: undefined },
    { name: "dup", path: "/r/dup2", github: "https://github.com/empathic/dup2", defaultBranch: "main", branch: "main", head: "b", lastCommit: OBSERVED, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "blocked", reasons: ["blocked"], blockedBy: "ask" },
  ];
  delete g.repos[0].uncommitted2;
  g.repos[0].uncommitted = 3;
  const r1 = renderRoute(g, "/repo/dup", at(60), 900);
  const r2 = renderRoute(g, "/repo/dup-2", at(60), 900);
  expect(r1.status).toBe(200);
  expect(r2.status).toBe(200);
  expect(r1.html).toContain("github.com/empathic/dup1");
  expect(r2.html).toContain("github.com/empathic/dup2");
  expect(r1.html).not.toContain("dup2");
  // crawlAll (the PUT check) must reach both, not just the first (href dedup must not collide the two distinct routes)
  const visited = crawlAll(g, at(60), 900);
  expect(visited).toContain("/repo/dup");
  expect(visited).toContain("/repo/dup-2");
});

test("the crawl reaches every cycle goal, every blocked goal, and every needing-attention repository, and no screen exists for anything else", () => {
  const g = JSON.parse(goldenRaw);
  g.goals.items.push({ id: "goal:quiet-open", name: "Quiet open goal", status: "open", account: "work", owner: "nobody", next: null, doc: null, observedAt: OBSERVED, repo: null, why: [] });
  const screens = crawl(g, at(60), 900);
  const paths = new Set(screens.map((s) => s.path));
  const cycleGoals = g.goals.items.filter((x: any) => Array.isArray(x.why) && x.why.includes("cycle"));
  for (const cg of cycleGoals) expect([...paths].some((p) => p.startsWith("/goal/"))).toBe(true);
  expect([...paths].filter((p) => p.startsWith("/goal/")).length).toBe(cycleGoals.length); // golden has no non-cycle blocked goal
  for (const r of g.repos) {
    const needs = (r.health && !r.health.ok) || ["blocked", "unreadable", "dirty", "needs-rebase"].includes(r.status);
    expect(paths.has(`/repo/${r.name}`), `${r.name} needs=${needs}`).toBe(needs);
  }
  expect(paths.has("/goal/quiet-open")).toBe(false);
});

test("pagination boundaries: six cycle goals has no next page; seven makes a second page of one; zero cycle goals renders an empty /cycle (page 1)", () => {
  const mkGoal = (i: number) => ({ id: `goal:g${i}`, name: `Goal ${i}`, status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: i });
  const six = JSON.parse(goldenRaw); six.goals.items = Array.from({ length: 6 }, (_, i) => mkGoal(i + 1));
  const r6 = renderRoute(six, "/cycle", at(60), 900);
  expect(r6.html).not.toContain("Next:");
  expect(renderRoute(six, "/cycle/2", at(60), 900).status).toBe(404);

  const seven = JSON.parse(goldenRaw); seven.goals.items = Array.from({ length: 7 }, (_, i) => mkGoal(i + 1));
  expect(renderRoute(seven, "/cycle", at(60), 900).html).toContain("Next:");
  const r7b = renderRoute(seven, "/cycle/2", at(60), 900);
  expect(r7b.status).toBe(200);
  expect(count(r7b.html, /<li class="thing">/g)).toBe(1);
  expect(renderRoute(seven, "/cycle/3", at(60), 900).status).toBe(404);

  const zero = JSON.parse(goldenRaw); zero.goals.items = [];
  expect(renderRoute(zero, "/cycle", at(60), 900).status).toBe(200);
  expect(renderRoute(zero, "/", at(60), 900).html).toContain("This cycle: 0 goals");
});

test("canonical page numbers only: /cycle/1, /cycle/0, a leading zero, or a non-digit page is 404; a trailing slash is 404", () => {
  for (const p of ["/cycle/1", "/cycle/0", "/cycle/01", "/cycle/abc", "/cycle/-1", "/cycle/"]) expect(renderRoute(golden, p, at(60), 900).status, p).toBe(404);
});

test("every value is escaped, an internal door is percent-encoded and round-trips, and only http(s) becomes an external link", () => {
  const evil = JSON.parse(goldenRaw);
  evil.repos[0].name = `<img src=x onerror=alert(1)>`;
  evil.repos[0].github = "javascript:alert(1)";
  evil.repos[0].branch = `"><script>x</script>`;
  evil.goals.items[0].name = "<b>n</b>";
  evil.goals.items[0].doc = "javascript:alert(2)";
  const screens = crawl(evil, at(60), 900);
  for (const s of screens) {
    expect(s.html).not.toContain("<img");
    expect(s.html).not.toContain("<script");
    expect(s.html).not.toContain("<b>n</b>");
    expect(s.html).not.toMatch(/href="javascript/);
  }
  // the repository's route is a derived, URL-safe slug (never the raw, dangerous name); its screen still escapes the name wherever it is displayed
  const repoScreen = screens.find((s) => s.path.startsWith("/repo/") && s.path !== "/repo/beta")!;
  expect(repoScreen.path).not.toMatch(/[<>]/);
  expect(repoScreen.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
});

test("a decode failure on a route segment is a 404, not a crash", () => {
  expect(renderRoute(golden, "/repo/%E0%A4%A", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/goal/%", at(60), 900).status).toBe(404);
});

test("a stale payload shows a short 'Last seen' notice on Home and on a goal screen; a fresh one does not", () => {
  for (const p of ["/", "/cycle"]) {
    const stale = renderRoute(golden, p, at(901), 900);
    expect(stale.html, p).toContain(`Last seen <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time>, 15 minutes ago`);
    expect(stale.html).toContain(`role="status"`);
    expect(renderRoute(golden, p, at(900), 900).html).not.toContain("Last seen");
  }
});

test("no data (missing, unreadable or unrenderable) shows 'Last seen', not a blank or error page, on any route", async () => {
  expect(renderRoute(null, "/", at(0), 900).html).toContain("Last seen: never");
  expect(renderRoute(null, "/cycle", at(0), 900).html).toContain("Last seen: never");
  const state = fresh();
  const r = await mk(state)(new Request("http://x/"));
  expect(r.status).toBe(200);
  expect(await r.text()).toContain("Last seen: never");
  writeFileSync(join(state, "tree.json"), "{ not json");
  expect(await (await mk(state)(new Request("http://x/"))).text()).toContain("Last seen: never");
  writeFileSync(join(state, "tree.json"), JSON.stringify({ observedAt: OBSERVED, host: "phobos", repos: null }));
  const h = await (await mk(state)(new Request("http://x/"))).text();
  expect(h).toContain("Last seen");
  expect(h).toContain("could not be rendered");
  expect(h).toContain("<h1>Empathic hub</h1>");
});

test("an unknown route is its own 404 screen with a door to Home", () => {
  const r = renderRoute(golden, "/nope", at(60), 900);
  expect(r.status).toBe(404);
  expect(count(r.html, /<h1[^>]*>/g)).toBe(1);
  expect(r.html).toContain("<title>Not found</title>");
  expect(r.html).toContain(`href="/"`);
});

test("a goal or repository that does not exist, or is not eligible for a screen, is a 404", () => {
  expect(renderRoute(golden, "/goal/does-not-exist", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/repo/does-not-exist", at(60), 900).status).toBe(404);
});

test("parseRoute recognises exactly the five documented shapes", () => {
  expect(parseRoute("/")).toEqual({ k: "home" });
  expect(parseRoute("/cycle")).toEqual({ k: "cycle", page: 1 });
  expect(parseRoute("/cycle/2")).toEqual({ k: "cycle", page: 2 });
  expect(parseRoute("/goal/x")).toEqual({ k: "goal", slug: "x" });
  expect(parseRoute("/repo/x")).toEqual({ k: "repo", slug: "x" });
  expect(parseRoute("/more")).toEqual({ k: "more", page: 1 });
  expect(parseRoute("/more/2")).toEqual({ k: "more", page: 2 });
  expect(parseRoute("/repos")).toBeNull();
  expect(parseRoute("/goals")).toBeNull();
  expect(parseRoute("/meetings")).toBeNull();
  expect(parseRoute("/links")).toBeNull();
  expect(parseRoute("/repo/x/branches")).toBeNull();
});

test("a goal screen: Do next is the Next text, the document is the first door, then the meeting's notes door, then Back and Home", () => {
  const slug = "cycle-2026-11-30-widget-export-csv";
  const h = renderRoute(golden, `/goal/${slug}`, at(60), 900).html;
  const order = [...h.matchAll(/<li class="thing">[\s\S]*?<b>([^<]+)<\/b>/g)].map((m) => m[1]);
  expect(order[0]).toBe("Do next");
  expect(h).toContain("Scope first: read the widget docs");
  expect(h).toContain("Planning topic for");
  expect(h).toContain(`href="/cycle"`); // back goes to This cycle
  expect(h).toContain(`href="/"`); // Home
});

test("a goal's text dated later than the page's git reads says the record's clock is wrong, not just 'before'; older text still says how much older", () => {
  const g = JSON.parse(goldenRaw);
  g.goals.items = [
    { id: "goal:future", name: "Future", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: "2026-11-30T06:00:00Z", repo: null, why: ["cycle"] }, // old: 14h before at(0)
    { id: "goal:clock-wrong", name: "Clock wrong", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: "2026-11-30T20:05:00Z", repo: null, why: ["cycle"] }, // 5 min after at(0)'s git-read time
  ];
  const h0 = renderRoute(g, "/goal/future", at(0), 900).html;
  expect(h0).toContain("14 hours before this page's git reads");
  const h1 = renderRoute(g, "/goal/clock-wrong", at(0), 900).html;
  expect(h1).toContain("a time later than this page's git reads, so the record's clock is wrong");
  // a trivial lead (clock skew under a minute) is not an error
  const close = JSON.parse(goldenRaw);
  close.goals.items = [{ id: "goal:close", name: "Close", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: "2026-11-30T20:00:30Z", repo: null, why: ["cycle"] }];
  expect(renderRoute(close, "/goal/close", at(0), 900).html).not.toContain("clock is wrong");
});

test("a cycle goal is matched to the hub owner by an exact comma-split token, not a substring", () => {
  const g = JSON.parse(goldenRaw);
  g.goals.items = [
    { id: "goal:a", name: "A", status: "open", account: "work", owner: "Quinn Example", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: 1 },
    { id: "goal:b", name: "B", status: "open", account: "work", owner: "Quinn Example", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: 2 },
    // this owner string contains "Quinn Example" as a substring of a longer phrase, not as its own comma-split token: must not match
    { id: "goal:c", name: "C", status: "open", account: "work", owner: "Not Quinn Example At All", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: 3 },
    // this owner string has the real token alongside another, comma-separated: must match
    { id: "goal:d", name: "D", status: "open", account: "work", owner: "Zoe Sample, Quinn Example", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: 4 },
  ];
  const h = renderRoute(g, "/", at(60), 900).html;
  // hub owner derives to "Quinn Example" (3 occurrences: a, b, d); A, B and D are on Home; C is not
  const order = [...h.matchAll(/<li class="thing">[\s\S]*?<b>([^<]+)<\/b>/g)].map((m) => m[1]);
  expect(order).toContain("A");
  expect(order).toContain("B");
  expect(order).toContain("D");
  expect(order).not.toContain("C");
});

test("a goal with a related meeting that has notes gets a door straight to the external notes URL; no /meeting screen exists", () => {
  const g = JSON.parse(goldenRaw);
  const slug = "cycle-2026-11-30-widget-export-csv";
  const goalId = "goal:cycle-2026-11-30-widget-export-csv"; // a cycle goal in the golden, so it has a screen
  g.meetings = [{ id: "meeting:x", name: "Standup", startTime: OBSERVED, summary: "s", notesUrl: "https://docs.example.test/notes", recordingUrl: null, goals: [goalId] }];
  const h = renderRoute(g, `/goal/${slug}`, at(60), 900).html;
  expect(h).toContain(`<a href="https://docs.example.test/notes">`);
  expect(renderRoute(g, "/meeting/x", at(60), 900).status).toBe(404);
});

test("a repository screen: Do next is derived from its facts, GitHub is the first door, then facto, and branch/worktree facts are folded in (truncated at six, 'and N more')", () => {
  const g = JSON.parse(goldenRaw);
  g.repos[0].otherLocalBranches = Array.from({ length: 9 }, (_, i) => `b${i}`);
  const h = renderRoute(g, "/repo/alpha", at(60), 900).html;
  const order = [...h.matchAll(/<li class="thing">[\s\S]*?<b>([^<]+)<\/b>/g)].map((m) => m[1]);
  expect(order[0]).toBe("Do next");
  expect(order[1]).toBe("GitHub");
  expect(h).toContain(`<a href="https://github.com/empathic/alpha">alpha on GitHub</a>`);
  expect(h).toContain(" in facto</a>");
  expect(h).toContain("b0, b1, b2, b3, b4, b5 and 3 more");
  expect(h).not.toContain("b6<");
  expect(h).toContain("Needs attention:");
  expect(count(h, /<li class="thing">/g)).toBeLessThanOrEqual(6);
});

test("cake cut says yes, no or unknown; uncommitted null (git status timed out) renders as unknown, not 0", () => {
  const g = JSON.parse(goldenRaw);
  g.repos[0].cake = true; g.repos[0].uncommitted = null; g.repos[0].problems = ["could not read status"]; g.repos[0].status = "unreadable"; g.repos[0].reasons = ["unreadable"];
  const h = renderRoute(g, "/repo/alpha", at(60), 900).html;
  expect(h).toContain("Cake cut: yes.");
  expect(h).toContain("uncommitted files: unknown");
  expect(h).not.toContain("uncommitted files: 0");
  expect(h).toContain("unreadable: could not read status");
});

test("a payload from an older collector (no health, why, meetings, links) renders on every crawled route without throwing", () => {
  const old = JSON.parse(goldenRaw);
  delete old.meetings; delete old.meetingsStatus; delete old.links;
  for (const r of old.repos) delete r.health;
  for (const g of old.goals.items) { delete g.priority; delete g.context; delete g.surface; delete g.why; }
  const screens = crawl(old, at(60), 900);
  expect(screens.length).toBeGreaterThan(0);
  expect(() => crawlAll(old, at(60), 900)).not.toThrow();
});

test("factoRepoLink: a link only through the payload's own facto link, and only with a GitHub URL", () => {
  const links = [{ name: "facto", url: "https://facto.example/" }];
  const a = factoRepoLink({ name: "clax", github: "https://github.com/empathic/clax" }, links);
  expect(a).toStartWith('<a href="https://facto.example/?graph=pkg&amp;lang=cypher&amp;q=MATCH+%28n%3ARepo%29+WHERE+n.name+%3D+%27empathic%2Fclax%27');
  expect(a).toEndWith(">clax in facto</a>");
  expect(factoRepoLink({ name: "clax", github: "https://github.com/empathic/clax" }, [])).toBe("");
  expect(factoRepoLink({ name: "clax", github: null }, links)).toBe("");
});

test("changelingDiffLink: the wip diff against the default branch, only with the Changeling link, a GitHub URL, a wip on origin and ahead of main", () => {
  const links = [{ name: "Changeling", url: "https://changeling.example/" }];
  const repo = (over: any = {}) => ({ name: "clax", github: "https://github.com/empathic/clax", defaultBranch: "main", wip: { origin: true, aheadOfMain: 2 }, ...over });
  const want = '<a href="https://changeling.example/gh/empathic/clax/compare/main...wip/bdelanghe">clax wip diff in Changeling</a>';
  expect(changelingDiffLink(repo(), links, "wip/bdelanghe")).toBe(want);
  // each of the conditions on its own
  expect(changelingDiffLink(repo({ wip: { origin: false, aheadOfMain: 2 } }), links, "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo({ wip: { origin: true, aheadOfMain: 0 } }), links, "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo({ wip: undefined }), links, "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo(), [{ name: "facto", url: "https://facto.example/" }], "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo(), undefined, "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo(), [{ name: "Changeling", url: "javascript:alert(1)" }], "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo({ github: null }), links, "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo({ defaultBranch: "" }), links, "wip/bdelanghe")).toBe("");
  expect(changelingDiffLink(repo({ defaultBranch: undefined }), links, "wip/bdelanghe")).toBe("");
  // a slash in the branch name stays a slash; other characters are encoded
  expect(changelingDiffLink(repo({ defaultBranch: "release/1.x" }), links, "wip/bob+1")).toContain("/compare/release/1.x...wip/bob%2B1\"");
  // a hostile branch name gives no link, and never markup
  for (const bad of ['wip/"><script>alert(1)</script>', "wip/a b", "wip/a\nb", "wip/../main", "wip//x", "/wip", "wip/", "", undefined, "wip/a'b", "wip/a#b", "wip/a?b", "wip/a%2fb"]) {
    expect(changelingDiffLink(repo(), links, bad)).toBe("");
  }
  expect(changelingDiffLink(repo({ defaultBranch: "ma in" }), links, "wip/bdelanghe")).toBe("");
  // names Changeling refuses or a browser would collapse: HEAD, a dot-only segment, a `..` or `.git` repository
  for (const bad of ["HEAD", ".", "wip/."]) expect(changelingDiffLink(repo(), links, bad)).toBe("");
  expect(changelingDiffLink(repo({ defaultBranch: "." }), links, "wip/bdelanghe")).toBe("");
  for (const gh of ["https://github.com/empathic/..", "https://github.com/../alpha", "https://github.com/empathic/alpha.git"]) expect(changelingDiffLink(repo({ github: gh }), links, "wip/bdelanghe")).toBe("");
});

test("a repository screen carries the Changeling tile after facto when the wip is on origin and ahead, and not otherwise; an older payload still renders", () => {
  const g = JSON.parse(goldenRaw);
  const h = renderRoute(g, "/repo/alpha", at(60), 900).html;
  const order = [...h.matchAll(/<li class="thing">[\s\S]*?<b>([^<]+)<\/b>/g)].map((m) => m[1]);
  expect(order.indexOf("Changeling")).toBe(order.indexOf("facto") + 1);
  expect(h).toContain("/gh/empathic/alpha/compare/main...wip/bdelanghe\">alpha wip diff in Changeling</a>");
  const off = JSON.parse(goldenRaw); off.repos[0].wip.origin = false;
  expect(renderRoute(off, "/repo/alpha", at(60), 900).html).not.toContain("Changeling");
  const none = JSON.parse(goldenRaw); none.links = none.links.filter((l: any) => l.name !== "Changeling");
  expect(renderRoute(none, "/repo/alpha", at(60), 900).html).not.toContain("wip diff in Changeling");
  const old = JSON.parse(goldenRaw); delete old.links; for (const r of old.repos) delete r.wip;
  expect(renderRoute(old, "/repo/alpha", at(60), 900).status).toBe(200);
  expect(() => crawlAll(old, at(60), 900)).not.toThrow();
});

// ---- performance: the PUT check builds the model once and crawls every screen (a full pulse alone adds up to 812, tested at the end), so a
// full crawl (not a sampled one) is the check. Measured on the real payload (18 routes) and at the schema's upper bounds (500 repos x 2000 branches,
// 500 goals): both complete well inside a generous, non-flaky bound.
test("the PUT render check (crawlAll) completes quickly, including at a schema-legal large size", () => {
  const t0 = performance.now();
  crawlAll(golden, at(60), 900);
  expect(performance.now() - t0).toBeLessThan(500);

  const big = JSON.parse(goldenRaw);
  big.repos = Array.from({ length: 500 }, (_, i) => ({
    name: `repo${i}`, path: `/r/${i}`, github: `https://github.com/empathic/repo${i}`, defaultBranch: "main", branch: i % 2 ? "wip/bdelanghe" : "main", head: "abc", lastCommit: OBSERVED,
    wip: { local: true, origin: true, aheadOfMain: i % 3, behindMain: i % 2, aheadOfOrigin: 0, behindOrigin: 0 }, uncommitted: i % 4,
    otherLocalBranches: Array.from({ length: 2000 }, (_, j) => `b${j}`), otherRemoteBranchesByBobby: Array.from({ length: 50 }, (_, j) => `r${j}`),
    worktrees: Array.from({ length: 50 }, (_, j) => ({ path: `/r/${i}.wt${j}`, branch: `wt${j}`, head: "a", uncommitted: 0, missing: false })),
    problems: [], cake: false, status: i % 2 ? "dirty" : "clean", reasons: [i % 2 ? "dirty" : "clean"], blockedBy: null,
    health: { branches: 1, extraBranches: [], extraBranchCount: 0, worktrees: 1, stashes: 0, dirty: 0, onBranch: "wip/bdelanghe", wipAhead: 0, wipBehind: 0, wipPushed: true, ok: i % 2 === 0 },
  }));
  big.goals.items = Array.from({ length: 500 }, (_, i) => ({
    id: `goal:g${i}`, name: `Goal ${i}`, status: i % 5 === 0 ? "blocked" : "open", account: "work", owner: i % 2 ? "Zoe Sample" : "Quinn Example",
    next: `do thing ${i}`, doc: null, observedAt: OBSERVED, repo: null, priority: i, why: i % 2 ? ["cycle"] : [],
  }));
  const t1 = performance.now();
  const visited = crawlAll(big, at(60), 900);
  const elapsed = performance.now() - t1;
  expect(visited.length).toBeGreaterThan(0);
  expect(elapsed, `crawlAll at schema bounds took ${elapsed.toFixed(0)}ms`).toBeLessThan(5000); // generous, non-flaky margin; see the PR body for the measured median
});

// ---- PUT /tree and server-level behaviour (unchanged contract)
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
  expect(await (await h(new Request("http://x/"))).text()).toContain("Empathic hub");
  expect((await h(new Request("http://x/repo/alpha"))).status).toBe(200);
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

test("GET /sitemap.xml lists every screen the crawl reaches, absolute https from the Host, as application/xml; no payload lists just /", async () => {
  const state = fresh();
  const get = (now = at(60)) => mk(state, { now })(new Request("http://x/sitemap.xml", { headers: { host: "hub.example.ts.net" } }));
  const none = await get();
  expect(none.headers.get("content-type")).toContain("application/xml");
  expect(await none.text()).toBe(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://hub.example.ts.net/</loc></url>\n</urlset>\n`);
  expect(await (await mk(state)(put(goldenRaw))).text()).toBe("stored\n");
  const r = await get();
  expect(r.status).toBe(200);
  const body = await r.text();
  expect(body).toContain("<urlset");
  const locs = [...body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  expect(locs).toEqual(crawlAll(golden, at(60), 900).map((p) => `https://hub.example.ts.net${p}`));
  expect(locs.length).toBeGreaterThan(1);
});

test("/healthz says ok with the payload's age, or that there is none", async () => {
  const state = fresh();
  expect(await (await mk(state)(new Request("http://x/healthz"))).text()).toBe("ok no payload yet\n");
  await mk(state)(put(goldenRaw));
  expect(await (await mk(state, { now: at(125) })(new Request("http://x/healthz"))).text()).toBe(`ok observed ${OBSERVED} age 125s\n`);
});

test("every response carries the CSP and X-Content-Type-Options; HEAD matches GET without a body", async () => {
  const state = fresh(), h = mk(state);
  await h(put(goldenRaw));
  for (const u of ["/", "/healthz", "/nope", "/tree", "/cycle", "/repo/alpha"]) {
    const r = await h(new Request(`http://x${u}`));
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  }
  expect((await h(new Request("http://x/nope"))).status).toBe(404);
  const get = await h(new Request("http://x/cycle"));
  const head = await h(new Request("http://x/cycle", { method: "HEAD" }));
  expect(head.status).toBe(get.status);
  expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
  expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(await get.text())));
  expect(await head.text()).toBe("");
});

test("a method that is neither GET, HEAD nor PUT /tree is refused", async () => {
  const h = mk(fresh());
  expect((await h(new Request("http://x/", { method: "POST" }))).status).toBe(404);
});

test("the vendored files match vendor/VENDORED", () => {
  const rec = Object.fromEntries(readFileSync(join(here, "../vendor/VENDORED"), "utf8").trim().split("\n").map((l) => l.split(" ") as [string, string]));
  for (const f of ["vendor/emp-hub.schema.json", "vendor/schema-check.ts", "test/golden.json"]) {
    expect(execFileSync("git", ["hash-object", join(here, "..", f)]).toString().trim()).toBe(rec[f]);
  }
});

test("the schema bounds list sizes and string length", () => {
  const repo = (name: string) => ({ name, path: `/r/${name}`, github: null, defaultBranch: "main", branch: "main", head: "a", lastCommit: OBSERVED, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "no-wip", reasons: ["no-wip"], blockedBy: null });
  const schema = JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8"));
  const withRepos = (repos: any[]) => ({ ...JSON.parse(goldenRaw), repos });
  expect(empHubProblems(schema, withRepos(Array.from({ length: 501 }, (_, i) => repo(`r${i}`)))).join()).toContain("more than 500 items");
  expect(empHubProblems(schema, withRepos([repo("x".repeat(2001))])).join()).toContain("longer than 2000");
  expect(empHubProblems(schema, withRepos([repo("x")]))).toEqual([]);
});

// ---- the pulse
const thingsOf = (h: string) => [...h.matchAll(/<li class="thing">([\s\S]*?)<\/li>/g)].map((x) => x[1]);
const textOf = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
// a pulse built from activities, its tallies counted the way the collector counts them (most first, then key)
const tallyOf = (acts: any[], f: string) => { const m = new Map<string, number>(); for (const a of acts) m.set(a[f], (m.get(a[f]) ?? 0) + 1); return [...m].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)); };
const withPulse = (acts: any[], over: any = {}) => { const g = JSON.parse(goldenRaw); g.pulse = { ...g.pulse, activities: acts, byKind: tallyOf(acts, "kind"), byRepository: tallyOf(acts, "repository"), byPerson: tallyOf(acts, "actor"), ...over }; return g; };
const act = (i: number, o: any = {}) => ({ id: `activity:github:${5000 - i}`, actor: "ana-example", kind: "push", repository: "empathic/alpha", branch: "main", time: new Date(Date.parse(OBSERVED) - i * 60000).toISOString(), link: `https://github.com/empathic/alpha/commits/main`, summary: `ana-example pushed to main in alpha (${i}).`, ...o });

test("the golden's pulse: Home has one Pulse door in its info line; the crawl reaches /pulse, its pages, the three indexes and every drill-in", () => {
  const home = renderRoute(golden, "/", at(60), 900).html;
  expect(home).toContain(`<a href="/pulse">Pulse</a>: 11 GitHub events since <time datetime="2026-11-23T20:00:00.000Z">23 Nov 2026, 20:00 UTC</time>.`);
  const visited = crawlAll(golden, at(60), 900).filter((p) => p.startsWith("/pulse")).sort();
  expect(visited).toEqual([
    "/pulse", "/pulse/2", "/pulse/kind/branch", "/pulse/kind/comment", "/pulse/kind/issue", "/pulse/kind/other", "/pulse/kind/pull-request", "/pulse/kind/push", "/pulse/kind/release", "/pulse/kind/review",
    "/pulse/kinds", "/pulse/kinds/2", "/pulse/people", "/pulse/person/ana-example", "/pulse/person/ben-example", "/pulse/person/fixture-bot-bot", "/pulse/repo/alpha", "/pulse/repo/beta", "/pulse/repos",
  ]);
});

test("/pulse: six sentences newest first, each its sentence then its time as one link to GitHub; then a second page; nav has the paging doors and By repository, person, kind", () => {
  const h = renderRoute(golden, "/pulse", at(60), 900).html;
  const t = thingsOf(h);
  expect(t.length).toBe(6);
  for (const x of t) expect(x).toMatch(/^<a href="https:\/\/github\.com\/[^"]+">[^<]+ <time datetime="[^"]+">[^<]+<\/time><\/a>$/);
  expect(t.map((x) => Date.parse(x.match(/datetime="([^"]+)"/)![1]))).toEqual([...t.map((x) => Date.parse(x.match(/datetime="([^"]+)"/)![1]))].sort((a, b) => b - a));
  expect(textOf(t[0])).toBe("ben-example starred beta. 30 Nov 2026, 19:40 UTC");
  expect(h).toContain(`<a href="/pulse/2">Next: events 7 to 11 of 11</a>`);
  for (const d of [`<a href="/pulse/repos">By repository</a>`, `<a href="/pulse/people">By person</a>`, `<a href="/pulse/kinds">By kind</a>`]) expect(h).toContain(d);
  expect(thingsOf(renderRoute(golden, "/pulse/2", at(60), 900).html).length).toBe(5);
  expect(renderRoute(golden, "/pulse/3", at(60), 900).status).toBe(404);
});

test("an index door's count is what its drill-in holds, across its pages", () => {
  for (const [dim, idx] of [["repo", "repos"], ["person", "people"], ["kind", "kinds"]]) {
    for (let n = 1; ; n++) {
      const r = renderRoute(golden, `/pulse/${idx}${n > 1 ? `/${n}` : ""}`, at(60), 900);
      if (r.status === 404) { expect(n).toBeGreaterThan(1); break; }
      for (const [, href, count] of r.html.matchAll(/<a class="door" href="([^"]+)"><b>[^<]+<\/b><span class="sub">(\d+) events?<\/span>/g)) {
        expect(href.startsWith(`/pulse/${dim}/`)).toBe(true);
        let held = 0;
        for (let p = 1; ; p++) { const d = renderRoute(golden, `${href}${p > 1 ? `/${p}` : ""}`, at(60), 900); if (d.status === 404) break; held += thingsOf(d.html).length; }
        expect(held, href).toBe(Number(count));
      }
    }
  }
});

test("a drill-in: one repository's sentences, its lede says how many, Back goes to its index", () => {
  const h = renderRoute(golden, "/pulse/repo/alpha", at(60), 900).html;
  expect(h).toContain("<h1>Pulse: alpha</h1>");
  expect(h).toContain("6 GitHub events in alpha since");
  expect(thingsOf(h).every((x) => x.includes("in alpha"))).toBe(true);
  expect(h).toContain(`<a href="/pulse/repos">By repository</a>`);
  expect(renderRoute(golden, "/pulse/repo/gamma", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/pulse/person/nobody", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/pulse/kind/star", at(60), 900).status).toBe(404);
});

test("Home keeps at most six things with a pulse, whether five, six or more items need him, and the Pulse door is always reachable", () => {
  for (const extra of [3, 4, 8]) {
    const g = JSON.parse(goldenRaw);
    for (let i = 0; i < extra; i++) g.repos.push({ ...JSON.parse(goldenRaw).repos[0], name: `blocked${i}`, status: "blocked", reasons: ["blocked"], blockedBy: "waiting" });
    const h = renderRoute(g, "/", at(60), 900).html;
    expect(count(h, /<li class="thing">/g), `${extra}`).toBeLessThanOrEqual(6);
    expect(h).toContain(`<a href="/pulse">Pulse</a>`);
    expect(() => crawlAll(g, at(60), 900)).not.toThrow();
  }
});

test("no pulse (an older collector): every route renders exactly as with the pulse, minus the Pulse line, and no /pulse route exists", () => {
  const old = JSON.parse(goldenRaw); delete old.pulse;
  const routes = crawlAll(old, at(60), 900);
  expect(routes.some((p) => p.startsWith("/pulse"))).toBe(false);
  for (const p of routes) {
    const a = renderRoute(old, p, at(60), 900).html, b = renderRoute(golden, p, at(60), 900).html;
    expect(a, p).toBe(p === "/" ? b.replace(/ <a href="\/pulse">Pulse<\/a>: [^<]*<time[^>]*>[^<]*<\/time>\./, "") : b);
  }
  for (const p of ["/pulse", "/pulse/repos", "/pulse/repo/alpha"]) expect(renderRoute(old, p, at(60), 900).status, p).toBe(404);
});

test("an unavailable pulse is one line on Home and no screen; an ok pulse with nothing in it is neither", () => {
  const un = withPulse([], { status: "unavailable", note: "the pulse state file is not JSON", polledAt: null, since: null });
  expect(empHubProblems(JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8")), un)).toEqual([]);
  const h = renderRoute(un, "/", at(60), 900).html;
  expect(h).toContain("Pulse: not available. the pulse state file is not JSON");
  expect(h).not.toContain(`href="/pulse"`);
  expect(renderRoute(un, "/pulse", at(60), 900).status).toBe(404);
  const empty = withPulse([]);
  expect(renderRoute(empty, "/", at(60), 900).html).not.toContain("Pulse");
  expect(renderRoute(empty, "/pulse", at(60), 900).status).toBe(404);
});

test("two identical sentences on one screen get (2), so every link's text differs; a truncated pulse says 'the newest'", () => {
  const same = act(1);
  const g = withPulse([same, { ...same, id: "activity:github:1" }], { truncated: true });
  const t = thingsOf(renderRoute(g, "/pulse", at(60), 900).html).map(textOf);
  expect(t[1]).toBe(`${t[0]} (2)`);
  expect(renderRoute(g, "/", at(60), 900).html).toContain("Pulse</a>: the newest 2 GitHub events since");
  crawl(g, at(60), 900);
});

test("pulse text is escaped, a slug is derived (never the raw key), and a link that is not http(s) is no link", () => {
  const evil = withPulse([act(1, { actor: "ana-example", summary: `<img src=x onerror=alert(1)> pushed`, repository: "empathic/a.b_c", link: "javascript:alert(1)" })]);
  const screens = crawl(evil, at(60), 900);
  for (const s of screens) { expect(s.html).not.toContain("<img"); expect(s.html).not.toMatch(/href="javascript/); }
  expect(screens.map((s) => s.path)).toContain("/pulse/repo/a-b-c");
});

test("parseRoute: the pulse's shapes, canonical pages only", () => {
  expect(parseRoute("/pulse")).toEqual({ k: "pulse", page: 1 });
  expect(parseRoute("/pulse/2")).toEqual({ k: "pulse", page: 2 });
  expect(parseRoute("/pulse/repos")).toEqual({ k: "pulseIndex", dim: "repo", page: 1 });
  expect(parseRoute("/pulse/people/3")).toEqual({ k: "pulseIndex", dim: "person", page: 3 });
  expect(parseRoute("/pulse/kinds")).toEqual({ k: "pulseIndex", dim: "kind", page: 1 });
  expect(parseRoute("/pulse/repo/alpha")).toEqual({ k: "pulseBy", dim: "repo", slug: "alpha", page: 1 });
  expect(parseRoute("/pulse/person/ana-example/2")).toEqual({ k: "pulseBy", dim: "person", slug: "ana-example", page: 2 });
  for (const p of ["/pulse/1", "/pulse/0", "/pulse/", "/pulse/foo", "/pulse/repos/1", "/pulse/repo", "/pulse/repo/", "/pulse/repo/x/1", "/pulse/repo/x/y/z", "/pulse/repo/%E0%A4%A"]) expect(parseRoute(p), p).toBeNull();
});

test("PUT /tree refuses a pulse whose tallies do not count its activities", async () => {
  const bad = JSON.parse(goldenRaw); bad.pulse.byPerson[0].count += 1;
  const r = await mk(fresh())(put(JSON.stringify(bad)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("$.pulse.byPerson: does not count exactly");
});

test("the PUT render check with a pulse at its bound (300 activities, 300 repositories, 300 people) stays quick", () => {
  const acts = Array.from({ length: 300 }, (_, i) => act(i, { actor: `person-${i}`, repository: `empathic/repo-${i}`, kind: ["push", "branch", "comment"][i % 3] }));
  const g = withPulse(acts);
  const t0 = performance.now();
  const visited = crawlAll(g, at(60), 900);
  const ms = performance.now() - t0;
  // /pulse 50 pages; repos and people indexes 50 each, kinds 1; 300 + 300 one-page drill-ins; three kinds of 100 events, 17 pages each
  expect(visited.filter((p) => p.startsWith("/pulse")).length).toBe(50 + 50 + 50 + 1 + 300 + 300 + 3 * 17);
  expect(ms, `crawlAll with a full pulse took ${ms.toFixed(0)}ms`).toBeLessThan(5000);
});

// ---- review fixes (2026-12-03)
test("two same sentences in the same minute but different seconds still get (2): the guard keys on the rendered text", () => {
  const a = act(0, { time: "2026-11-30T19:05:40Z" }), b = { ...a, id: "activity:github:1", time: "2026-11-30T19:05:10Z" };
  const t = thingsOf(renderRoute(withPulse([a, b]), "/pulse", at(60), 900).html).map(textOf);
  expect(t[0]).toBe("ana-example pushed to main in alpha (0). 30 Nov 2026, 19:05 UTC");
  expect(t[1]).toBe(`${t[0]} (2)`);
});

test("two repositories with one short name under different owners show owner/name, and only then", () => {
  const g = withPulse([act(0, { repository: "org-a/alpha" }), act(1, { repository: "org-b/alpha" }), act(2, { repository: "org-a/beta" })]);
  const idx = renderRoute(g, "/pulse/repos", at(60), 900).html;
  const labels = [...idx.matchAll(/<a class="door" href="[^"]+"><b>([^<]+)<\/b>/g)].map((x) => x[1]).sort();
  expect(labels).toEqual(["beta", "org-a/alpha", "org-b/alpha"]);
  crawl(g, at(60), 900);
  expect(renderRoute(g, "/pulse/repo/org-b-alpha", at(60), 900).html).toContain("<h1>Pulse: org-b/alpha</h1>");
});

test("an activity whose link is not safe links to its repository on GitHub instead; with no safe repository URL it is plain text", () => {
  const h = renderRoute(withPulse([act(0, { link: "javascript:alert(1)" })]), "/pulse", at(60), 900).html;
  expect(thingsOf(h)[0]).toStartWith(`<a href="https://github.com/empathic/alpha">`);
  // a repository that would not make a safe URL (not schema-legal: the renderer still never links it)
  const h2 = renderRoute(withPulse([act(0, { link: "javascript:alert(1)", repository: `x/"onmouseover` })]), "/pulse", at(60), 900).html;
  expect(thingsOf(h2)[0]).not.toContain("<a ");
});

test("a drill-in has a door straight back to Pulse", () => {
  for (const p of ["/pulse/repo/alpha", "/pulse/person/ben-example", "/pulse/kind/push"]) expect(renderRoute(golden, p, at(60), 900).html, p).toContain(`<a href="/pulse">Pulse</a>`);
});

// ---- second review fixes (2026-12-03)
test("a short-name clash is found whatever the case: x/Alpha beside empathic/alpha both read owner/name", () => {
  const g = withPulse([act(0, { repository: "x/Alpha" }), act(1, { repository: "empathic/alpha" })]);
  const idx = renderRoute(g, "/pulse/repos", at(60), 900).html;
  expect([...idx.matchAll(/<a class="door" href="[^"]+"><b>([^<]+)<\/b>/g)].map((x) => x[1]).sort()).toEqual(["empathic/alpha", "x/Alpha"]);
  crawl(g, at(60), 900);
});

test("an ok pulse whose since is null says no 'since' clause, on Home and on its screens", () => {
  const g = withPulse([act(0)], { since: null });
  for (const p of ["/", "/pulse", "/pulse/repo/alpha"]) {
    const h = renderRoute(g, p, at(60), 900).html;
    expect(h, p).not.toContain("since unknown");
  }
  expect(renderRoute(g, "/", at(60), 900).html).toContain(`<a href="/pulse">Pulse</a>: 1 GitHub event.`);
});

// ---- the cycle's own name: cycle.<tailnet> serves the cycle list at "/", every other name redirects /cycle there
const getAs = (host: string, path: string) => new Request(`http://127.0.0.1${path}`, { headers: { host } });
test("cycle.<tailnet> serves the cycle list at / and /N; the old /cycle spellings and /goal still work there", async () => {
  const s = fresh(); await mk(s)(put(goldenRaw));
  const h = mk(s), cyc = await (await h(getAs("cycle.example.ts.net", "/cycle"))).text();
  const root = await h(getAs("cycle.example.ts.net", "/"));
  expect(root.status).toBe(200);
  expect(await root.text()).toBe(cyc);
  expect((await h(getAs("cycle.example.ts.net", "/cycle"))).status).toBe(200);
  expect((await h(getAs("cycle.example.ts.net", "/1"))).status).toBe(404);
  expect((await h(getAs("cycle.example.ts.net", "/nope"))).status).toBe(404);
});
test("repos.<tailnet> serves the hub; once REPOS_LIVE=1 the old emp-hub name redirects pages there but never /tree or /healthz", async () => {
  const s = fresh(); await mk(s)(put(goldenRaw));
  const h = handler({ ...config({ CYCLE_LIVE: "1", REPOS_LIVE: "1", STATE: s, OWNER_LOGIN: "owner@github" }, () => at(60)) });
  expect((await h(getAs("repos.example.ts.net", "/"))).status).toBe(200);
  const r = await h(getAs("emp-hub.example.ts.net", "/more"));
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("https://repos.example.ts.net/more");
  expect((await h(getAs("emp-hub.example.ts.net", "/cycle"))).headers.get("location")).toBe("https://cycle.example.ts.net/");
  expect((await h(getAs("emp-hub.example.ts.net", "/healthz"))).status).toBe(200);
  const p = new Request("http://x/tree", { method: "PUT", body: goldenRaw, headers: { host: "emp-hub.example.ts.net", "tailscale-user-login": "owner@github" } });
  expect((await h(p)).status).toBe(200);
  const off = handler({ ...config({ STATE: s, OWNER_LOGIN: "owner@github" }, () => at(60)) });
  expect((await off(getAs("emp-hub.example.ts.net", "/"))).status).toBe(200);
});
test("desk model: every page names the other live hosts in an Also line, never itself, and nothing before they are live", async () => {
  const s = fresh(); await mk(s)(put(goldenRaw));
  const both = handler({ ...config({ CYCLE_LIVE: "1", REPOS_LIVE: "1", STATE: s, OWNER_LOGIN: "owner@github" }, () => at(60)) });
  const onRepos = await (await both(getAs("repos.example.ts.net", "/"))).text();
  expect(onRepos).toContain(`Also: <a href="https://cycle.example.ts.net/">cycle.example.ts.net</a>`);
  expect(onRepos).not.toContain("https://repos.example.ts.net/");
  const onCycle = await (await both(getAs("cycle.example.ts.net", "/"))).text();
  expect(onCycle).toContain(`href="https://repos.example.ts.net/"`);
  expect(onCycle).not.toContain(`href="https://cycle.example.ts.net/"`);
  const off = handler({ ...config({ STATE: s, OWNER_LOGIN: "owner@github" }, () => at(60)) });
  expect(await (await off(getAs("emp-hub.example.ts.net", "/"))).text()).not.toContain("Also:");
  expect(await (await both(getAs("127.0.0.1:7492", "/"))).text()).not.toContain("Also:");
});
test("before svc:cycle is live (CYCLE_LIVE unset) /cycle on another name is served, not redirected", async () => {
  const s = fresh(); await mk(s)(put(goldenRaw));
  const h = handler({ ...config({ STATE: s, OWNER_LOGIN: "owner@github" }, () => at(60)) });
  expect((await h(getAs("emp-hub.example.ts.net", "/cycle"))).status).toBe(200);
});
test("on any other name /cycle and /cycle/N are a 302 to the cycle name; a loopback host serves as before; PUT /tree is not redirected", async () => {
  const s = fresh(); await mk(s)(put(goldenRaw));
  const h = mk(s);
  for (const [host, path, to] of [["emp-hub.example.ts.net", "/cycle", "https://cycle.example.ts.net/"], ["repos.example.ts.net", "/cycle/2", "https://cycle.example.ts.net/2"]] as const) {
    const r = await h(getAs(host, path));
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(to);
  }
  expect((await h(getAs("127.0.0.1:7492", "/cycle"))).status).toBe(200);
  expect((await h(getAs("localhost", "/cycle"))).status).toBe(200);
  expect((await h(getAs("emp-hub.example.ts.net", "/"))).status).toBe(200);
  const p = new Request("http://x/tree", { method: "PUT", body: goldenRaw, headers: { host: "emp-hub.example.ts.net", "tailscale-user-login": "owner@github" } });
  expect((await h(p)).status).toBe(200);
});
