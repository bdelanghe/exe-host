// The emp-hub page: the pushed payload (programs/emp-hub/collect.ts in bdelanghe/home) as a handful of small screens joined by real links ("doors"), for
// a screen reader, targeted at this week's cycle (the owner's stated priority, 2026-12-01: "far too much" otherwise). One h1, a short lede, at most six
// things, then doors (back, home, next/previous). No JavaScript, no :target tricks, no details/summary/toggle.
//
// Screens, and nothing else:
//   /              Home: at most six doors, in precedence order: (a) what needs him now (blocked goals; repositories that fail the one-branch rule, or
//                  are blocked/unreadable/dirty/behind main), then (b) this cycle's goals owned by him, by priority. Overflow becomes one "More" door.
//   /cycle[/N]     every cycle goal, by priority, six per page, each a door to its goal screen.
//   /goal/<slug>   only for a cycle goal or a blocked goal. Do next (its Next text), then its document/PR door, then its meeting's notes door.
//   /repo/<slug>   only for a repository that needs attention. Do next (derived from its facts), GitHub door, facto door.
//   /pulse[/N]     (goal:emp-hub-github-pulse, the owner 12-01: "not just main changes but new branches or any other info") the organisation's GitHub
//                  activity, six sentences a screen, newest first; each sentence is its own link to the event's GitHub page. Only when the payload's
//                  pulse is ok and lists something: Home then carries one "Pulse" door in its info line (never a seventh thing). An unavailable pulse is
//                  one line on Home, no screen.
//   /pulse/repos[/N], /pulse/people[/N], /pulse/kinds[/N]   the doors into the drill-ins (six a screen, most events first), from /pulse's nav.
//   /pulse/repo/<slug>[/N], /pulse/person/<slug>[/N], /pulse/kind/<slug>[/N]   one repository's, person's or kind's sentences, six a screen. Every
//                  count on these screens is the payload's own tally of exactly the activities sent, so a door's count is what its screen holds.
//   anything else  404.
// A quiet repository and a non-cycle, non-blocked goal have no screen: their facts live in facto and on GitHub, which Home links to. This is a
// deliberate relaxation of "nothing lost" for this cut (see the PR body); it does not apply to a cycle or blocked goal, or to a needing-attention
// repository, which keep their full facts.
//
// Every value is escaped; an internal door is built only from the route constructors below (never from payload text); an external link is made only
// from an http(s) URL via `extLink`. A payload from an older collector (no health, why, links) must render on every route without throwing: those
// fields are read defensively. A truly broken shape (e.g. repos: null) still throws, so the PUT check and the GET notice page can tell "no data" apart
// from "this cannot be rendered".
//
// renderRouteStrict(tree, path, nowMs, staleAfter) is the throwing core: `crawlAll` (the PUT render check) relies on it throwing for a broken payload
// and on RouteNotFound for a route that resolves to nothing. renderRoute never throws: it wraps renderRouteStrict and serves a "could not be rendered"
// notice instead. `crawlAll` builds the model once and reuses it for every screen in the crawl (a full pulse of 300 activities adds at most 812: /pulse's
// 50 pages, the indexes' 50 + 50 + 2, at most 300 repository and 300 person drill-in pages, at most 60 kind pages; besides the hub's other screens,
// one per goal and repository with a screen at most), instead of once per
// screen: see the measurement in the PR body for why a full crawl, not a sampled one, is cheap enough to be the PUT-time check here.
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
// first `n` items, "and N more" when there are more; used to fold a needing-attention repository's branch/worktree facts into its own screen without a
// separate sub-list screen (round 2 removed those).
const namesTrunc = (list: string[], n = 6): string => (list.length <= n ? list.join(", ") : `${list.slice(0, n).join(", ")} and ${list.length - n} more`);

// The facto record of a repository (label Repo, name "<owner>/<name>"), as a link to facto's query page. No facto link or no GitHub URL = no link.
export const factoRepoLink = (r: any, links: any[] | undefined): string => {
  const base = safeUrl((links ?? []).find((l: any) => l?.name === "facto")?.url), m = typeof r.github === "string" ? r.github.match(/^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)$/) : null;
  if (!base || !m || /['\\]/.test(m[1])) return "";
  const q = `MATCH (n:Repo) WHERE n.name = '${m[1]}' RETURN n, properties(n) AS p`;
  return extLink(`${base.replace(/\/+$/, "")}/?${new URLSearchParams({ graph: "pkg", lang: "cypher", q })}`, `${r.name} in facto`);
};

// A branch name as URL path segments: each segment encoded, the `/` between them kept (Changeling writes `wip/bdelanghe` as is). null for anything that is
// not a plain branch name: not a string, empty, a `..`, an empty segment, or a segment with anything but letters, digits, `_`, `.`, `+`, `@` and `-`
// (so whitespace, quotes, angle brackets and `#?%` never reach the URL; the encoding is a second guard).
const branchPath = (b: unknown): string | null =>
  typeof b === "string" && b !== "HEAD" && !b.includes("..") && b.split("/").every((s) => /^[\w.+@-]+$/.test(s) && !/^\.+$/.test(s)) ? b.split("/").map(encodeURIComponent).join("/") : null;

// The repository's wip diff against its default branch in Changeling (<base>/gh/<owner>/<repo>/compare/<default>...<wip>). Only through the payload's own
// Changeling link, a GitHub URL, a default branch, a wip that is on origin (else Changeling has nothing to show) and ahead of main. Otherwise "".
export const changelingDiffLink = (r: any, links: any[] | undefined, wipBranch: unknown): string => {
  const base = safeUrl((links ?? []).find((l: any) => l?.name === "Changeling")?.url), m = typeof r?.github === "string" ? r.github.match(/^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)$/) : null;
  const from = branchPath(r?.defaultBranch), to = branchPath(wipBranch);
  // owner and repository are plain GitHub names: a `.`/`..` segment (which a browser collapses) or a `.git` tail gives no link
  if (m && [m[1], m[2]].some((s) => !/^[\w.-]+$/.test(s) || /^\.+$/.test(s) || /\.git$/.test(s))) return "";
  if (!base || !m || !from || !to || r.wip?.origin !== true || !(r.wip.aheadOfMain > 0)) return "";
  const url = `${base.replace(/\/+$/, "")}/gh/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}/compare/${from}...${to}`;
  return safeUrl(url) ? extLink(url, `${r.name} wip diff in Changeling`) : "";
};

