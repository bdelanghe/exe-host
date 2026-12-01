// The emp-hub page: the pushed payload (programs/emp-hub/collect.ts in bdelanghe/home) as a set of small screens joined by real links ("doors"), for a
// screen reader. Every screen: one <h1>, a one-line lede, at most six things, then doors (back, menu, next/previous). No details/summary/accordion/toggle,
// no JavaScript, no :target tricks. Every value is escaped; an internal door is built only from the route constructors below (never from payload text); an
// external link is made only from an http(s) URL via `extLink`. A payload from an older collector (no health, why, meetings, links) must render on every
// route without throwing: those fields are read defensively. A truly broken shape (e.g. repos: null) still throws, so the PUT check and the GET notice
// page can tell "no data" apart from "this cannot be rendered".
//
// renderRouteStrict(tree, path, nowMs, staleAfter) is the throwing core: `crawlAll` (the PUT render check) relies on it throwing for a broken payload and
// on RouteNotFound for a route that resolves to nothing. renderRoute never throws: it wraps renderRouteStrict and serves a "could not be rendered" notice
// instead, same contract as before.
const PAGE = 6;
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const safeUrl = (u: unknown): string | null => (typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const extLink = (url: unknown, text: string) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}">${esc(text)}</a>` : esc(text); };
const isZulip = (u: string): boolean => { try { return /(^|\.)zulip(chat)?\./i.test(new URL(u).hostname); } catch { return false; } };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const when = (iso: string | null | undefined): string => {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "unknown";
  const d = new Date(t), p = (n: number) => String(n).padStart(2, "0");
  return `<time datetime="${esc(iso)}">${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC</time>`;
};
export const ago = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} seconds ago`;
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ul = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "");

// The facto record of a repository (label Repo, name "<owner>/<name>"), as a link to facto's query page. No facto link or no GitHub URL = no link.
export const factoRepoLink = (r: any, links: any[] | undefined): string => {
  const base = safeUrl((links ?? []).find((l: any) => l?.name === "facto")?.url), m = typeof r.github === "string" ? r.github.match(/^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)$/) : null;
  if (!base || !m || /['\\]/.test(m[1])) return "";
  const q = `MATCH (n:Repo) WHERE n.name = '${m[1]}' RETURN n, properties(n) AS p`;
  return extLink(`${base.replace(/\/+$/, "")}/?${new URLSearchParams({ graph: "pkg", lang: "cypher", q })}`, `${r.name} in facto`);
};

// ---- route constructors: the only place an internal href is built. The parser below recognises exactly these shapes.
const seg = (s: string) => encodeURIComponent(s);
const pg = (n: number) => (n > 1 ? `/${n}` : "");
const hrefMenu = () => `/`;
const hrefCycle = (page = 1) => `/cycle${pg(page)}`;
const hrefGoalsIndex = () => `/goals`;
const hrefGoalsGroup = (group: string, page = 1) => `/goals/${seg(group)}${pg(page)}`;
const hrefGoal = (slug: string) => `/goal/${seg(slug)}`;
const hrefReposIndex = () => `/repos`;
const hrefReposBucket = (bucket: string, page = 1) => `/repos/${seg(bucket)}${pg(page)}`;
const hrefRepo = (name: string) => `/repo/${seg(name)}`;
const hrefRepoSub = (name: string, sub: string, page = 1) => `/repo/${seg(name)}/${sub}${pg(page)}`;
const hrefMeetings = (page = 1) => `/meetings${pg(page)}`;
const hrefMeeting = (slug: string) => `/meeting/${seg(slug)}`;
const hrefMeetingGoals = (slug: string, page = 1) => `/meeting/${seg(slug)}/goals${pg(page)}`;
const hrefLinks = (page = 1) => `/links${pg(page)}`;

// ---- the data model: statuses, goal groups, repository buckets (all pure; no I/O)
const ORDER = ["blocked", "unreadable", "dirty", "needs-rebase", "off-wip", "extra-branches", "unpushed", "ahead", "no-wip", "clean"];
const LABEL: Record<string, string> = { blocked: "Blocked", unreadable: "Unreadable", dirty: "Dirty", "needs-rebase": "Needs rebase", "off-wip": "Off wip", "extra-branches": "Extra branches", unpushed: "Unpushed", ahead: "Work on the wip", "no-wip": "No wip", clean: "Clean" };
const STATUS_CLASS: Record<string, "ok" | "warn" | "bad" | "info"> = { blocked: "bad", unreadable: "bad", dirty: "warn", "needs-rebase": "warn", "off-wip": "warn", "extra-branches": "warn", unpushed: "warn", ahead: "info", "no-wip": "ok", clean: "ok" };
const QUIET2 = new Set(["clean", "no-wip"]); // nothing to act on and nothing pending review
const word = (s: string) => (LABEL[s] ?? String(s)).toLowerCase();
const statusSpan = (s: string) => `<span class="status status-${STATUS_CLASS[s] ?? "warn"}">${esc(word(s))}</span>`;

// What there is to act on in a repository. A missing wip branch is not one by itself; it is reported only beside something that is.
export function attentionOf(r: any, wipBranch: string): string[] {
  const w = r.wip ?? {};
  const a: string[] = [];
  const reasons: string[] = Array.isArray(r.reasons) ? r.reasons : [];
  if (r.blockedBy) a.push(`blocked: ${r.blockedBy}`);
  for (const p of r.problems ?? []) a.push(`unreadable: ${p}`);
  const behind = w.behindMain ?? 0, h = r.health ?? {};
  if (r.uncommitted === null) a.push("uncommitted files: unknown");
  else if (r.uncommitted > 0) a.push(plural(r.uncommitted, "uncommitted file"));
  if (behind > 0) a.push(`wip is ${plural(behind, "commit")} behind ${r.defaultBranch}`);
  if (reasons.includes("off-wip")) a.push(`checked out on ${r.branch ?? "a detached head"}, not ${wipBranch}`);
  if ((r.otherRemoteBranchesByBobby ?? []).length) a.push(`${plural(r.otherRemoteBranchesByBobby.length, "other origin branch", "other origin branches")} by Bobby`);
  if (reasons.includes("unpushed")) a.push(w.origin ? `wip is ${plural(w.aheadOfOrigin ?? 0, "commit")} ahead of origin's copy of it, not pushed` : "wip branch not on origin, not pushed");
  if ((r.otherLocalBranches ?? []).length) a.push(plural(r.otherLocalBranches.length, "other local branch", "other local branches"));
  if (typeof h.stashes === "number" && h.stashes > 0) a.push(plural(h.stashes, "stash", "stashes"));
  if (typeof h.worktrees === "number" && h.worktrees > 1 && !(r.worktrees ?? []).length) a.push(plural(h.worktrees - 1, "extra worktree"));
  if (a.length && !reasons.includes("unreadable") && !w.local) a.push("no local wip branch");
  return a;
}

