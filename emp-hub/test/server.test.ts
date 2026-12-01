// bun test emp-hub/test: the emp-hub page host on a golden payload (the collector's own output, vendored from bdelanghe/home). Run: cd emp-hub && bun test
// Checks: a crawl from "/" that follows every door resolves every one to a 200 screen (no dead end), with exactly one <h1>, at most six things, and a
// <title>; the crawl reaches every goal, repository and meeting; pagination boundaries (6, 7, 0 items); escaping; the stale notice; 404s; an
// older-collector payload (no health/why/meetings/links) renders on every crawled route; PUT /tree is unchanged.
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, handler, render } from "../server.ts";
import { crawlAll, esc, factoRepoLink, parseRoute, renderRoute } from "../render.ts";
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

// ---- the crawl: start at "/", follow every internal href, render it, assert no dead end, one h1, at most six things, a <title>; collect what was seen.
type Screen = { path: string; html: string };
// the back link in a screen's nav: whichever anchor is not "Menu" and not a Previous/Next pagination link
function backHref(html: string): string | null {
  const nav = html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  for (const m of nav.matchAll(/<a href="([^"]+)">([^<]*)<\/a>/g)) {
    if (m[2] !== "Menu" && !m[2].startsWith("Previous") && !m[2].startsWith("Next")) return m[1];
  }
  return null;
}
function crawl(tree: any, nowMs: number, staleAfter: number): Screen[] {
  const seen = new Set<string>(["/"]);
  const queue: string[] = ["/"];
  const screens: Screen[] = [];
  const hrefsOf = new Map<string, Set<string>>(); // path -> every href it links to, for the back-link reachability check below
  while (queue.length) {
    const path = queue.shift()!;
    const { status, html } = renderRoute(tree, path, nowMs, staleAfter);
    expect(status, `door ${path} must resolve to a 200 screen, not a dead end`).toBe(200);
    expect(count(html, /<h1[^>]*>/g), `${path}: exactly one h1`).toBe(1);
    expect(count(html, /<title>/g), `${path}: exactly one title`).toBe(1);
    const things = count(html, /<li class="thing">/g);
    expect(things, `${path}: at most six things`).toBeLessThanOrEqual(6);
    expect(html, `${path}: no details/summary/accordion/toggle/script`).not.toMatch(/<details|<summary|aria-expanded|aria-controls|<button|<script|<input|show more/i);
    // every <ul> is either the one things-list, or nested inside one of its <li class="thing"> items (which always sit inside that same span)
    if (html.includes('<ul class="things">')) {
      const outer = html.slice(0, html.indexOf('<ul class="things">')) + html.slice(html.lastIndexOf("</ul>") + 5);
      expect(outer, `${path}: a <ul> outside the things list (the Summary roll-up regression)`).not.toContain("<ul");
    } else {
      expect(html, `${path}: a <ul> with no things list at all`).not.toContain("<ul");
    }
    const hrefs = new Set([...html.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]));
    hrefsOf.set(path, hrefs);
    screens.push({ path, html });
    for (const h of hrefs) if (!seen.has(h)) { seen.add(h); queue.push(h); }
  }
  // every detail screen's "back" (a goal, a repository, a meeting) leads to the specific listing page that actually holds a door to it. A plain list
  // screen's own back (to its section's index) is intentionally the same on every one of its pages, so it is not checked here: that chain's reachability
  // is already proved by the crawl itself (the section index links to page 1, which links onward via Next).
  for (const s of screens) {
    if (!/^\/(goal|repo|meeting)\/[^/]+$/.test(s.path)) continue;
    const back = backHref(s.html);
    if (back && back !== "/") expect(hrefsOf.get(back)?.has(s.path) ?? false, `${s.path}: back goes to ${back}, which has no door to it`).toBe(true);
  }
  return screens;
}
// link text visible on a screen, tags stripped; used to check per-screen uniqueness
function linkTexts(html: string): string[] {
  return [...html.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
}

test("the crawl from / reaches every goal, every repository and every meeting, each link text is unique per screen, and nothing is a dead end", () => {
  const screens = crawl(golden, at(60), 900);
  const paths = screens.map((s) => s.path);
  for (const g of golden.goals.items) expect(paths.some((p: string) => p.startsWith("/goal/"))).toBe(true);
  expect(paths.filter((p: string) => p.startsWith("/goal/")).length).toBe(golden.goals.items.length);
  for (const r of golden.repos) expect(paths).toContain(`/repo/${r.name}`);
  for (const m of golden.meetings) expect(paths.some((p: string) => p.startsWith("/meeting/"))).toBe(true);
  for (const s of screens) {
    const texts = linkTexts(s.html);
    expect(new Set(texts).size, `${s.path}: link text repeats: ${texts.join(" | ")}`).toBe(texts.length);
    for (const t of texts) expect(t.length, `${s.path}: a link with empty or bare text`).toBeGreaterThan(0);
  }
  // the menu says in one plain clause what the hub is
  const menu = screens.find((s) => s.path === "/")!.html;
  expect(menu).toContain("Bobby's Empathic work: this cycle's goals, his other goals, and the state of his checkouts.");
  expect(menu).toContain(`<p>Observed <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time> on phobos.</p>`);
});

test("every screen except the menu has a door back to its parent and to the menu; a paged screen also has next/previous", () => {
  const screens = crawl(golden, at(60), 900);
  for (const s of screens) {
    if (s.path === "/") { expect(s.html).not.toContain("<nav"); continue; } // the menu has nothing to put in a nav landmark
    expect(s.html, `${s.path}: nav with a door to the menu`).toMatch(/<nav[^>]*>.*<a href="\/">Menu<\/a>.*<\/nav>/s);
  }
  // a detail screen's "back" is the specific listing page that actually links to it, not just the menu
  const goal = screens.find((s) => s.path.startsWith("/goal/"))!.html;
  expect(goal).toMatch(/<nav[^>]*><a href="\/(cycle|goals\/)[^"]*">[^<]+<\/a><a href="\/">Menu<\/a><\/nav>/);
  const repo = screens.find((s) => s.path === "/repo/alpha")!.html;
  expect(repo).toContain(`href="/repos/fails-one-branch-rule"`);
});

test("a payload from an older collector (no health, why, meetings, links) renders on every crawled route without throwing", () => {
  const old = JSON.parse(goldenRaw);
  delete old.meetings; delete old.meetingsStatus; delete old.links;
  for (const r of old.repos) delete r.health;
  for (const g of old.goals.items) { delete g.priority; delete g.context; delete g.surface; delete g.why; }
  const screens = crawl(old, at(60), 900);
  expect(screens.length).toBeGreaterThan(0);
  expect(screens.some((s) => s.path === "/repos")).toBe(true);
  expect(screens.some((s) => s.path.startsWith("/repo/"))).toBe(true);
  // no throw: the PUT render check (crawlAll) also accepts it
  expect(() => crawlAll(old, at(60), 900)).not.toThrow();
});

test("pagination boundaries: exactly six items has no next page; seven items makes a second page of one; zero items is unreachable from the parent and 404s directly", () => {
  const mkGoal = (i: number) => ({ id: `goal:g${i}`, name: `Goal ${i}`, status: "open", account: "work", owner: "bobby", next: `do ${i}`, doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: i });
  const six = JSON.parse(goldenRaw); six.goals.items = Array.from({ length: 6 }, (_, i) => mkGoal(i + 1));
  const r6 = renderRoute(six, "/cycle", at(60), 900);
  expect(r6.html).not.toContain("Next:");
  expect(renderRoute(six, "/cycle/2", at(60), 900).status).toBe(404);

  const seven = JSON.parse(goldenRaw); seven.goals.items = Array.from({ length: 7 }, (_, i) => mkGoal(i + 1));
  const r7a = renderRoute(seven, "/cycle", at(60), 900);
  expect(r7a.html).toContain("Next:");
  expect(count(r7a.html, /<li class="thing">/g)).toBe(6);
  const r7b = renderRoute(seven, "/cycle/2", at(60), 900);
  expect(r7b.status).toBe(200);
  expect(count(r7b.html, /<li class="thing">/g)).toBe(1);
  expect(renderRoute(seven, "/cycle/3", at(60), 900).status).toBe(404);

  const zero = JSON.parse(goldenRaw); zero.goals.items = [];
  const menu = renderRoute(zero, "/", at(60), 900);
  expect(menu.html).toContain("no goals this cycle");
  expect(renderRoute(zero, "/cycle", at(60), 900).status).toBe(200); // page 1 of an empty list still renders (just says so)
  expect(renderRoute(zero, "/goals/open", at(60), 900).status).toBe(404); // a group with nothing in it has no door and no page
  expect(renderRoute(zero, "/goals/open/2", at(60), 900).status).toBe(404);
});

test("canonical page numbers only: /x/1, /x/0, a leading zero, or a non-digit page is 404; a trailing slash is 404", () => {
  for (const p of ["/cycle/1", "/cycle/0", "/cycle/01", "/cycle/abc", "/cycle/-1", "/cycle/"]) {
    expect(renderRoute(golden, p, at(60), 900).status, p).toBe(404);
  }
  expect(renderRoute(golden, "/cycle/2", at(60), 900).status).toBe(404); // golden has only 3 cycle goals: one page
});

test("every value is escaped, an internal door is percent-encoded and round-trips, and only http(s) becomes an external link", () => {
  const evil = JSON.parse(goldenRaw);
  evil.repos[0].name = `<img src=x onerror=alert(1)>`;
  evil.repos[0].github = "javascript:alert(1)";
  evil.repos[0].branch = `"><script>x</script>`;
  evil.goals.items.push({ id: "goal:x", name: "<b>n</b>", status: null, account: "work", owner: null, next: null, doc: "javascript:alert(2)", observedAt: null, repo: null, why: ["surface"] });
  evil.links = [{ name: "bad", url: "javascript:alert(3)", note: "" }, { name: "good", url: "https://github.com/empathic", note: "" }];
  const screens = crawl(evil, at(60), 900);
  for (const s of screens) {
    expect(s.html).not.toContain("<img");
    expect(s.html).not.toContain("<script");
    expect(s.html).not.toContain("<b>n</b>");
    expect(s.html).not.toMatch(/href="javascript/);
  }
  const bucket = screens.find((s) => s.path === "/repos/fails-one-branch-rule")!.html;
  expect(bucket).toContain("&lt;img src=x onerror=alert(1)&gt;");
  const repoPath = `/repo/${encodeURIComponent(evil.repos[0].name)}`;
  expect(screens.map((s) => s.path)).toContain(repoPath);
  const links = screens.find((s) => s.path === "/links")!.html;
  expect(links).toContain(`<a href="https://github.com/empathic">good</a>`);
});

test("a decode failure on a route segment is a 404, not a crash", () => {
  expect(renderRoute(golden, "/repo/%E0%A4%A", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/goal/%", at(60), 900).status).toBe(404);
});

test("a goals or meetings read that failed says so, and the rest of the hub still renders", () => {
  const g = JSON.parse(goldenRaw); g.goals = { status: "unavailable", note: "facto answered 503", items: [] };
  const hg = renderRoute(g, "/goals", at(60), 900);
  expect(hg.html).toContain("Goals could not be read this time: facto answered 503");
  expect(renderRoute(g, "/repos", at(60), 900).status).toBe(200);

  const m = JSON.parse(goldenRaw); m.meetings = []; m.meetingsStatus = { status: "unavailable", note: "facto answered 503" };
  const hm = renderRoute(m, "/meetings", at(60), 900);
  expect(hm.status).toBe(200);
  expect(hm.html).toContain("Meetings could not be read this time: facto answered 503");
});

test("a stale payload shows a short 'Last seen' notice on every screen; a fresh one does not", () => {
  for (const p of ["/", "/cycle", "/repos", "/goals"]) {
    const stale = renderRoute(golden, p, at(901), 900);
    expect(stale.html, p).toContain(`Last seen <time datetime="${OBSERVED}">30 Nov 2026, 20:00 UTC</time>, 15 minutes ago`);
    expect(stale.html).toContain(`role="status"`);
    const freshH = renderRoute(golden, p, at(900), 900);
    expect(freshH.html).not.toContain("Last seen");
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

test("an unknown route is its own 404 screen with a door to the menu, one h1 and its own title", () => {
  const r = renderRoute(golden, "/nope", at(60), 900);
  expect(r.status).toBe(404);
  expect(count(r.html, /<h1[^>]*>/g)).toBe(1);
  expect(r.html).toContain("<title>Not found</title>");
  expect(r.html).toContain(`href="/"`);
});

test("a goal, repository or meeting that does not exist is a 404; a page within range for a different payload shape still works", () => {
  expect(renderRoute(golden, "/goal/does-not-exist", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/repo/does-not-exist", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/meeting/does-not-exist", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/repos/not-a-bucket", at(60), 900).status).toBe(404);
  expect(renderRoute(golden, "/goals/not-a-group", at(60), 900).status).toBe(404);
});

test("parseRoute recognises exactly the documented shapes", () => {
  expect(parseRoute("/")).toEqual({ k: "menu" });
  expect(parseRoute("/cycle")).toEqual({ k: "cycle", page: 1 });
  expect(parseRoute("/cycle/2")).toEqual({ k: "cycle", page: 2 });
  expect(parseRoute("/goal/x")).toEqual({ k: "goal", slug: "x" });
  expect(parseRoute("/repo/alpha/branches/2")).toEqual({ k: "repoSub", name: "alpha", sub: "branches", page: 2 });
  expect(parseRoute("/not-a-route")).toBeNull();
});

test("two goals sharing a name are disambiguated so every link text on a screen is unique", () => {
  const g = JSON.parse(goldenRaw);
  g.goals.items = [
    { id: "goal:a", name: "Same name", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: 1 },
    { id: "goal:b", name: "Same name", status: "open", account: "work", owner: "bobby", next: "y", doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], priority: 2 },
  ];
  const h = renderRoute(g, "/cycle", at(60), 900).html;
  const texts = linkTexts(h);
  expect(new Set(texts).size).toBe(texts.length);
  expect(h).toContain("Same name (a)");
  expect(h).toContain("Same name (b)");
});

test("factoRepoLink: a link only through the payload's own facto link, and only with a GitHub URL", async () => {
  const links = [{ name: "facto", url: "https://facto.example/" }];
  const a = factoRepoLink({ name: "clax", github: "https://github.com/empathic/clax" }, links);
  expect(a).toStartWith('<a href="https://facto.example/?graph=pkg&amp;lang=cypher&amp;q=MATCH+%28n%3ARepo%29+WHERE+n.name+%3D+%27empathic%2Fclax%27');
  expect(a).toEndWith(">clax in facto</a>");
  expect(factoRepoLink({ name: "clax", github: "https://github.com/empathic/clax" }, [])).toBe("");
  expect(factoRepoLink({ name: "clax", github: null }, links)).toBe("");
  expect(factoRepoLink({ name: "x", github: "https://github.com/o/it's" }, links)).toBe("");
});

// ---- repository buckets and detail
test("repository buckets: fails the one-branch rule, work on the wip, and quiet partition every repository; counts match", () => {
  const h = renderRoute(golden, "/repos", at(60), 900).html;
  expect(h).toContain("Fails the one-branch rule");
  expect(h).toContain("2 repositories: alpha, beta");
  expect(h).toContain("0 of 2 repositories pass the one-branch rule");
  const bucket = renderRoute(golden, "/repos/fails-one-branch-rule", at(60), 900).html;
  expect(bucket).toContain("alpha");
  expect(bucket).toContain("beta");
  expect(renderRoute(golden, "/repos/work-on-the-wip", at(60), 900).status).toBe(404); // none in the golden
  expect(renderRoute(golden, "/repos/quiet", at(60), 900).status).toBe(404);
});

test("a repository screen carries its facts, GitHub and facto links, and doors to its branches, worktrees and goals", () => {
  const h = renderRoute(golden, "/repo/alpha", at(60), 900).html;
  expect(h).toContain("Checked out: wip/bdelanghe at 83b04f7");
  expect(h).toContain("2 commits ahead of and 1 commit behind origin/main");
  expect(h).toContain("Cake cut: no.");
  expect(h).toContain(`<a href="https://github.com/empathic/alpha">alpha on GitHub</a>`);
  expect(h).toContain(" in facto</a>");
  expect(h).toContain(`href="/repo/alpha/branches"`);
  expect(h).toContain(`href="/repo/alpha/remote-branches"`);
  expect(h).toContain(`href="/repo/alpha/worktrees"`);
  const branches = renderRoute(golden, "/repo/alpha/branches", at(60), 900).html;
  expect(branches).toContain("stray");
  expect(branches).toContain("wt-branch");
  const worktrees = renderRoute(golden, "/repo/alpha/worktrees", at(60), 900).html;
  expect(worktrees).toContain("alpha.wt");
  expect(worktrees).toContain("wt-branch");
  const beta = renderRoute(golden, "/repo/beta", at(60), 900).html;
  expect(beta).not.toContain(`href="/repo/beta/branches"`); // beta has none: no door
  expect(beta).toContain("fails the one-branch rule");
});

test("cake cut says yes, no or unknown; uncommitted null (git status timed out) renders as unknown, not 0", () => {
  const g = JSON.parse(goldenRaw);
  g.repos[0].cake = true; g.repos[0].uncommitted = null; g.repos[0].problems = ["could not read status"]; g.repos[0].status = "unreadable"; g.repos[0].reasons = ["unreadable"];
  const h = renderRoute(g, "/repo/alpha", at(60), 900).html;
  expect(h).toContain("Cake cut: yes.");
  expect(h).toContain("Uncommitted files: unknown.");
  expect(h).not.toContain("Uncommitted files: 0");
  expect(h).toContain("Read problems: could not read status.");
});

test("a quiet repository's door subtitle says its branch, whether the wip is ahead, level, or local only", () => {
  const g = JSON.parse(goldenRaw);
  g.repos = [
    { name: "q1", path: "/r/q1", github: null, defaultBranch: "main", branch: "main", head: "a", lastCommit: OBSERVED, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "no-wip", reasons: ["no-wip"], blockedBy: null },
    { name: "q2", path: "/r/q2", github: null, defaultBranch: "main", branch: "wip/bdelanghe", head: "a", lastCommit: OBSERVED, wip: { local: true, origin: false, aheadOfMain: 0, behindMain: 0, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "clean", reasons: ["clean"], blockedBy: null },
  ];
  const h = renderRoute(g, "/repos/quiet", at(60), 900).html;
  expect(h).toContain("no wip branch");
  expect(h).toContain("local only (nothing to push)");
});

// ---- goals
test("goals are grouped by status with counts, cycle goals are ordered by priority (none last) then id, and a goal screen has Next, Facts, Document and Context", () => {
  const h = renderRoute(golden, "/cycle", at(60), 900).html;
  const order = [...h.matchAll(/<li class="thing">[\s\S]*?<b>([^<]+)<\/b>/g)].map((m) => m[1]);
  expect(order[0]).toContain("ClaxBot"); // priority 1
  expect(order[2]).toContain("Feedback Engine"); // priority null, last
  const slug = "cycle-2026-11-30-claxbot-ability-to-pay";
  const goal = renderRoute(golden, `/goal/${slug}`, at(60), 900).html;
  expect(goal).toContain("Next");
  expect(goal).toContain("Scope first: read clax docs");
  expect(goal).toContain("Facts");
  expect(goal).toContain("Owner: bobby.");
  expect(goal).toContain("Priority: 1.");
  expect(goal).toContain("Planning topic");
  expect(goal).toContain("What was said");
  expect(goal).toContain("whiteboard, Cycle Planning 2026-11-30");
  expect(goal).toContain("From the meeting");
});

test("a goal's text more than 6 hours older than the page's git reads says how much older", () => {
  const g = JSON.parse(goldenRaw);
  g.goals.items = [{ id: "goal:old", name: "Old", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: "2026-11-30T06:00:00Z", repo: null, why: ["cycle"] }];
  const h = renderRoute(g, "/goal/old", at(0), 900).html;
  expect(h).toContain("14 hours before this page's git reads");
});

test("a goal naming a known repository links to it; an unknown repo name is plain text", () => {
  const g = JSON.parse(goldenRaw);
  g.goals.items = [
    { id: "goal:a", name: "A", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: OBSERVED, repo: "alpha", why: ["cycle"] },
    { id: "goal:b", name: "B", status: "open", account: "work", owner: "bobby", next: "x", doc: null, observedAt: OBSERVED, repo: "no-such-repo", why: ["cycle"] },
  ];
  const ha = renderRoute(g, "/goal/a", at(60), 900).html;
  expect(ha).toContain(`href="/repo/alpha"`);
  const hb = renderRoute(g, "/goal/b", at(60), 900).html;
  expect(hb).toContain("Repository: no-such-repo.");
  expect(hb).not.toContain(`href="/repo/no-such-repo"`);
});

// ---- meetings
test("a meeting screen carries its date, summary, notes and recording links, and a paged door to its goals", () => {
  const slug = "cycle-planning-2026-11-30";
  const h = renderRoute(golden, `/meeting/${slug}`, at(60), 900).html;
  expect(h).toContain("30 Nov 2026, 18:00 UTC");
  expect(h).toContain("Two-week cycle planning");
  expect(h).toContain(">Cycle Planning notes</a>");
  expect(h).toContain(">Cycle Planning recording</a>");
  expect(h).toContain(`href="/meeting/${slug}/goals"`);
  const goals = renderRoute(golden, `/meeting/${slug}/goals`, at(60), 900).html;
  expect(goals).toContain("ClaxBot");
});

test("meeting and goal text with HTML metacharacters are escaped, and a bad meeting URL is not a link", () => {
  const evil = `<script>alert(1)</script> & "q" 'a'`;
  const g = JSON.parse(goldenRaw);
  g.goals.items = [{ id: "goal:e", name: evil, status: "open", account: "work", owner: "bobby", next: evil, doc: null, observedAt: OBSERVED, repo: null, why: ["cycle"], context: evil }];
  g.meetings = [{ id: "meeting:e", name: evil, startTime: null, summary: evil, notesUrl: "javascript:alert(1)", recordingUrl: null, goals: ["goal:e", "goal:gone"] }];
  g.meetingsStatus = { status: "ok", note: "" };
  const screens = crawl(g, at(60), 900);
  for (const s of screens) expect(s.html).not.toMatch(/<script|href="javascript/);
  const meeting = screens.find((s) => s.path.startsWith("/meeting/"))!.html;
  expect(meeting).toContain("<b>When</b><div class=\"sub\">unknown</div>");
  const goalsPage = screens.find((s) => /\/meeting\/.*\/goals/.test(s.path))!.html;
  expect(goalsPage).toContain("goal:gone");
});

// ---- links
test("the links screen lists the payload's links with their notes, and pages at six", () => {
  const h = renderRoute(golden, "/links", at(60), 900).html;
  for (const l of golden.links) expect(h).toContain(`<a href="${l.url}">${l.name}</a>`);
  expect(count(h, /<li class="thing">/g)).toBe(golden.links.length); // golden has exactly six links
  expect(h).not.toContain("Next:");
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

test("every response carries the CSP and X-Content-Type-Options, GET/HEAD routes answer 200 or 404 as render.ts says, and HEAD matches GET without a body", async () => {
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

test("a big fixture (seven of everything) exercises pagination on every paged list: buckets, repo branches/worktrees/goals, meeting goals, links", () => {
  const mkGoal = (i: number) => ({ id: `goal:g${i}`, name: `Goal ${i}`, status: "open", account: "work", owner: "bobby", next: `do ${i}`, doc: null, observedAt: OBSERVED, repo: "big", why: [], priority: i });
  const big = JSON.parse(goldenRaw);
  big.repos = [{
    name: "big", path: "/r/big", github: "https://github.com/empathic/big", defaultBranch: "main", branch: "wip/bdelanghe", head: "a", lastCommit: OBSERVED,
    wip: { local: true, origin: true, aheadOfMain: 1, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 }, uncommitted: 0,
    otherLocalBranches: Array.from({ length: 7 }, (_, i) => `branch${i}`),
    otherRemoteBranchesByBobby: Array.from({ length: 7 }, (_, i) => `remote${i}`),
    worktrees: Array.from({ length: 7 }, (_, i) => ({ path: `/r/big.wt${i}`, branch: `wt${i}`, head: "a", uncommitted: 0, missing: false })),
    problems: [], cake: false, status: "dirty", reasons: ["dirty"], blockedBy: null,
  }];
  big.goals.items = Array.from({ length: 7 }, (_, i) => mkGoal(i + 1));
  big.meetings = [{ id: "meeting:big", name: "Big Meeting", startTime: OBSERVED, summary: "s", notesUrl: null, recordingUrl: null, goals: big.goals.items.map((g: any) => g.id) }];
  big.meetingsStatus = { status: "ok", note: "" };
  big.links = Array.from({ length: 7 }, (_, i) => ({ name: `Link ${i}`, url: `https://example.test/${i}`, note: "" }));
  const screens = crawl(big, at(60), 900);
  const paths = screens.map((s) => s.path);
  for (const p of ["/repo/big/branches", "/repo/big/branches/2", "/repo/big/remote-branches", "/repo/big/remote-branches/2", "/repo/big/worktrees", "/repo/big/worktrees/2", "/repo/big/goals", "/repo/big/goals/2", "/meeting/big/goals", "/meeting/big/goals/2", "/links", "/links/2", "/goals/open", "/goals/open/2"]) {
    expect(paths, p).toContain(p);
  }
  expect(renderRoute(big, "/repo/big/branches/3", at(60), 900).status).toBe(404);
  expect(renderRoute(big, "/links/3", at(60), 900).status).toBe(404);
});

test("the one-branch rule's fail count only counts repositories with a failing health check; a busy repository with no health data or passing health is 'needs attention', not falsely a rule failure", () => {
  const g = JSON.parse(goldenRaw);
  g.repos = [
    { name: "blocked-no-health", path: "/r/b", github: null, defaultBranch: "main", branch: "wip/bdelanghe", head: "a", lastCommit: OBSERVED, wip: { local: true, origin: true, aheadOfMain: 0, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "blocked", reasons: ["blocked"], blockedBy: "waiting" },
    { name: "blocked-but-healthy", path: "/r/c", github: null, defaultBranch: "main", branch: "wip/bdelanghe", head: "a", lastCommit: OBSERVED, wip: { local: true, origin: true, aheadOfMain: 0, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "blocked", reasons: ["blocked"], blockedBy: "waiting", health: { branches: 1, extraBranches: [], extraBranchCount: 0, worktrees: 1, stashes: 0, dirty: 0, onBranch: "wip/bdelanghe", wipAhead: 0, wipBehind: 0, wipPushed: true, ok: true } },
  ];
  const h = renderRoute(g, "/repos", at(60), 900).html;
  expect(h).toContain("Needs attention");
  expect(h).toContain("2 repositories: blocked-no-health, blocked-but-healthy");
  expect(renderRoute(g, "/repos/fails-one-branch-rule", at(60), 900).status).toBe(404); // neither actually fails the rule
  expect(h).not.toContain("0 of 0 repositories pass"); // the rule line only appears when there is health data
  const g2 = JSON.parse(goldenRaw);
  g2.repos = [g.repos[1]]; // blocked, but health says it passes
  const h2 = renderRoute(g2, "/repos", at(60), 900).html;
  expect(h2).toContain("1 of 1 repositories pass the one-branch rule");
  expect(renderRoute(g2, "/repos/fails-one-branch-rule", at(60), 900).status).toBe(404);
});

test("a repository's status tile never duplicates the status word, and the remote-branches door explains the projection note", () => {
  const h = renderRoute(golden, "/repo/alpha", at(60), 900).html;
  expect(h).not.toMatch(/dirty[^<]*&mdash;[^<]*dirty/);
  expect(h).toContain("projections");
  const beta = renderRoute(golden, "/repo/beta", at(60), 900).html;
  expect(beta).toContain("fails the one-branch rule");
  expect(beta).not.toMatch(/no wip[^<]*&mdash;[^<]*no wip/);
});

test("when there is nothing behind a branches/remotes/worktrees door, the Facts tile says so instead of staying silent", () => {
  const g = JSON.parse(goldenRaw);
  g.repos[1].otherLocalBranches = []; g.repos[1].otherRemoteBranchesByBobby = []; g.repos[1].worktrees = [];
  const h = renderRoute(g, "/repo/beta", at(60), 900).html;
  expect(h).toContain("Other local branches: none.");
  expect(h).toContain("Other origin branches by Bobby: none.");
  expect(h).toContain("Worktrees: none.");
});

test("the 'ahead' roll-up line on /repos never reuses the Work-on-the-wip bucket's words over a different count", () => {
  const g = JSON.parse(goldenRaw);
  g.repos.push({ name: "healthy-ahead", path: "/r/h", github: null, defaultBranch: "main", branch: "wip/bdelanghe", head: "a", lastCommit: OBSERVED, wip: { local: true, origin: true, aheadOfMain: 1, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "ahead", reasons: ["ahead"], blockedBy: null, health: { branches: 1, extraBranches: [], extraBranchCount: 0, worktrees: 1, stashes: 0, dirty: 0, onBranch: "wip/bdelanghe", wipAhead: 1, wipBehind: 0, wipPushed: true, ok: true } });
  const h = renderRoute(g, "/repos", at(60), 900).html;
  // alpha also carries "ahead" as a reason (it is dirty) but sits behind Fails, not Work on the wip: the roll-up must say so with different words
  expect(h).toContain("Ahead of main (2: alpha, healthy-ahead)");
  expect(h).not.toContain("Work on the wip (2");
  expect(h).toContain(`href="/repos/work-on-the-wip"`); // the bucket itself has exactly one member
  const bucket = renderRoute(g, "/repos/work-on-the-wip", at(60), 900).html;
  expect(bucket).toContain("healthy-ahead");
  expect(bucket).not.toContain(">alpha<");
});

// ---- rule 6, made mechanical: every escaped leaf value from the payload must appear somewhere in the crawl, on a rich fixture that exercises blocked,
// unreadable, no health, a goals note, and an unavailable meetings read together.
test("every displayed leaf field from a rich payload is reachable somewhere in the crawl", () => {
  const rich = JSON.parse(goldenRaw);
  rich.notRepos = ["scratch", "node_modules"];
  rich.goals.note = "facto served a partial page";
  rich.repos.push(
    { name: "blocky", path: "/r/blocky", github: "https://github.com/empathic/blocky", defaultBranch: "main", branch: "wip/bdelanghe", head: "deadbee", lastCommit: OBSERVED, wip: { local: true, origin: true, aheadOfMain: 0, behindMain: 0, aheadOfOrigin: 0, behindOrigin: 0 }, uncommitted: 0, otherLocalBranches: ["old-feature"], otherRemoteBranchesByBobby: ["cake-cut/two"], worktrees: [{ path: "/r/blocky.wt", branch: "wt-b", head: "a", uncommitted: 0, missing: false }], problems: [], cake: false, status: "blocked", reasons: ["blocked"], blockedBy: "Alex reviews it" },
    { name: "unreadably", path: "/r/u", github: null, defaultBranch: "main", branch: null, head: null, lastCommit: null, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: null, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: ["permission denied reading .git"], cake: null, status: "unreadable", reasons: ["unreadable"], blockedBy: null },
  );
  delete rich.repos[0].health; delete rich.repos[1].health; // alpha, beta: no health (older-collector-style for these two)
  rich.meetings = []; rich.meetingsStatus = { status: "unavailable", note: "facto answered 503" };

  const screens = crawl(rich, at(60), 900);
  const all = screens.map((s) => s.html).join("\n");
  const must = (v: unknown, label: string) => { if (v === null || v === undefined || v === "") return; expect(all, `missing: ${label} = ${JSON.stringify(v)}`).toContain(esc(String(v))); };

  must(rich.root, "root"); must(rich.host, "host"); must(rich.authorRule, "authorRule"); must(rich.goals.note, "goals.note");
  for (const n of rich.notRepos) must(n, "notRepos[]");
  for (const r of rich.repos) {
    must(r.name, "repo.name"); must(r.branch, "repo.branch"); must(r.head, "repo.head"); must(r.blockedBy, "repo.blockedBy");
    for (const b of r.otherLocalBranches) must(b, "repo.otherLocalBranches[]");
    for (const b of r.otherRemoteBranchesByBobby) must(b, "repo.otherRemoteBranchesByBobby[]");
    for (const w of r.worktrees) must(w.branch, "worktree.branch");
    for (const p of r.problems) must(p, "repo.problems[]");
  }
  for (const g of rich.goals.items) { must(g.name, "goal.name"); must(g.next, "goal.next"); must(g.owner, "goal.owner"); must(g.context, "goal.context"); }
  for (const l of rich.links) { must(l.name, "link.name"); must(l.note, "link.note"); }
});

test("the schema bounds list sizes and string length", () => {
  const repo = (name: string) => ({ name, path: `/r/${name}`, github: null, defaultBranch: "main", branch: "main", head: "a", lastCommit: OBSERVED, wip: { local: false, origin: false, aheadOfMain: null, behindMain: null, aheadOfOrigin: null, behindOrigin: null }, uncommitted: 0, otherLocalBranches: [], otherRemoteBranchesByBobby: [], worktrees: [], problems: [], cake: false, status: "no-wip", reasons: ["no-wip"], blockedBy: null });
  const schema = JSON.parse(readFileSync(join(here, "../vendor/emp-hub.schema.json"), "utf8"));
  const withRepos = (repos: any[]) => ({ ...JSON.parse(goldenRaw), repos });
  expect(empHubProblems(schema, withRepos(Array.from({ length: 501 }, (_, i) => repo(`r${i}`)))).join()).toContain("more than 500 items");
  expect(empHubProblems(schema, withRepos([repo("x".repeat(2001))])).join()).toContain("longer than 2000");
  expect(empHubProblems(schema, withRepos([repo("x")]))).toEqual([]);
});