// ---- route constructors: the only place an internal href is built. The parser below recognises exactly these shapes.
const seg = (s: string) => encodeURIComponent(s);
const pg = (n: number) => (n > 1 ? `/${n}` : "");
const hrefHome = () => `/`;
const hrefCycle = (page = 1) => `/cycle${pg(page)}`;
const hrefGoal = (slug: string) => `/goal/${seg(slug)}`;
const hrefRepo = (slug: string) => `/repo/${seg(slug)}`;
const hrefMore = (page = 1) => `/more${pg(page)}`;
type Dim = "repo" | "person" | "kind";
const DIM_INDEX: Record<Dim, string> = { repo: "repos", person: "people", kind: "kinds" };
const hrefPulse = (page = 1) => `/pulse${pg(page)}`;
const hrefPulseIndex = (dim: Dim, page = 1) => `/pulse/${DIM_INDEX[dim]}${pg(page)}`;
const hrefPulseBy = (dim: Dim, slug: string, page = 1) => `/pulse/${dim}/${seg(slug)}${pg(page)}`;

// ---- status words, used only for the one repository screen and its "Do next" derivation
const LABEL: Record<string, string> = { blocked: "Blocked", unreadable: "Unreadable", dirty: "Dirty", "needs-rebase": "Needs rebase", "off-wip": "Off wip", "extra-branches": "Extra branches", unpushed: "Unpushed", ahead: "Work on the wip", "no-wip": "No wip", clean: "Clean" };
const STATUS_CLASS: Record<string, "ok" | "warn" | "bad" | "info"> = { blocked: "bad", unreadable: "bad", dirty: "warn", "needs-rebase": "warn", "off-wip": "warn", "extra-branches": "warn", unpushed: "warn", ahead: "info", "no-wip": "ok", clean: "ok" };
const word = (s: string) => (LABEL[s] ?? String(s)).toLowerCase();
const statusSpan = (s: string) => `<span class="status status-${STATUS_CLASS[s] ?? "warn"}">${esc(word(s))}</span>`;
const isCycle = (g: any) => Array.isArray(g.why) && g.why.includes("cycle");
// A repository needs attention when the one-branch rule's own check fails, or (an older collector with no health data) its status is one of these.
// "Behind main" is the needs-rebase status. This is the only repository bucket left in this cut: everything else (ahead, clean, no-wip, off-wip,
// extra-branches, unpushed, when healthy or unrated) has no screen.
function repoNeedsAttention(r: any): boolean {
  if (r.health && !r.health.ok) return true;
  return ["blocked", "unreadable", "dirty", "needs-rebase"].includes(r.status);
}
// A goal has a screen only when it is part of this cycle, or blocked (round 2: a non-cycle, non-blocked goal's facts live in facto and GitHub instead).
const goalHasScreen = (g: any): boolean => isCycle(g) || g.status === "blocked";