// The one-branch rule (collector: health): why a repository fails it, as plain facts; [] = it passes or there is no health. Optional field.
export function healthFacts(r: any, wipBranch: string): string[] {
  const h = r.health;
  if (!h || h.ok) return [];
  const a: string[] = [];
  const n = h.extraBranchCount ?? 0;
  if (n > 0) a.push(`${plural(n, "extra branch", "extra branches")}: ${(h.extraBranches ?? []).join(", ")}${n > (h.extraBranches ?? []).length ? ` and ${n - h.extraBranches.length} more` : ""}`);
  if (!r.wip?.local) a.push("no local wip branch");
  if (h.onBranch !== wipBranch) a.push(`checked out on ${h.onBranch ? h.onBranch : "a detached head"}, not ${wipBranch}`);
  if (h.stashes === null) a.push("stashes unknown"); else if (h.stashes > 0) a.push(plural(h.stashes, "stash", "stashes"));
  if (h.worktrees === null) a.push("worktrees unknown"); else if (h.worktrees > 1) a.push(plural(h.worktrees - 1, "extra worktree"));
  if (h.dirty === null) a.push("uncommitted files unknown"); else if (h.dirty > 0) a.push(plural(h.dirty, "uncommitted file"));
  if (h.wipBehind === null) { if (r.wip?.local) a.push(`not compared with origin/${r.defaultBranch}`); } else if (h.wipBehind > 0) a.push(`${h.wipBehind} behind ${r.defaultBranch}`);
  if (!h.wipPushed && r.wip?.local) a.push("wip not pushed");
  if (!a.length) a.push("does not pass");
  return a;
}

// one short line of live facts for a repository, used as a door subtitle in a repository bucket list
function repoLine(r: any, wipBranch: string): string {
  const attention0 = attentionOf(r, wipBranch);
  const hf = healthFacts(r, wipBranch);
  const chosen = r.health && !r.health.ok ? hf : attention0.length ? attention0 : hf;
  const list = chosen.length ? chosen : (Array.isArray(r.reasons) ? r.reasons.map(word) : [word(r.status)]);
  return list.slice(0, 3).join("; ");
}
function quietSubtitle(r: any): string {
  const w = r.wip ?? {};
  const where = r.branch ? `on ${r.branch}` : "on a detached head";
  const wip = !(w.local || w.origin) ? "no wip branch" : w.aheadOfMain === null || w.behindMain === null ? "wip, main not compared" : w.aheadOfMain > 0 ? `wip ${plural(w.aheadOfMain, "commit")} ahead of main${w.origin ? ", on origin" : ", local only"}` : `wip, level with main${w.local && !w.origin ? ", local only (nothing to push)" : ""}`;
  return `${where}, ${wip}`;
}
const BUCKET_LABEL: Record<string, string> = { "fails-one-branch-rule": "Fails the one-branch rule", "needs-attention": "Needs attention", "work-on-the-wip": "Work on the wip", quiet: "Quiet" };
const BUCKETS = Object.keys(BUCKET_LABEL);
// Every repository falls in exactly one bucket, and "fails the one-branch rule" means exactly that: the rule's own health check failed. A busy status
// the rule itself does not check (blocked, or busy with no health data from an older collector) is "needs attention" instead, so the rule's pass/fail
// count is never misrepresented by a bucket that is really about something else.
function bucketOf(r: any): string {
  if (r.health && !r.health.ok) return "fails-one-branch-rule";
  if (r.status === "ahead") return "work-on-the-wip";
  if (QUIET2.has(r.status)) return "quiet";
  return "needs-attention";
}

const GROUPS = ["In progress", "Open", "Blocked", "Other status", "Done"];
const GROUP_SLUG = ["in-progress", "open", "blocked", "other-status", "done"];
const GOAL_CLASS: Array<"ok" | "warn" | "bad" | "info"> = ["info", "warn", "bad", "warn", "ok"];
const groupOf = (status: unknown): number => { const s = String(status ?? "").toLowerCase(); return s === "in-progress" ? 0 : s === "open" ? 1 : s === "blocked" ? 2 : s === "done" || s === "closed" ? 4 : 3; };
const isCycle = (g: any) => Array.isArray(g.why) && g.why.includes("cycle");

function slugify(id: string, stripPrefix: string, used: Set<string>): string {
  const base = String(id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(new RegExp(`^${stripPrefix}-`), "") || stripPrefix;
  let k = base, n = 2;
  while (used.has(k)) k = `${base}-${n++}`;
  used.add(k);
  return k;
}
function buildSlugs(ids: string[], stripPrefix: string): Map<string, string> {
  const used = new Set<string>(), map = new Map<string, string>();
  for (const id of ids) map.set(id, slugify(id, stripPrefix, used));
  return map;
}

// ---- shared derived model for a valid payload (health/why/meetings/links are read defensively; repos/goals/notRepos/root/host/observedAt are not)
function buildModel(t: any) {
  const repos: any[] = t.repos;
  if (!Array.isArray(repos)) throw new TypeError("repos must be an array");
  const goalsBlock = t.goals;
  if (!goalsBlock || typeof goalsBlock !== "object") throw new TypeError("goals must be an object");
  const items: any[] = goalsBlock.status === "ok" && Array.isArray(goalsBlock.items) ? goalsBlock.items : [];
  const links: any[] = Array.isArray(t.links) ? t.links : [];
  const meetings: any[] = Array.isArray(t.meetings) ? t.meetings : [];
  const meetingsStatus = t.meetingsStatus && typeof t.meetingsStatus === "object" ? t.meetingsStatus : null;
  const notRepos: string[] = Array.isArray(t.notRepos) ? t.notRepos : [];

  const goalSlugs = buildSlugs(items.map((g) => String(g.id)), "goal");
  const meetingSlugs = buildSlugs(meetings.map((m) => String(m.id)), "meeting");
  const nameOf = new Map<string, string>(items.map((g) => [String(g.id), g.name]));
  const meetingOfGoal = new Map<string, string>();
  for (const m of meetings) for (const gid of Array.isArray(m.goals) ? m.goals : []) meetingOfGoal.set(String(gid), String(m.id));

  const cycle = items.filter(isCycle).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || String(a.id).localeCompare(String(b.id)));
  const rest = items.filter((g) => !isCycle(g));
  const byGroup = GROUPS.map((_, gi) => rest.filter((g) => groupOf(g.status) === gi));

  const buckets: Record<string, any[]> = { "fails-one-branch-rule": [], "needs-attention": [], "work-on-the-wip": [], quiet: [] };
  for (const r of repos) buckets[bucketOf(r)].push(r);
  const rated = repos.filter((r) => r.health);
  const failing = rated.filter((r) => !r.health.ok);

  const wipBranch = typeof t.wipBranch === "string" ? t.wipBranch : "";
  return { repos, items, links, meetings, meetingsStatus, notRepos, goalsBlock, goalSlugs, meetingSlugs, nameOf, meetingOfGoal, cycle, rest, byGroup, buckets, rated, failing, wipBranch };
}

// ---- pagination
function page<T>(items: T[], pageNo: number): { slice: T[]; pages: number } | null {
  const pages = Math.max(1, Math.ceil(items.length / PAGE));
  if (pageNo > pages) return null;
  return { slice: items.slice((pageNo - 1) * PAGE, pageNo * PAGE), pages };
}

// ---- screen assembly
const STYLE = `<style>
:root{--ink:#17171c;--paper:#fff;--muted:#565660;--accent:#1f5fae;--ok:#0f6b3c;--warn:#7a4e00;--bad:#a0201f;--info:#1f5fae;--line:var(--ink);--drop:.22em .22em 0 var(--line);color-scheme:light dark}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--ink:#ededf2;--paper:#15151a;--muted:#b7b7c2;--accent:#8ab4ff;--ok:#5fd99a;--warn:#f0c869;--bad:#ff9a92;--info:#8ab4ff;--line:#cfcfd9;--drop:.22em .22em 0 #000}}
:root[data-theme="dark"]{--ink:#ededf2;--paper:#15151a;--muted:#b7b7c2;--accent:#8ab4ff;--ok:#5fd99a;--warn:#f0c869;--bad:#ff9a92;--info:#8ab4ff;--line:#cfcfd9;--drop:.22em .22em 0 #000}
*{box-sizing:border-box}
body{background:var(--paper);color:var(--ink);margin:0;font:clamp(.8rem,min(2.2vh,3.6vw),1.15rem)/1.42 system-ui,sans-serif}
.screen{min-height:100dvh;padding:1.1em 16px 2em;max-width:44em;margin:auto;display:flex;flex-direction:column;gap:.9em}
h1{font-size:1.65em;line-height:1.1;margin:.1em 0 0}
.lede{color:var(--muted);margin:0;max-width:38em}
.things{list-style:none;padding:0;margin:0;display:grid;gap:.7em}
.thing{border:.14em solid var(--line);box-shadow:var(--drop);padding:.6em .75em;border-radius:.7em .55em .68em .5em;background:var(--paper)}
.thing b{display:block;font-size:1.05em}
.thing .sub{display:block;color:var(--muted);font-size:.92em;margin-top:.15em}
a.door{color:inherit;text-decoration:none;display:block}
a.door:hover{text-decoration:underline}
li.thing:nth-child(odd){rotate:-.5deg}li.thing:nth-child(even){rotate:.45deg}
nav{display:flex;gap:.6em;flex-wrap:wrap;border-top:.12em solid var(--line);padding-top:.7em;margin-top:.2em}
nav a{border:.12em solid var(--line);padding:.3em .7em;border-radius:.6em;text-decoration:none;color:inherit;box-shadow:.12em .12em 0 var(--line);background:var(--paper)}
nav a:hover{translate:.08em .08em;box-shadow:.06em .06em 0 var(--line)}
a:focus-visible,nav a:focus-visible{outline:.2em solid var(--accent);outline-offset:.15em}
.status{font-weight:700}
.status-ok{color:var(--ok)}.status-warn{color:var(--warn)}.status-bad{color:var(--bad)}.status-info{color:var(--info)}
.notice{border:.14em solid var(--line);padding:.5em .7em;font-weight:600}
blockquote{margin:0;padding:.3em 0 .3em .8em;border-left:.25em solid var(--line)}
@media (prefers-reduced-motion:reduce),(prefers-contrast:more){li.thing{rotate:none!important}}
</style>`;
const head = (title: string) => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>${STYLE}</head><body>`;
const tail = `</body></html>\n`;
const notice = (msg: string) => `<p class="notice" role="status">${msg}</p>`;

// Every screen's nav carries Menu (the one exception is the menu screen itself, which passes no nav at all: a landmark with nothing in it is worse than
// none). `back` is always the screen that actually links here: a detail screen's parent is the specific listing page holding it, not just the menu.
type NavOpt = { back?: [string, string]; next?: [string, string]; prev?: [string, string] };
function navHtml(n: NavOpt): string {
  const items: string[] = [];
  if (n.prev) items.push(`<a href="${esc(n.prev[0])}">${esc(n.prev[1])}</a>`);
  // skip a "back" that is just the menu again: the Menu door below already covers it, and a screen reader should not hear the same link twice
  if (n.back && n.back[0] !== hrefMenu()) items.push(`<a href="${esc(n.back[0])}">${esc(n.back[1])}</a>`);
  items.push(`<a href="${hrefMenu()}">Menu</a>`);
  if (n.next) items.push(`<a href="${esc(n.next[0])}">${esc(n.next[1])}</a>`);
  return `<nav aria-label="Doors">${items.join("")}</nav>`;
}
// Shared prev/next construction for every paged list screen, so the range wording ("Previous: branches 1 to 6 of 7") is written once.
function pagedNav(opts: { back: [string, string]; hrefAt: (n: number) => string; pageNo: number; pages: number; total: number; unit: string; unitPlural?: string }): string {
  const plu = opts.unitPlural ?? `${opts.unit}s`;
  const prevEnd = (opts.pageNo - 1) * PAGE, prevStart = prevEnd - PAGE + 1;
  return navHtml({
    back: opts.back,
    prev: opts.pageNo > 1 ? [opts.hrefAt(opts.pageNo - 1), `Previous: ${plu} ${prevStart} to ${prevEnd} of ${opts.total}`] : undefined,
    next: opts.pageNo < opts.pages ? [opts.hrefAt(opts.pageNo + 1), `Next: ${plu} ${opts.pageNo * PAGE + 1} to ${Math.min((opts.pageNo + 1) * PAGE, opts.total)} of ${opts.total}`] : undefined,
  });
}
function door(href: string, label: string, subtitle: string): string {
  return `<a class="door" href="${esc(href)}"><b>${esc(label)}</b>${subtitle ? `<span class="sub">${subtitle}</span>` : ""}</a>`;
}
// A tile's inner content may be block-level markup (lists, a blockquote), so it is wrapped in a div, not a span.
function tile(label: string, inner: string): string {
  return `<b>${esc(label)}</b><div class="sub">${inner}</div>`;
}
function screen(opts: { title: string; h1: string; lede: string; staleNotice: string; intro?: string; things: string[]; nav: string }): string {
  if (opts.things.length > PAGE) throw new Error(`screen "${opts.title}" has more than ${PAGE} things`);
  return `${head(opts.title)}<div class="screen"><h1>${esc(opts.h1)}</h1>${opts.staleNotice}<p class="lede">${opts.lede}</p>${opts.intro ?? ""}${opts.things.length ? `<ul class="things">${opts.things.map((x) => `<li class="thing">${x}</li>`).join("")}</ul>` : ""}${opts.nav}</div>${tail}`;
}

class RouteNotFound extends Error {}

function notFoundPage(): string {
  return `${head("Not found")}<div class="screen"><h1>Not found</h1><p class="lede">There is no screen at this address.</p>${navHtml({})}</div>${tail}`;
}
function noDataPage(): string {
  return `${head("Empathic hub")}<div class="screen"><h1>Empathic hub</h1>${notice("No data has been received yet. Last seen: never.")}</div>${tail}`;
}
function unrenderablePage(at: string | null): string {
  return `${head("Empathic hub")}<div class="screen"><h1>Empathic hub</h1>${notice(`Last seen ${when(at)}: the stored copy could not be rendered, so there is nothing newer to show.`)}</div>${tail}`;
}

// ---- route parsing: the only shapes `dispatch` will see. Page numbers are canonical: page 1 has no suffix; "/1", "/0", a leading zero, or non-digits is
// not a route (404), and so is anything decodeURIComponent cannot parse.
type Route =
  | { k: "menu" }
  | { k: "cycle"; page: number }
  | { k: "goalsIndex" }
  | { k: "goalsGroup"; group: number; page: number }
  | { k: "goal"; slug: string }
  | { k: "reposIndex" }
  | { k: "reposBucket"; bucket: string; page: number }
  | { k: "repo"; name: string }
  | { k: "repoSub"; name: string; sub: "branches" | "remote-branches" | "worktrees" | "goals"; page: number }
  | { k: "meetings"; page: number }
  | { k: "meeting"; slug: string }
  | { k: "meetingGoals"; slug: string; page: number }
  | { k: "links"; page: number };

function validPage(s: string | undefined): number | null {
  if (s === undefined) return 1;
  if (!/^[0-9]+$/.test(s) || s === "0" || s === "1" || /^0/.test(s)) return null;
  return Number(s);
}
function dec(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

export function parseRoute(pathname: string): Route | null {
  if (pathname === "/") return { k: "menu" };
  let m: RegExpExecArray | null;
  if ((m = /^\/cycle(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[1]); return p ? { k: "cycle", page: p } : null; }
  if (pathname === "/goals") return { k: "goalsIndex" };
  if ((m = /^\/goals\/([^/]+)(?:\/([^/]+))?$/.exec(pathname))) {
    const g = dec(m[1]); const gi = g === null ? -1 : GROUP_SLUG.indexOf(g);
    if (gi < 0) return null;
    const p = validPage(m[2]); return p ? { k: "goalsGroup", group: gi, page: p } : null;
  }
  if ((m = /^\/goal\/([^/]+)$/.exec(pathname))) { const s = dec(m[1]); return s === null ? null : { k: "goal", slug: s }; }
  if (pathname === "/repos") return { k: "reposIndex" };
  if ((m = /^\/repos\/([^/]+)(?:\/([^/]+))?$/.exec(pathname))) {
    const b = dec(m[1]); if (b === null || !BUCKETS.includes(b)) return null;
    const p = validPage(m[2]); return p ? { k: "reposBucket", bucket: b, page: p } : null;
  }
  if ((m = /^\/repo\/([^/]+)\/(branches|remote-branches|worktrees|goals)(?:\/([^/]+))?$/.exec(pathname))) {
    const name = dec(m[1]); if (name === null) return null;
    const p = validPage(m[3]); return p ? { k: "repoSub", name, sub: m[2] as any, page: p } : null;
  }
  if ((m = /^\/repo\/([^/]+)$/.exec(pathname))) { const n = dec(m[1]); return n === null ? null : { k: "repo", name: n }; }
  if ((m = /^\/meetings(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[1]); return p ? { k: "meetings", page: p } : null; }
  if ((m = /^\/meeting\/([^/]+)\/goals(?:\/([^/]+))?$/.exec(pathname))) {
    const s = dec(m[1]); if (s === null) return null;
    const p = validPage(m[2]); return p ? { k: "meetingGoals", slug: s, page: p } : null;
  }
  if ((m = /^\/meeting\/([^/]+)$/.exec(pathname))) { const s = dec(m[1]); return s === null ? null : { k: "meeting", slug: s }; }
  if ((m = /^\/links(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[1]); return p ? { k: "links", page: p } : null; }
  return null;
}

// ---- goal / repo / meeting rendering helpers shared by list and detail screens
function goalFactLines(g: any, pageMs: number, showStatus: boolean): string {
  const writtenMs = Date.parse(g.observedAt ?? ""), lag = pageMs - writtenMs;
  const older = Number.isFinite(lag) && lag > 6 * 3600 * 1000 ? `, ${ago(lag).replace(" ago", "")} before this page's git reads` : "";
  const gi = groupOf(g.status);
  const lines = [
    showStatus ? `Status: ${g.status ? `<span class="status status-${GOAL_CLASS[gi]}">${esc(g.status)}</span>` : "unknown"}.` : "",
    `Owner: ${esc(g.owner ?? "unknown")}.`,
    Number.isInteger(g.priority) ? `Priority: ${g.priority}.` : "",
    `Text written: ${when(g.observedAt)}${older}.`,
  ].filter(Boolean);
  return lines.join(" ");
}
// Doors to a page of goals: labels are usually just the goal's name, but when two goals on the same screen share a name (link text must be unique and
// meaningful out of context for a screen reader) each gets its id appended.
function goalDoors(list: any[], slugs: Map<string, string>, pageMs: number): string[] {
  const counts = new Map<string, number>();
  for (const g of list) counts.set(g.name, (counts.get(g.name) ?? 0) + 1);
  return list.map((g) => {
    const slug = slugs.get(String(g.id))!;
    const label = (counts.get(g.name) ?? 0) > 1 ? `${g.name} (${slug})` : g.name;
    return door(hrefGoal(slug), label, goalDoorSubtitle(g, pageMs));
  });
}
function goalDoorSubtitle(g: any, pageMs: number): string {
  const gi = groupOf(g.status);
  return `${g.status ? `<span class="status status-${GOAL_CLASS[gi]}">${esc(g.status)}</span>` : "unknown"} &middot; Priority: ${Number.isInteger(g.priority) ? g.priority : "none"} &middot; Owner: ${esc(g.owner ?? "unknown")}`;
}