function slugify(id: string, stripPrefix: string, used: Set<string>): string {
  const base = String(id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(stripPrefix ? new RegExp(`^${stripPrefix}-`) : /^$/, "") || stripPrefix || "x";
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

// ---- shared derived model for a valid payload (health/why/links are read defensively; repos/goals/root/host/observedAt are not)
function buildModel(t: any) {
  const repos: any[] = t.repos;
  if (!Array.isArray(repos)) throw new TypeError("repos must be an array");
  const goalsBlock = t.goals;
  if (!goalsBlock || typeof goalsBlock !== "object") throw new TypeError("goals must be an object");
  const items: any[] = goalsBlock.status === "ok" && Array.isArray(goalsBlock.items) ? goalsBlock.items : [];
  const links: any[] = Array.isArray(t.links) ? t.links : [];
  // meetings are not their own screen in this cut; only a goal's related meeting's notes link survives, read directly off the payload
  const meetings: any[] = Array.isArray(t.meetings) ? t.meetings : [];
  const meetingNotesUrlForGoal = new Map<string, string>();
  for (const meet of meetings) if (safeUrl(meet?.notesUrl)) for (const gid of Array.isArray(meet.goals) ? meet.goals : []) if (!meetingNotesUrlForGoal.has(String(gid))) meetingNotesUrlForGoal.set(String(gid), meet.notesUrl);

  const goalSlugs = buildSlugs(items.map((g) => String(g.id)), "goal");

  // Repository slugs: a name clash (schema-legal) gets a numeric suffix in payload order, same as goals; keyed by index (not by name) because unlike a
  // goal id, a repository's "name" is not guaranteed unique, so two colliding names must still resolve to two distinct, independently reachable routes.
  const repoSlugUsed = new Set<string>();
  const repoSlugs = new Map<number, string>(); // index -> slug
  const repoSlugIndex = new Map<string, number>(); // slug -> index
  const repoIndexByRef = new Map<any, number>(); // repo object -> index
  repos.forEach((r, i) => { const s = slugify(String(r.name), "", repoSlugUsed); repoSlugs.set(i, s); repoSlugIndex.set(s, i); repoIndexByRef.set(r, i); });
  const slugOfRepo = (r: any): string => repoSlugs.get(repoIndexByRef.get(r)!)!;

  const cycle = items.filter(isCycle).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || String(a.id).localeCompare(String(b.id)));

  // The hub owner: the most frequently named single person across this cycle's goals' owner strings, split on commas (exactly that, nothing cleverer:
  // the collector should send an explicit `owner` field later instead of this being inferred from free-text owner strings). A tie keeps whichever name
  // was first seen, in priority order. No cycle goals = no derivable owner = section (b) of Home is empty. Matching is against the exact trimmed
  // token, not a substring: "Alex Kesling" must not match "Robert DeLanghe or Alex Kesling"'s other half by accident, but it must match its own token.
  const ownerTokens = (owner: unknown): string[] => String(owner ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const ownerCounts = new Map<string, number>();
  for (const g of cycle) for (const tok of ownerTokens(g.owner)) ownerCounts.set(tok, (ownerCounts.get(tok) ?? 0) + 1);
  let hubOwner: string | null = null, best = 0;
  for (const [k, v] of ownerCounts) if (v > best) { best = v; hubOwner = k; }

  // The precedence list Home (and /more, its overflow) draws from, computed once here rather than once per paginated /more request: (a) blocked goals,
  // (b) repositories needing attention, (c) this cycle's goals owned by the hub owner (by priority, already `cycle`'s own sort order), deduplicated.
  const blockedGoals = items.filter((g: any) => g.status === "blocked");
  const needsRepos = repos.filter(repoNeedsAttention);
  const ownedCycle = hubOwner ? cycle.filter((g: any) => ownerTokens(g.owner).includes(hubOwner!)) : [];
  const neededSeen = new Set<string>();
  const needed: any[] = [...blockedGoals, ...needsRepos, ...ownedCycle].filter((it: any) => {
    const key = repoIndexByRef.has(it) ? `r:${repoIndexByRef.get(it)}` : `g:${it.id}`;
    return neededSeen.has(key) ? false : (neededSeen.add(key), true);
  });

  return { repos, items, links, meetingNotesUrlForGoal, goalSlugs, repoSlugs, repoSlugIndex, repoIndexByRef, slugOfRepo, cycle, hubOwner, needed, pulse: pulseModel(t.pulse) };
}

// ---- the pulse (read defensively: an older payload has none). null unless it is ok and lists something; `unavailableNote` is the one Home line otherwise.
const KIND_LABEL: Record<string, string> = { push: "Pushes", branch: "New and deleted branches", tag: "Tags", "pull-request": "Pull requests", review: "Reviews", comment: "Comments", issue: "Issues", release: "Releases", repository: "New repositories", other: "Other activity" };
const DIM_FIELD: Record<Dim, string> = { repo: "repository", person: "actor", kind: "kind" };
const DIM_TALLY: Record<Dim, string> = { repo: "byRepository", person: "byPerson", kind: "byKind" };
// what a door or heading says for a tally key: a repository by its short name (the feed is one organisation's), or owner/name when two owners share
// that short name (only then); a kind by its words; a person by login. `clash` is the short names held by more than one repository.
const dimLabel = (dim: Dim, key: string, clash: Set<string> = new Set()): string => {
  if (dim === "kind") return Object.hasOwn(KIND_LABEL, key) ? KIND_LABEL[key] : key;
  if (dim !== "repo") return key;
  const short = key.split("/").pop() || key;
  return clash.has(short.toLowerCase()) ? key : short;
};
// " since <time>", or nothing when the payload's since is null (never "since unknown")
const sinceOf = (pu: { since: unknown }): string => (typeof pu.since === "string" && pu.since ? ` since ${when(pu.since)}` : "");
function pulseModel(pu: any) {
  if (!pu || typeof pu !== "object") return null;
  if (pu.status !== "ok") return pu.status === "unavailable" ? { unavailableNote: typeof pu.note === "string" ? pu.note : "" } : null;
  const acts: any[] = Array.isArray(pu.activities) ? pu.activities : [];
  if (!acts.length) return null;
  const dims = {} as Record<Dim, { tally: { key: string; count: number }[]; slugOf: Map<string, string>; keyOf: Map<string, string>; labelOf: Map<string, string> }>;
  for (const dim of ["repo", "person", "kind"] as Dim[]) {
    const tally: { key: string; count: number }[] = (Array.isArray(pu[DIM_TALLY[dim]]) ? pu[DIM_TALLY[dim]] : []).filter((x: any) => typeof x?.key === "string" && Number.isInteger(x?.count));
    const shorts = new Map<string, number>();
    // compared without case: Alpha and alpha sound the same to a screen reader
    if (dim === "repo") for (const x of tally) { const s = (x.key.split("/").pop() || x.key).toLowerCase(); shorts.set(s, (shorts.get(s) ?? 0) + 1); }
    const clash = new Set([...shorts].filter(([, n]) => n > 1).map(([s]) => s));
    const used = new Set<string>(), slugOf = new Map<string, string>(), keyOf = new Map<string, string>(), labelOf = new Map<string, string>();
    // a kind's slug is the kind itself (push, pull-request); a repository's its label (short name, or owner/name on a clash); a person's the login
    for (const x of tally) {
      const label = dimLabel(dim, x.key, clash), s = slugify(dim === "kind" ? x.key : label, "", used);
      slugOf.set(x.key, s); keyOf.set(s, x.key); labelOf.set(x.key, label);
    }
    dims[dim] = { tally, slugOf, keyOf, labelOf };
  }
  return { acts, dims, since: pu.since ?? null, polledAt: pu.polledAt ?? null, truncated: pu.truncated === true, note: typeof pu.note === "string" ? pu.note : "" };
}
type Model = ReturnType<typeof buildModel>;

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

// Every screen's nav carries Home (the one exception is Home itself, which passes no nav at all: a landmark with nothing in it is worse than none).
// `extra`: further doors after Next (the pulse's By repository / By person / By kind), absent everywhere else.
type NavOpt = { back?: [string, string]; next?: [string, string]; prev?: [string, string]; extra?: [string, string][] };
function navHtml(n: NavOpt): string {
  const items: string[] = [];
  if (n.prev) items.push(`<a href="${esc(n.prev[0])}">${esc(n.prev[1])}</a>`);
  if (n.back && n.back[0] !== hrefHome()) items.push(`<a href="${esc(n.back[0])}">${esc(n.back[1])}</a>`);
  items.push(`<a href="${hrefHome()}">Home</a>`);
  if (n.next) items.push(`<a href="${esc(n.next[0])}">${esc(n.next[1])}</a>`);
  for (const [h, l] of n.extra ?? []) items.push(`<a href="${esc(h)}">${esc(l)}</a>`);
  return `<nav aria-label="Doors">${items.join("")}</nav>`;
}
function pagedNav(opts: { back: [string, string]; hrefAt: (n: number) => string; pageNo: number; pages: number; total: number; unit: string; unitPlural?: string; extra?: [string, string][] }): string {
  const plu = opts.unitPlural ?? `${opts.unit}s`;
  const prevEnd = (opts.pageNo - 1) * PAGE, prevStart = prevEnd - PAGE + 1;
  return navHtml({
    extra: opts.extra,
    back: opts.back,
    prev: opts.pageNo > 1 ? [opts.hrefAt(opts.pageNo - 1), `Previous: ${plu} ${prevStart} to ${prevEnd} of ${opts.total}`] : undefined,
    next: opts.pageNo < opts.pages ? [opts.hrefAt(opts.pageNo + 1), `Next: ${plu} ${opts.pageNo * PAGE + 1} to ${Math.min((opts.pageNo + 1) * PAGE, opts.total)} of ${opts.total}`] : undefined,
  });
}
function door(href: string, label: string, subtitle: string): string {
  return `<a class="door" href="${esc(href)}"><b>${esc(label)}</b>${subtitle ? `<span class="sub">${subtitle}</span>` : ""}</a>`;
}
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

// ---- route parsing: the only eight shapes `dispatch` will see. Page numbers are canonical: page 1 has no suffix; "/1", "/0", a leading zero, or
// non-digits is not a route (404), and so is anything decodeURIComponent cannot parse.
type Route =
  | { k: "home" }
  | { k: "cycle"; page: number }
  | { k: "goal"; slug: string }
  | { k: "repo"; slug: string }
  | { k: "more"; page: number }
  | { k: "pulse"; page: number }
  | { k: "pulseIndex"; dim: Dim; page: number }
  | { k: "pulseBy"; dim: Dim; slug: string; page: number };
const INDEX_DIM: Record<string, Dim> = { repos: "repo", people: "person", kinds: "kind" };

function validPage(s: string | undefined): number | null {
  if (s === undefined) return 1;
  if (!/^[0-9]+$/.test(s) || s === "0" || s === "1" || /^0/.test(s)) return null;
  return Number(s);
}
function dec(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

export function parseRoute(pathname: string): Route | null {
  if (pathname === "/") return { k: "home" };
  let m: RegExpExecArray | null;
  if ((m = /^\/cycle(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[1]); return p ? { k: "cycle", page: p } : null; }
  if ((m = /^\/goal\/([^/]+)$/.exec(pathname))) { const s = dec(m[1]); return s === null ? null : { k: "goal", slug: s }; }
  if ((m = /^\/repo\/([^/]+)$/.exec(pathname))) { const s = dec(m[1]); return s === null ? null : { k: "repo", slug: s }; }
  if ((m = /^\/more(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[1]); return p ? { k: "more", page: p } : null; }
  if ((m = /^\/pulse\/(repos|people|kinds)(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[2]); return p ? { k: "pulseIndex", dim: INDEX_DIM[m[1]], page: p } : null; }
  if ((m = /^\/pulse\/(repo|person|kind)\/([^/]+)(?:\/([^/]+))?$/.exec(pathname))) { const s = dec(m[2]), p = validPage(m[3]); return s === null || !p ? null : { k: "pulseBy", dim: m[1] as Dim, slug: s, page: p }; }
  if ((m = /^\/pulse(?:\/([^/]+))?$/.exec(pathname))) { const p = validPage(m[1]); return p ? { k: "pulse", page: p } : null; }
  return null;
}

// ---- goal rendering helpers
function goalDoorSubtitle(g: any): string {
  return `${g.status ? esc(g.status) : "unknown"} &middot; Priority: ${Number.isInteger(g.priority) ? g.priority : "none"} &middot; Owner: ${esc(g.owner ?? "unknown")}`;
}
function goalDoors(list: any[], slugs: Map<string, string>): string[] {
  const counts = new Map<string, number>();
  for (const g of list) counts.set(g.name, (counts.get(g.name) ?? 0) + 1);
  return list.map((g) => {
    const slug = slugs.get(String(g.id))!;
    const label = (counts.get(g.name) ?? 0) > 1 ? `${g.name} (${slug})` : g.name;
    return door(hrefGoal(slug), label, goalDoorSubtitle(g));
  });
}

// ---- Home: at most six doors, in precedence order
function doorForNeeded(m: Model, it: any): string {
  return m.repoIndexByRef.has(it)
    ? door(hrefRepo(m.slugOfRepo(it)), it.name, repoReason(it))
    : door(hrefGoal(m.goalSlugs.get(String(it.id))!), it.name, it.status === "blocked" ? `blocked${it.blockedBy ? `: ${esc(it.blockedBy)}` : ""}` : `this cycle &middot; priority ${Number.isInteger(it.priority) ? it.priority : "none"}`);
}
function renderHome(m: Model, t: any, staleNotice: string): string {
  const needed = m.needed;
  let actionDoors: string[];
  let infoAsThing: boolean;
  if (needed.length <= 5) { actionDoors = needed.map((it: any) => doorForNeeded(m, it)); infoAsThing = true; }
  else if (needed.length === 6) { actionDoors = needed.map((it: any) => doorForNeeded(m, it)); infoAsThing = false; }
  else { actionDoors = [...needed.slice(0, 5).map((it: any) => doorForNeeded(m, it)), door(hrefMore(), "More", `${plural(needed.length - 5, "other")}`)]; infoAsThing = false; }

  const cycleCount = m.cycle.length;
  const started = m.cycle.filter((g: any) => String(g.status ?? "").toLowerCase() !== "open" && g.status).length;
  const github = m.links.find((l: any) => /github/i.test(l.name) && safeUrl(l.url));
  const facto = m.links.find((l: any) => /facto/i.test(l.name) && safeUrl(l.url));
  const everythingElse = github || facto ? `Everything else is in facto and on GitHub: ${[facto ? extLink(facto.url, "facto") : "", github ? extLink(github.url, "GitHub") : ""].filter(Boolean).join(" ")}.` : "";
  // the Pulse door lives in this line, so Home never gains a seventh thing; an unavailable pulse is a line with no door (no screen to enter)
  const pu = m.pulse;
  const pulseLine = !pu ? "" : "acts" in pu
    ? `<a href="${hrefPulse()}">Pulse</a>: ${pu.truncated ? `the newest ${plural(pu.acts.length, "GitHub event")}` : plural(pu.acts.length, "GitHub event")}${sinceOf(pu)}.`
    : `Pulse: not available.${pu.unavailableNote ? ` ${esc(pu.unavailableNote)}` : ""}`;
  const infoParagraph = `<p>This cycle: ${plural(cycleCount, "goal")}, ${started} started. ${cycleCount ? `<a href="${hrefCycle()}">This cycle</a>.` : ""} ${everythingElse}${pulseLine ? ` ${pulseLine}` : ""}</p>`;

  const things = infoAsThing ? [...actionDoors, infoParagraph] : actionDoors;
  const intro = needed.length === 0 ? `<p>Nothing needs you right now.</p>${infoAsThing ? "" : infoParagraph}` : infoAsThing ? "" : infoParagraph;
  return screen({
    title: "Empathic hub",
    h1: "Empathic hub",
    lede: "What needs attention now, and this cycle's goals.",
    intro: `${staleNotice ? "" : `<p>Observed ${when(t.observedAt)} on ${esc(t.host)}.</p>`}${intro}`,
    staleNotice,
    things,
    nav: "",
  });
}
// one short reason a repository is on Home / in "Do next", derived from its own facts (never invented)
function repoReason(r: any): string {
  if (r.health && !r.health.ok) return "fails the one-branch rule";
  if (r.status === "blocked") return `blocked${r.blockedBy ? `: ${esc(r.blockedBy)}` : ""}`;
  return statusSpan(r.status);
}

// ---- /cycle[/N]
function renderCycle(m: Model, pageNo: number, staleNotice: string): string {
  const p = page(m.cycle, pageNo);
  if (!p) throw new RouteNotFound();
  const things = goalDoors(p.slice, m.goalSlugs);
  return screen({
    title: `This cycle (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "This cycle" : `This cycle, page ${pageNo}`,
    lede: "The goals set at cycle planning, in priority order.",
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefHome(), "Home"], hrefAt: hrefCycle, pageNo, pages: p.pages, total: m.cycle.length, unit: "goal" }),
  });
}

// ---- /goal/<slug>: only a cycle or a blocked goal
function renderGoal(m: Model, slug: string, pageMs: number, staleNotice: string): string {
  const entry = [...m.goalSlugs.entries()].find(([, s]) => s === slug);
  if (!entry) throw new RouteNotFound();
  const g = m.items.find((x: any) => String(x.id) === entry[0]);
  if (!g || !goalHasScreen(g)) throw new RouteNotFound();
  const things: string[] = [];
  things.push(tile("Do next", g.next ? esc(g.next) : "none recorded."));
  if (g.doc) things.push(tile("Document", safeUrl(g.doc) ? extLink(g.doc, isZulip(g.doc) ? `Planning topic for ${g.name}` : `Document for ${g.name}`) : esc(g.doc)));
  // the meeting is not its own screen in this cut: its notes link, when it has one, is a door straight to that external page
  const notesUrl = m.meetingNotesUrlForGoal.get(entry[0]);
  if (notesUrl) things.push(tile("Meeting notes", extLink(notesUrl, `Meeting notes for ${g.name}`)));
  const writtenMs = Date.parse(g.observedAt ?? ""), lag = pageMs - writtenMs;
  // say so when the text is much older than the git reads, and also when it is dated later than them (not just older but newer than "now": the
  // record's clock is wrong, not merely stale). A small amount of lead (up to a minute) is normal clock skew, not an error.
  const older = !Number.isFinite(lag) ? "" : lag > 6 * 3600 * 1000 ? `, ${ago(lag).replace(" ago", "")} before this page's git reads` : lag < -60 * 1000 ? ", a time later than this page's git reads, so the record's clock is wrong" : "";
  const repo = typeof g.repo === "string" ? m.repos.find((r: any) => r.name === g.repo) : null;
  const repoFact = g.repo ? (repo && repoNeedsAttention(repo) ? `Repository: ${door(hrefRepo(m.slugOfRepo(repo)), repo.name, "")}.` : `Repository: ${esc(g.repo)}.`) : "";
  things.push(tile("Facts", `Status: ${g.status ? esc(g.status) : "unknown"}. Owner: ${esc(g.owner ?? "unknown")}.${Number.isInteger(g.priority) ? ` Priority: ${g.priority}.` : ""} Text written: ${when(g.observedAt)}${older}.${repoFact ? ` ${repoFact}` : ""}`));
  if (typeof g.context === "string" && g.context) things.push(tile("What was said", `<blockquote><p>${esc(g.context)}</p></blockquote>`));
  const cycleIdx = m.cycle.findIndex((x: any) => String(x.id) === entry[0]);
  const back: [string, string] = cycleIdx >= 0 ? [hrefCycle(Math.floor(cycleIdx / PAGE) + 1), "This cycle"] : [hrefHome(), "Home"];
  return screen({ title: g.name, h1: g.name, lede: "The outcome wanted for this goal.", staleNotice, things, nav: navHtml({ back }) });
}

// ---- /repo/<slug>: only a repository that needs attention
function actionFromFact(f: string, r: any): string {
  if (/^blocked: /.test(f)) return `resolve the blocker: ${f.slice("blocked: ".length)}`;
  if (/^unreadable: /.test(f)) return `fix the read problem: ${f.slice("unreadable: ".length)}`;
  if (/uncommitted file/.test(f)) return "commit or discard the uncommitted files";
  if (/behind/.test(f)) return `rebase onto ${r.defaultBranch}`;
  if (/not pushed|ahead of origin/.test(f)) return "push the wip branch";
  if (/stash/.test(f)) return "clear the stashes";
  if (/extra worktree/.test(f)) return "remove the extra worktrees";
  if (/extra branch|other local branch|other origin branch/.test(f)) return "reduce to one local branch (the wip)";
  if (/checked out on/.test(f)) return "switch to the wip branch";
  if (/no local wip branch/.test(f)) return "create the wip branch";
  return `review: ${f}`;
}
function renderRepo(m: Model, slug: string, t: any, staleNotice: string): string {
  const idx = m.repoSlugIndex.get(slug);
  if (idx === undefined) throw new RouteNotFound();
  const r = m.repos[idx];
  if (!repoNeedsAttention(r)) throw new RouteNotFound();
  const w = r.wip ?? {}, h = r.health;
  // the same facts the hub always derived "needs attention" from, in order, so "Do next" is read off the first one that applies
  const facts: string[] = [];
  if (r.blockedBy) facts.push(`blocked: ${r.blockedBy}`);
  for (const p of r.problems ?? []) facts.push(`unreadable: ${p}`);
  if (r.uncommitted === null) facts.push("uncommitted files: unknown"); else if (r.uncommitted > 0) facts.push(plural(r.uncommitted, "uncommitted file"));
  if ((w.behindMain ?? 0) > 0) facts.push(`wip is ${plural(w.behindMain, "commit")} behind ${r.defaultBranch}`);
  if (h && !h.wipPushed && w.local) facts.push("wip not pushed");
  if (h && h.onBranch !== undefined && h.onBranch !== t.wipBranch) facts.push(`checked out on ${h.onBranch ? h.onBranch : "a detached head"}, not ${t.wipBranch}`);
  if (!facts.length) facts.push(word(r.status));
  const action = actionFromFact(facts[0], r);
  const branches: string[] = r.otherLocalBranches ?? [], remotes: string[] = r.otherRemoteBranchesByBobby ?? [], worktrees: any[] = r.worktrees ?? [];
  const extra = [
    branches.length ? `Other local branches: ${namesTrunc(branches)}.` : "",
    remotes.length ? `Other origin branches by Bobby: ${namesTrunc(remotes)}.` : "",
    worktrees.length ? `Worktrees: ${namesTrunc(worktrees.map((x: any) => x.branch ?? String(x.path).split("/").pop()))}.` : "",
  ].filter(Boolean).join(" ");
  const changeling = changelingDiffLink(r, m.links, t.wipBranch);
  const things: string[] = [
    tile("Do next", esc(action)),
    ...(safeUrl(r.github) ? [tile("GitHub", extLink(r.github, `${r.name} on GitHub`))] : []),
    ...(factoRepoLink(r, m.links) ? [tile("facto", factoRepoLink(r, m.links))] : []),
    ...(changeling ? [tile("Changeling", changeling)] : []),
    tile("Facts", `Status: ${statusSpan(r.status)}. Needs attention: ${facts.map(esc).join("; ")}. Cake cut: ${r.cake === true ? "yes" : r.cake === false ? "no" : "unknown"}. Last commit: ${when(r.lastCommit)}.${extra ? ` ${extra}` : ""}`),
  ];
  return screen({ title: r.name, h1: r.name, lede: "A repository that needs attention.", staleNotice, things, nav: navHtml({ back: [hrefHome(), "Home"] }) });
}

// ---- /more[/N]: the full precedence list (Home shows at most five of these plus the "More" door)
function renderMore(m: Model, pageNo: number, staleNotice: string): string {
  const all = m.needed;
  if (all.length <= 5) throw new RouteNotFound(); // Home shows these directly; "More" only exists past that
  const p = page(all, pageNo);
  if (!p) throw new RouteNotFound();
  const things = p.slice.map((it: any) => doorForNeeded(m, it));
  return screen({
    title: `More (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "More" : `More, page ${pageNo}`,
    lede: "Everything that needs you, in the same order as Home.",
    staleNotice,
    things,
    nav: pagedNav({ back: [hrefHome(), "Home"], hrefAt: hrefMore, pageNo, pages: p.pages, total: all.length, unit: "item" }),
  });
}

// ---- /pulse screens. Each activity is one thing: its sentence, then its time, the whole of it a link to the event on GitHub (http(s) only, via
// safeUrl and esc as extLink does; the time stays a <time>), else to its repository on GitHub. Two identical rendered lines on one screen (a burst of
// pushes in one minute) get "(2)", so every link's text is distinct.
type PulseM = Extract<NonNullable<Model["pulse"]>, { acts: any[] }>;
const pulseOf = (m: Model): PulseM => { if (!m.pulse || !("acts" in m.pulse)) throw new RouteNotFound(); return m.pulse; };
function activityThings(list: any[]): string[] {
  const seen = new Map<string, number>();
  return list.map((a) => {
    // the sentence first, the time after it: a screen reader's list of links then starts each item with who did what, not with a date. The repeat
    // guard keys on the text this renders to, without its markup (when() shows minutes and keeps the seconds only in the datetime attribute, so two
    // times seconds apart read the same), never on the raw time.
    const base = `${esc(a.summary)} ${when(a.time)}`, key = base.replace(/<[^>]+>/g, ""), n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    const text = `${base}${n > 1 ? ` (${n})` : ""}`;
    // an activity's own link when safe, else its repository on GitHub when that is safe, else plain text
    const u = safeUrl(a.link) ?? (typeof a.repository === "string" ? safeUrl(`https://github.com/${a.repository}`) : null);
    return u ? `<a href="${esc(u)}">${text}</a>` : text;
  });
}
const pulseDoors = (): [string, string][] => [[hrefPulseIndex("repo"), "By repository"], [hrefPulseIndex("person"), "By person"], [hrefPulseIndex("kind"), "By kind"]];
const pulseRead = (pu: PulseM) => `Read from GitHub ${pu.polledAt ? when(pu.polledAt) : "never"}; GitHub's feed can be hours behind.${pu.note ? ` ${esc(pu.note)}` : ""}`;
function renderPulse(m: Model, pageNo: number, staleNotice: string): string {
  const pu = pulseOf(m), p = page(pu.acts, pageNo);
  if (!p) throw new RouteNotFound();
  return screen({
    title: `Pulse (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? "Pulse" : `Pulse, page ${pageNo}`,
    lede: `${pu.truncated ? `The newest ${plural(pu.acts.length, "GitHub event")}` : plural(pu.acts.length, "GitHub event")} across the organisation${sinceOf(pu)}, newest first. ${pulseRead(pu)}`,
    staleNotice,
    things: activityThings(p.slice),
    nav: pagedNav({ back: [hrefHome(), "Home"], hrefAt: hrefPulse, pageNo, pages: p.pages, total: pu.acts.length, unit: "event", extra: pulseDoors() }),
  });
}
const DIM_WORDS: Record<Dim, { title: string; unit: string; units: string; lede: string }> = {
  repo: { title: "Pulse by repository", unit: "repository", units: "repositories", lede: "Each repository with GitHub events in the pulse, most first." },
  person: { title: "Pulse by person", unit: "person", units: "people", lede: "Each person with GitHub events in the pulse, most first." },
  kind: { title: "Pulse by kind", unit: "kind", units: "kinds", lede: "Each kind of GitHub event in the pulse, most first." },
};
function renderPulseIndex(m: Model, dim: Dim, pageNo: number, staleNotice: string): string {
  const pu = pulseOf(m), d = pu.dims[dim], w = DIM_WORDS[dim], p = page(d.tally, pageNo);
  if (!p) throw new RouteNotFound();
  return screen({
    title: `${w.title} (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? w.title : `${w.title}, page ${pageNo}`,
    lede: w.lede,
    staleNotice,
    things: p.slice.map((x) => door(hrefPulseBy(dim, d.slugOf.get(x.key)!), d.labelOf.get(x.key)!, plural(x.count, "event"))),
    nav: pagedNav({ back: [hrefPulse(), "Pulse"], hrefAt: (n) => hrefPulseIndex(dim, n), pageNo, pages: p.pages, total: d.tally.length, unit: w.unit, unitPlural: w.units }),
  });
}
function renderPulseBy(m: Model, dim: Dim, slug: string, pageNo: number, staleNotice: string): string {
  const pu = pulseOf(m), d = pu.dims[dim], key = d.keyOf.get(slug);
  if (key === undefined) throw new RouteNotFound();
  const list = pu.acts.filter((a: any) => a?.[DIM_FIELD[dim]] === key), p = page(list, pageNo);
  if (!p || !list.length) throw new RouteNotFound();
  const label = d.labelOf.get(key)!, at = d.tally.findIndex((x) => x.key === key);
  const what = dim === "repo" ? `${plural(list.length, "GitHub event")} in ${esc(label)}` : dim === "person" ? `${plural(list.length, "GitHub event")} by ${esc(label)}` : `${esc(label)}: ${plural(list.length, "GitHub event")}`;
  return screen({
    title: `Pulse: ${label} (${pageNo} of ${p.pages})`,
    h1: pageNo === 1 ? `Pulse: ${label}` : `Pulse: ${label}, page ${pageNo}`,
    lede: `${what}${sinceOf(pu)}, newest first. ${pulseRead(pu)}`,
    staleNotice,
    things: activityThings(p.slice),
    nav: pagedNav({ back: [hrefPulseIndex(dim, Math.floor(Math.max(0, at) / PAGE) + 1), DIM_WORDS[dim].title.replace("Pulse by", "By")], hrefAt: (n) => hrefPulseBy(dim, slug, n), pageNo, pages: p.pages, total: list.length, unit: "event", extra: [[hrefPulse(), "Pulse"]] }),
  });
}

// ---- dispatch (takes a pre-built model: crawlAll builds it once and reuses it for every screen)
function dispatch(route: Route, m: Model, t: any, pageMs: number, staleNotice: string): string {
  switch (route.k) {
    case "home": return renderHome(m, t, staleNotice);
    case "cycle": return renderCycle(m, route.page, staleNotice);
    case "goal": return renderGoal(m, route.slug, pageMs, staleNotice);
    case "repo": return renderRepo(m, route.slug, t, staleNotice);
    case "more": return renderMore(m, route.page, staleNotice);
    case "pulse": return renderPulse(m, route.page, staleNotice);
    case "pulseIndex": return renderPulseIndex(m, route.dim, route.page, staleNotice);
    case "pulseBy": return renderPulseBy(m, route.dim, route.slug, route.page, staleNotice);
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
    const m = buildModel(tree);
    return { status: 200, html: dispatch(route, m, tree, Date.parse(at), staleNotice) };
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

// Crawls every reachable screen from "/" for the PUT render check: the model is built once (the pulse alone can add up to 812 screens, see the header;
// the tests time a full crawl at the schema's bounds, with and without a full pulse), and every door must resolve to 200 or the write is refused.
export function crawlAll(tree: any, nowMs: number, staleAfterS: number): string[] {
  const at = typeof tree?.observedAt === "string" ? tree.observedAt : null;
  if (!tree || !at) return ["/"];
  const age = nowMs - Date.parse(at), stale = age > staleAfterS * 1000;
  const staleNotice = stale ? notice(`Last seen ${when(at)}, ${esc(ago(age))}: ${esc(tree.host)} has not reported since. What follows is the last good copy.`) : "";
  const m = buildModel(tree);
  const atMs = Date.parse(at);
  const seen = new Set<string>(["/"]);
  const queue: string[] = ["/"];
  const visited: string[] = [];
  while (queue.length) {
    const path = queue.shift()!;
    const route = parseRoute(path);
    if (!route) throw new Error(`door ${path} is a dead end (404)`);
    let html: string;
    try { html = dispatch(route, m, tree, atMs, staleNotice); } catch (e) { if (e instanceof RouteNotFound) throw new Error(`door ${path} is a dead end (404)`); throw e; }
    visited.push(path);
    for (const match of html.matchAll(/href="(\/[^"]*)"/g)) {
      const href = match[1];
      if (!seen.has(href)) { seen.add(href); queue.push(href); }
    }
  }
  return visited;
}