function repoDoorSubtitle(r: any, wipBranch: string): string {
  const b = bucketOf(r);
  return b === "quiet" || b === "work-on-the-wip" ? esc(quietSubtitle(r)) : `${statusSpan(r.status)}: ${esc(repoLine(r, wipBranch))}`;
}

// ---- the menu
function renderMenu(m: ReturnType<typeof buildModel>, t: any, staleNotice: string): string {
  const goalsUnavailable = m.goalsBlock.status === "unavailable";
  const started = m.cycle.filter((g) => groupOf(g.status) !== 1).length;
  const pass = m.rated.length - m.failing.length;
  const failNames = m.failing.length > 0 && m.failing.length <= 3 ? `; ${m.failing.map((r: any) => esc(r.name)).join(", ")} fail${m.failing.length === 1 ? "s" : ""}` : "";
  const reposSub = m.rated.length ? `${m.repos.length} repositories; ${pass} of ${m.rated.length} pass the one-branch rule${failNames}` : `${m.repos.length} repositories`;
  const otherTotal = m.rest.length;
  const things = [
    door(hrefCycle(), "This cycle", goalsUnavailable ? "could not be read" : m.cycle.length ? `${plural(m.cycle.length, "goal")}, ${started} started` : "no goals this cycle"),
    door(hrefGoalsIndex(), "Other goals", goalsUnavailable ? "could not be read" : otherTotal ? plural(otherTotal, "goal") : "none"),
    door(hrefReposIndex(), "Repositories", reposSub),
  ];
  if (m.meetings.length || m.meetingsStatus?.status === "unavailable") things.push(door(hrefMeetings(), "Meetings", m.meetings.length ? `${plural(m.meetings.length, "meeting")}: ${esc(m.meetings[0].name)}` : "could not be read"));
  if (m.links.length) things.push(door(hrefLinks(), "Links", plural(m.links.length, "link")));
  // the stale notice already says when it was last seen; otherwise the menu says so itself
  const observedLine = staleNotice ? "" : `<p>Observed ${when(t.observedAt)} on ${esc(t.host)}.</p>`;
  return screen({
    title: "Empathic hub",
    h1: "Empathic hub",
    lede: "Bobby's Empathic work: this cycle's goals, his other goals, and the state of his checkouts.",
    intro: observedLine,
    staleNotice,
    things,
    nav: "",
  });
}

// ---- This cycle
function renderCycle(m: ReturnType<typeof buildModel>, pageNo: number, pageMs: number, staleNotice: string): string {
  if (!m.cycle.length && pageNo !== 1) throw new RouteNotFound();
  const p = page(m.cycle, pageNo);
  if (!p) throw new RouteNotFound();
  const unavailable = m.goalsBlock.status === "unavailable" ? notice(`Goals could not be read this time: ${esc(m.goalsBlock.note)}.`) : "";
  const things = goalDoors(p.slice, m.goalSlugs, pageMs);
  return screen({
    title: `This cycle (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "This cycle" : `This cycle, page ${pageNo}`,
    lede: "The goals set at cycle planning, in priority order. A status of open means not started.",
    intro: `${unavailable}${pageNo === 1 ? `<p>Each goal gives the outcome wanted. Next (its goal screen) gives the action to take. Goal text is written by a person or an agent and can be older than the repository facts, which are read from git every round; each goal says when its text was written. An owner whose name starts with work- or personal- is a fleet agent seat, not a person.</p>` : ""}`,
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefMenu(), "Menu"], hrefAt: hrefCycle, pageNo, pages: p.pages, total: m.cycle.length, unit: "goal" }),
  });
}

// ---- Other goals: index of groups, then per-group paged lists
function renderGoalsIndex(m: ReturnType<typeof buildModel>, staleNotice: string): string {
  const things = GROUPS.map((label, gi) => m.byGroup[gi].length ? door(hrefGoalsGroup(GROUP_SLUG[gi]), label, plural(m.byGroup[gi].length, "goal")) : "").filter(Boolean);
  const unavailable = m.goalsBlock.status === "unavailable";
  const notice1 = unavailable ? notice(`Goals could not be read this time: ${esc(m.goalsBlock.note)}.`) : "";
  const note = m.goalsBlock.status === "ok" && m.goalsBlock.note ? `<p>${esc(m.goalsBlock.note)}</p>` : "";
  return screen({
    title: "Other goals",
    h1: "Other goals",
    lede: unavailable ? "Goals outside this cycle." : m.rest.length ? "Goals outside this cycle, grouped by status." : "No goals outside this cycle.",
    intro: `${notice1}${note}<p>Each goal gives the outcome wanted, then its goal screen gives Next (the action to take) and its facts. Goal text is written by a person or an agent and can be older than the repository facts, which are read from git every round; each goal says when its text was written. An owner whose name starts with work- or personal- is a fleet agent seat, not a person.</p>`,
    staleNotice,
    things,
    nav: navHtml({ back: [hrefMenu(), "Menu"] }),
  });
}
function renderGoalsGroup(m: ReturnType<typeof buildModel>, group: number, pageNo: number, pageMs: number, staleNotice: string): string {
  const list = m.byGroup[group];
  if (!list.length) throw new RouteNotFound();
  const p = page(list, pageNo);
  if (!p) throw new RouteNotFound();
  const label = GROUPS[group];
  const things = goalDoors(p.slice, m.goalSlugs, pageMs);
  return screen({
    title: `${label} (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? label : `${label}, page ${pageNo}`,
    lede: `${plural(list.length, "goal")} with status ${label.toLowerCase()}.`,
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefGoalsIndex(), "Other goals"], hrefAt: (n) => hrefGoalsGroup(GROUP_SLUG[group], n), pageNo, pages: p.pages, total: list.length, unit: "goal" }),
  });
}

// ---- one goal: "back" goes to the specific page of the specific list (This cycle, or its status group) that actually holds a door to it
function renderGoal(m: ReturnType<typeof buildModel>, slug: string, pageMs: number, staleNotice: string): string {
  const entry = [...m.goalSlugs.entries()].find(([, s]) => s === slug);
  if (!entry) throw new RouteNotFound();
  const g = m.items.find((x) => String(x.id) === entry[0]);
  if (!g) throw new RouteNotFound();
  const things: string[] = [];
  things.push(tile("Next", g.next ? esc(g.next) : "none recorded."));
  const repo = typeof g.repo === "string" ? m.repos.find((r) => r.name === g.repo) : null;
  const repoFact = g.repo ? (repo ? `Repository: ${door(hrefRepo(repo.name), repo.name, "")}.` : `Repository: ${esc(g.repo)}.`) : "";
  things.push(tile("Facts", `${goalFactLines(g, pageMs, true)}${repoFact ? ` ${repoFact}` : ""}`));
  if (g.doc) things.push(tile("Document", safeUrl(g.doc) ? extLink(g.doc, isZulip(g.doc) ? `Planning topic for ${g.name}` : `Document for ${g.name}`) : esc(g.doc)));
  if (typeof g.context === "string" && g.context) things.push(tile("What was said", `<blockquote><p>${esc(g.context)}</p></blockquote><p>Reference, not a task: the task is Next, above.</p>`));
  const meetingId = m.meetingOfGoal.get(entry[0]);
  if (meetingId) { const meeting = m.meetings.find((x) => String(x.id) === meetingId); if (meeting) things.push(door(hrefMeeting(m.meetingSlugs.get(meetingId)!), "From the meeting", esc(meeting.name))); }
  const cycleIdx = m.cycle.findIndex((x) => String(x.id) === entry[0]);
  const back: [string, string] = cycleIdx >= 0
    ? [hrefCycle(Math.floor(cycleIdx / PAGE) + 1), "This cycle"]
    : (() => { const gi = groupOf(g.status), idx = m.byGroup[gi].findIndex((x) => String(x.id) === entry[0]); return [hrefGoalsGroup(GROUP_SLUG[gi], Math.floor(Math.max(idx, 0) / PAGE) + 1), GROUPS[gi]]; })();
  return screen({
    title: g.name,
    h1: g.name,
    lede: "The outcome wanted for this goal.",
    staleNotice,
    things,
    nav: navHtml({ back }),
  });
}

// ---- Repositories index, buckets, and one repository
function renderReposIndex(m: ReturnType<typeof buildModel>, t: any, staleNotice: string): string {
  const things = BUCKETS.map((b) => {
    const list = m.buckets[b];
    if (!list.length) return "";
    const names = list.length <= 3 ? `: ${list.map((r: any) => esc(r.name)).join(", ")}` : "";
    return door(hrefReposBucket(b), BUCKET_LABEL[b], `${plural(list.length, "repository", "repositories")}${names}`);
  }).filter(Boolean);
  const pass = m.rated.length - m.failing.length;
  const ruleLine = m.rated.length ? `<p>${pass} of ${m.rated.length} repositories pass the one-branch rule: one local branch (the wip), checked out, clean, no stashes, no extra worktrees, not behind the default branch, pushed. It does not check that the code builds.</p>` : "";
  // the roll-up is one sentence, not a list: a screen reader should not count it among the screen's things. "ahead" gets its own wording here (not
  // LABEL.ahead, "Work on the wip") because this counts every repository with that reason, which is not the same set as the Work-on-the-wip bucket door
  // (a repository with that reason but failing health sits behind Fails instead): the two must never read the same words over different counts.
  const ROLLUP_LABEL: Record<string, string> = { ...LABEL, ahead: "Ahead of main" };
  const statuses = ORDER.filter((s) => m.repos.some((r: any) => (r.reasons ?? [r.status]).includes(s)));
  const rollup = statuses.length ? `<p>By status: ${statuses.map((s) => {
    const rs = m.repos.filter((r: any) => (r.reasons ?? [r.status]).includes(s));
    const names = s === "blocked" ? rs.map((r: any) => `${esc(r.name)}${r.blockedBy ? ` (${esc(r.blockedBy)})` : ""}`).join(", ") : rs.map((r: any) => esc(r.name)).join(", ");
    return `${ROLLUP_LABEL[s]} (${rs.length}: ${names})`;
  }).join("; ")}.</p>` : "";
  const notRepos = m.notRepos.length ? `<p>Other directories under ${esc(t.root)}, not git repositories: ${esc(m.notRepos.join(", "))}.</p>` : "";
  return screen({
    title: "Repositories",
    h1: "Repositories",
    lede: `${plural(m.repos.length, "repository", "repositories")} under ${esc(t.root)}.`,
    intro: `<p>"By Bobby" below means ${esc(t.authorRule)}.</p>${ruleLine}${rollup}${notRepos}`,
    staleNotice,
    things,
    nav: navHtml({ back: [hrefMenu(), "Menu"] }),
  });
}
function renderReposBucket(m: ReturnType<typeof buildModel>, bucket: string, pageNo: number, staleNotice: string): string {
  const list = m.buckets[bucket];
  if (!list.length) throw new RouteNotFound();
  const p = page(list, pageNo);
  if (!p) throw new RouteNotFound();
  const label = BUCKET_LABEL[bucket];
  const things = p.slice.map((r: any) => door(hrefRepo(r.name), r.name, repoDoorSubtitle(r, m.wipBranch)));
  return screen({
    title: `${label} (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? label : `${label}, page ${pageNo}`,
    lede: `${plural(list.length, "repository", "repositories")}.`,
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefReposIndex(), "Repositories"], hrefAt: (n) => hrefReposBucket(bucket, n), pageNo, pages: p.pages, total: list.length, unit: "repository", unitPlural: "repositories" }),
  });
}
function renderRepo(m: ReturnType<typeof buildModel>, name: string, t: any, staleNotice: string): string {
  const r = m.repos.find((x: any) => x.name === name);
  if (!r) throw new RouteNotFound();
  const attention0 = attentionOf(r, t.wipBranch);
  const hf = healthFacts(r, t.wipBranch);
  const list = attention0.length ? attention0 : hf.length ? hf : (Array.isArray(r.reasons) ? r.reasons : [r.status]).map(word);
  const bucket = bucketOf(r);
  // the rule's own words only apply when the status itself does not already say so (a clean/no-wip repo that still fails the rule)
  const ruleOverride = bucket === "fails-one-branch-rule" && QUIET2.has(r.status);
  const w = r.wip ?? {};
  const rel = (a: number | null, b: number | null, base: string) => (a === null || b === null ? null : `${plural(a, "commit")} ahead of and ${plural(b, "commit")} behind ${base}`);
  const wipLine = w.local || w.origin
    ? `wip branch: ${w.local ? "local" : "not local"}, ${w.origin ? "on origin" : "not on origin"}${rel(w.aheadOfMain, w.behindMain, `origin/${esc(r.defaultBranch)}`) ? `; ${rel(w.aheadOfMain, w.behindMain, `origin/${esc(r.defaultBranch)}`)}` : ""}${rel(w.aheadOfOrigin, w.behindOrigin, "origin's copy of it") ? `; ${rel(w.aheadOfOrigin, w.behindOrigin, "origin's copy of it")}` : ""}.`
    : "wip branch: none, local or on origin.";
  const branches: string[] = r.otherLocalBranches ?? [], remotes: string[] = r.otherRemoteBranchesByBobby ?? [], worktrees: any[] = r.worktrees ?? [];
  const facts = [
    `Checked out: ${r.branch ? esc(r.branch) : "a detached head"}${r.head ? ` at ${esc(r.head)}` : ""}.`,
    wipLine,
    `Cake cut: ${r.cake === true ? "yes" : r.cake === false ? "no" : "unknown"}.`,
    `Uncommitted files: ${r.uncommitted === null ? "unknown" : r.uncommitted}.`,
    `Last commit: ${when(r.lastCommit)}.`,
    // when there is nothing behind a door below, the fact is said here instead of silently dropped
    branches.length ? "" : "Other local branches: none.",
    remotes.length ? "" : "Other origin branches by Bobby: none.",
    worktrees.length ? "" : "Worktrees: none.",
    (r.problems ?? []).length ? `Read problems: ${esc(r.problems.join("; "))}.` : "",
  ].filter(Boolean).join(" ");
  const links = [safeUrl(r.github) ? extLink(r.github, `${r.name} on GitHub`) : "", factoRepoLink(r, m.links)].filter(Boolean).join(" ");
  const things: string[] = [
    tile("Status", `${statusSpan(r.status)}${ruleOverride ? ` &mdash; fails the one-branch rule` : ""}<ul>${list.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul>`),
    tile("Facts", `${facts}${links ? ` ${links}` : ""}`),
  ];
  const goalsHere = m.items.filter((g) => g.repo === r.name);
  if (branches.length) things.push(door(hrefRepoSub(r.name, "branches"), "Other local branches", plural(branches.length, "branch", "branches")));
  if (remotes.length) things.push(door(hrefRepoSub(r.name, "remote-branches"), "Other origin branches by Bobby", `${plural(remotes.length, "branch", "branches")}; each repository should only have its wip branch, so these are projections`));
  if (worktrees.length) things.push(door(hrefRepoSub(r.name, "worktrees"), "Worktrees", plural(worktrees.length, "worktree")));
  if (goalsHere.length) things.push(door(hrefRepoSub(r.name, "goals"), "Goals naming this repository", plural(goalsHere.length, "goal")));
  const idxInBucket = m.buckets[bucket].findIndex((x: any) => x.name === r.name);
  const back: [string, string] = [hrefReposBucket(bucket, Math.floor(Math.max(idxInBucket, 0) / PAGE) + 1), BUCKET_LABEL[bucket]];
  return screen({
    title: r.name,
    h1: r.name,
    lede: `Status: ${statusSpan(r.status)}.`,
    staleNotice,
    things,
    nav: navHtml({ back }),
  });
}
function renderRepoSub(m: ReturnType<typeof buildModel>, name: string, sub: "branches" | "remote-branches" | "worktrees" | "goals", pageNo: number, staleNotice: string): string {
  const r = m.repos.find((x: any) => x.name === name);
  if (!r) throw new RouteNotFound();
  const LABELS: Record<string, string> = { branches: "Other local branches", "remote-branches": "Other origin branches by Bobby", worktrees: "Worktrees", goals: "Goals naming this repository" };
  let things: string[];
  let total: number;
  if (sub === "goals") {
    const list = m.items.filter((g) => g.repo === r.name);
    total = list.length;
    if (!total) throw new RouteNotFound();
    const p = page(list, pageNo);
    if (!p) throw new RouteNotFound();
    things = goalDoors(p.slice, m.goalSlugs, NaN);
    return finishRepoSub(r, sub, LABELS[sub], things, pageNo, Math.max(1, Math.ceil(total / PAGE)), total, staleNotice);
  }
  const raw: any[] = sub === "branches" ? (r.otherLocalBranches ?? []) : sub === "remote-branches" ? (r.otherRemoteBranchesByBobby ?? []) : (r.worktrees ?? []);
  total = raw.length;
  if (!total) throw new RouteNotFound();
  const p = page(raw, pageNo);
  if (!p) throw new RouteNotFound();
  things = p.slice.map((x: any) => sub === "worktrees"
    ? tile(String(x.path).split("/").pop() ?? x.path, `on ${x.branch ? esc(x.branch) : "a detached head"}${x.missing ? ", directory missing" : typeof x.uncommitted === "number" && x.uncommitted > 0 ? `, ${plural(x.uncommitted, "uncommitted file")}` : ""}`)
    : tile(String(x), ""));
  return finishRepoSub(r, sub, LABELS[sub], things, pageNo, p.pages, total, staleNotice);
}
function finishRepoSub(r: any, sub: string, label: string, things: string[], pageNo: number, pages: number, total: number, staleNotice: string): string {
  return screen({
    title: `${r.name}: ${label} (${pageNo} of ${pages})`,
    h1: pageNo === 1 ? label : `${label}, page ${pageNo}`,
    lede: `${esc(r.name)}: ${plural(total, sub === "worktrees" ? "worktree" : sub === "goals" ? "goal" : "branch", sub === "goals" ? "goals" : "branches")}.${sub === "remote-branches" ? " Each repository should only have its wip branch; the rest are projections." : ""}`,
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefRepo(r.name), r.name], hrefAt: (n) => hrefRepoSub(r.name, sub, n), pageNo, pages, total, unit: sub === "worktrees" ? "worktree" : sub === "goals" ? "goal" : "branch" }),
  });
}

// ---- Meetings
function renderMeetings(m: ReturnType<typeof buildModel>, pageNo: number, staleNotice: string): string {
  const unavailable = m.meetingsStatus?.status === "unavailable";
  if (!m.meetings.length) {
    if (!unavailable) throw new RouteNotFound();
    return screen({ title: "Meetings", h1: "Meetings", lede: "Meetings that a goal relates to.", intro: notice(`Meetings could not be read this time: ${esc(m.meetingsStatus!.note)}.`), staleNotice, things: [], nav: navHtml({ back: [hrefMenu(), "Menu"] }) });
  }
  const p = page(m.meetings, pageNo);
  if (!p) throw new RouteNotFound();
  const things = p.slice.map((meet: any) => door(hrefMeeting(m.meetingSlugs.get(String(meet.id))!), meet.name, `${when(meet.startTime)} &middot; ${plural((meet.goals ?? []).length, "goal")}`));
  return screen({
    title: `Meetings (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "Meetings" : `Meetings, page ${pageNo}`,
    lede: "Meetings that a goal relates to, newest first.",
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefMenu(), "Menu"], hrefAt: hrefMeetings, pageNo, pages: p.pages, total: m.meetings.length, unit: "meeting" }),
  });
}
function renderMeeting(m: ReturnType<typeof buildModel>, slug: string, staleNotice: string): string {
  const entry = [...m.meetingSlugs.entries()].find(([, s]) => s === slug);
  if (!entry) throw new RouteNotFound();
  const meet = m.meetings.find((x) => String(x.id) === entry[0]);
  if (!meet) throw new RouteNotFound();
  const things: string[] = [tile("When", when(meet.startTime))];
  if (meet.summary) things.push(tile("Summary", esc(meet.summary)));
  if (safeUrl(meet.notesUrl)) things.push(tile("Notes", extLink(meet.notesUrl, `${meet.name} notes`)));
  if (safeUrl(meet.recordingUrl)) things.push(tile("Recording", extLink(meet.recordingUrl, `${meet.name} recording`)));
  const goalIds: string[] = Array.isArray(meet.goals) ? meet.goals : [];
  if (goalIds.length) things.push(door(hrefMeetingGoals(slug), "Goals from this meeting", plural(goalIds.length, "goal")));
  const idx = m.meetings.findIndex((x) => String(x.id) === entry[0]);
  return screen({ title: meet.name, h1: meet.name, lede: "A meeting that a goal relates to.", staleNotice, things, nav: navHtml({ back: [hrefMeetings(Math.floor(Math.max(idx, 0) / PAGE) + 1), "Meetings"] }) });
}
function renderMeetingGoals(m: ReturnType<typeof buildModel>, slug: string, pageNo: number, staleNotice: string): string {
  const entry = [...m.meetingSlugs.entries()].find(([, s]) => s === slug);
  if (!entry) throw new RouteNotFound();
  const meet = m.meetings.find((x) => String(x.id) === entry[0]);
  if (!meet) throw new RouteNotFound();
  const goalIds: string[] = Array.isArray(meet.goals) ? meet.goals : [];
  if (!goalIds.length) throw new RouteNotFound();
  const p = page(goalIds, pageNo);
  if (!p) throw new RouteNotFound();
  const nameCounts = new Map<string, number>();
  for (const gid of p.slice) if (m.goalSlugs.has(gid)) { const n = m.nameOf.get(gid) ?? gid; nameCounts.set(n, (nameCounts.get(n) ?? 0) + 1); }
  const things = p.slice.map((gid: string) => {
    if (!m.goalSlugs.has(gid)) return tile(gid, "no longer among the listed goals");
    const name = m.nameOf.get(gid) ?? gid, slug = m.goalSlugs.get(gid)!;
    return door(hrefGoal(slug), (nameCounts.get(name) ?? 0) > 1 ? `${name} (${slug})` : name, "");
  });
  return screen({
    title: `${meet.name}: goals (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "Goals from this meeting" : `Goals from this meeting, page ${pageNo}`,
    lede: esc(meet.name),
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefMeeting(slug), meet.name], hrefAt: (n) => hrefMeetingGoals(slug, n), pageNo, pages: p.pages, total: goalIds.length, unit: "goal" }),
  });
}

// ---- Links
function renderLinks(m: ReturnType<typeof buildModel>, pageNo: number, staleNotice: string): string {
  if (!m.links.length) throw new RouteNotFound();
  const p = page(m.links, pageNo);
  if (!p) throw new RouteNotFound();
  const things = p.slice.map((l: any) => `${extLink(l.url, l.name)}${l.note ? `<span class="sub">${esc(l.note)}</span>` : ""}`);
  return screen({
    title: `Links (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "Links" : `Links, page ${pageNo}`,
    lede: "Links from the payload.",
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefMenu(), "Menu"], hrefAt: hrefLinks, pageNo, pages: p.pages, total: m.links.length, unit: "link" }),
  });
}

// ---- dispatch
function dispatch(route: Route, t: any, pageMs: number, staleNotice: string): string {
  const m = buildModel(t);
  switch (route.k) {
    case "menu": return renderMenu(m, t, staleNotice);
    case "cycle": return renderCycle(m, route.page, pageMs, staleNotice);
    case "goalsIndex": return renderGoalsIndex(m, staleNotice);
    case "goalsGroup": return renderGoalsGroup(m, route.group, route.page, pageMs, staleNotice);
    case "goal": return renderGoal(m, route.slug, pageMs, staleNotice);
    case "reposIndex": return renderReposIndex(m, t, staleNotice);
    case "reposBucket": return renderReposBucket(m, route.bucket, route.page, staleNotice);
    case "repo": return renderRepo(m, route.name, t, staleNotice);
    case "repoSub": return renderRepoSub(m, route.name, route.sub, route.page, staleNotice);
    case "meetings": return renderMeetings(m, route.page, staleNotice);
    case "meeting": return renderMeeting(m, route.slug, staleNotice);
    case "meetingGoals": return renderMeetingGoals(m, route.slug, route.page, staleNotice);
    case "links": return renderLinks(m, route.page, staleNotice);
  }
}

// ---- public entry points
export type RouteResult = { status: 200 | 404; html: string };

// Throws on a payload shape that cannot be rendered (used by the PUT check); returns 404 for an unknown path or one that resolves to nothing.
export function renderRouteStrict(tree: any | null, pathname: string, nowMs: number, staleAfterS: number): RouteResult {
  const route = parseRoute(pathname);
  if (!route) return { status: 404, html: notFoundPage() };
  const at = typeof tree?.observedAt === "string" ? tree.observedAt : null;
  if (!tree || !at) return { status: 200, html: noDataPage() };
  const age = nowMs - Date.parse(at), stale = age > staleAfterS * 1000;
  const staleNotice = stale ? notice(`Last seen ${when(at)}, ${esc(ago(age))}: ${esc(tree.host)} has not reported since. What follows is the last good copy.`) : "";
  try {
    return { status: 200, html: dispatch(route, tree, Date.parse(at), staleNotice) };
  } catch (e) {
    if (e instanceof RouteNotFound) return { status: 404, html: notFoundPage() };
    throw e;
  }
}

// Never throws: a payload that passes the schema but cannot be rendered serves the "could not be rendered" notice (200), same contract as before.
export function renderRoute(tree: any | null, pathname: string, nowMs: number, staleAfterS: number): RouteResult {
  try {
    return renderRouteStrict(tree, pathname, nowMs, staleAfterS);
  } catch {
    const at = typeof tree?.observedAt === "string" ? tree.observedAt : null;
    return { status: 200, html: unrenderablePage(at) };
  }
}

// Crawls every reachable screen from "/" using the strict renderer, so a rendering failure anywhere reachable surfaces as a thrown error (the PUT check
// turns that into a 422) instead of being swallowed into a notice page. Returns the visited pathnames.
export function crawlAll(tree: any, nowMs: number, staleAfterS: number): string[] {
  const seen = new Set<string>(["/"]);
  const queue: string[] = ["/"];
  const visited: string[] = [];
  while (queue.length) {
    const path = queue.shift()!;
    const { status, html } = renderRouteStrict(tree, path, nowMs, staleAfterS);
    if (status !== 200) throw new Error(`door ${path} is a dead end (status ${status})`);
    visited.push(path);
    for (const match of html.matchAll(/href="(\/[^"]*)"/g)) {
      const href = match[1];
      if (!seen.has(href)) { seen.add(href); queue.push(href); }
    }
  }
  return visited;
}
