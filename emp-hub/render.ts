// The emp-hub pages: the pushed payload (programs/emp-hub/collect.ts in bdelanghe/home) as plain semantic HTML for a screen reader, laid out so no page
// scrolls. The hub (/) is a short list of links; every goal, repository and meeting is a page of its own; every list holds at most BUDGET items and a
// longer one continues on a named next page ("More: Open, page 2"). A parent links to its children and never repeats them. No details, summary, accordion,
// toggle, script or "show more": every fact is on a page that a link reaches. Each page has one h1 (what the page is), a status paragraph that is always
// there (when the payload was observed, or "Last seen"), the content, and the way back up. Every value is escaped; a link is made only from an http(s)
// URL or one of this site's own paths. Times are written out ("30 Nov 2026, 20:00 UTC") inside <time datetime>.
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const safeUrl = (u: unknown): string | null => (typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const link = (url: unknown, text: string) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}">${esc(text)}</a>` : esc(text); };
// a link to one of this site's own pages (the path is built here from slugs, never taken from the payload as is)
const go = (path: string, text: string) => `<a href="${esc(path)}">${esc(text)}</a>`;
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
// The facto record of a repository (label Repo, name "<owner>/<name>"), as a link to facto's query page with the read filled in. The base is the payload's own
// facto link (collector: LINKS), so the page names no host of its own; no facto link or no GitHub URL = no link.
export const factoRepoLink = (r: any, links: any[] | undefined): string => {
  const base = safeUrl((links ?? []).find((l: any) => l?.name === "facto")?.url), m = typeof r.github === "string" ? r.github.match(/^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)$/) : null;
  if (!base || !m || /['\\]/.test(m[1])) return "";
  const q = `MATCH (n:Repo) WHERE n.name = '${m[1]}' RETURN n, properties(n) AS p`;
  return link(`${base.replace(/\/+$/, "")}/?${new URLSearchParams({ graph: "pkg", lang: "cypher", q })}`, `${r.name} in facto`);
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ul = (items: string[]) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "");

// The most items one list holds. A longer list continues on its next page; the page says so with a link that names it.
export const BUDGET = 6;
// The most names written inside one sentence (branches of a repository, repositories under a status); more than that is a list page of its own.
const INLINE = 5;
// The most characters of one free text (a goal's Next, what was said, a meeting's summary, why a repository is blocked) on a page; the rest continues on
// its own page, cut between sentences where it can be, never in a word.
export const PROSE = 420;
export const chunks = (text: string, limit = PROSE): string[] => {
  const out: string[] = [];
  let cur = "";
  const add = (piece: string) => { if (!cur) cur = piece; else if (cur.length + 1 + piece.length <= limit) cur += ` ${piece}`; else { out.push(cur); cur = piece; } };
  for (const sentence of text.trim().split(/(?<=[.;!?])\s+/)) {
    if (sentence.length <= limit) { add(sentence); continue; }
    for (const w of sentence.split(/\s+/)) for (let i = 0; i < w.length || i === 0; i += limit) add(w.slice(i, i + limit));
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
};

const STYLE = `<style>:root{color-scheme:light dark;--fg:#1b1b1f;--bg:#fff;--line:#555;font:16px/1.45 system-ui,sans-serif}@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--bg:#16161a;--line:#aaa}}body{background:var(--bg);color:var(--fg);margin:0;overflow-wrap:anywhere}main{max-width:46rem;margin:auto;padding:0 1rem .5rem}h1{font-size:1.3rem;margin:.6rem 0 .4rem}h2{font-size:1.1rem;margin:.6rem 0 .2rem}p,ul,blockquote{margin:.4rem 0}ul{padding-left:1.25rem}blockquote{margin-left:0;padding-left:.75rem;border-left:3px solid var(--line)}a{color:inherit}.notice{border:2px solid var(--line);padding:.4rem .6rem;font-weight:600}</style>`;
const SITE = "Empathic hub";
const HUB: [string, string] = ["/", SITE];
type Up = [string, string][];
type P = { title: string; body: string; up: Up };
const notice = (msg: string) => `<p class="notice" role="status">${msg}</p>`;
const frame = (title: string, status: string, body: string, up: Up): string =>
  `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title === SITE ? SITE : `${title}, ${SITE}`)}</title>${STYLE}</head><body><main><h1>${esc(title)}</h1>${status}${body}`
  + (up.length ? `<nav aria-label="Up"><p>Up: ${up.map(([h, t]) => go(h, t)).join(", ")}</p></nav>` : "") + `</main></body></html>\n`;

// Every page of the site for a stored payload at `nowMs`, by path, as whole HTML documents. No payload yet, or one that cannot be rendered (`unrenderable`),
// is one notice page at "/". Throws on a shape it cannot take: PUT /tree's render check and the notice page rely on that.
export const site = (t: any | null, nowMs: number, staleAfterS: number, unrenderable = false): Map<string, string> => {
  const at = typeof t?.observedAt === "string" ? t.observedAt : null;
  if (!t || !at) return new Map([["/", frame(SITE, notice("No data has been received yet. Last seen: never."), "", [])]]);
  if (unrenderable) return new Map([["/", frame(SITE, notice(`Last seen ${when(at)}: the stored copy could not be rendered, so there is nothing newer to show.`), "", [])]]);
  const age = nowMs - Date.parse(at), stale = age > staleAfterS * 1000;
  const status = stale
    ? notice(`Last seen ${when(at)}, ${esc(ago(age))}: ${esc(t.host)} has not reported since. What follows is the last good copy.`)
    : `<p role="status">Observed ${when(at)} on ${esc(t.host)}.</p>`;
  return new Map([...pages(t, Date.parse(at))].map(([path, p]) => [path, frame(p.title, status, p.body, p.up)]));
};
// One page: the HTML at `path`, or null when the payload has no such page. Any path of a missing or unrenderable payload is its notice page.
export const page = (t: any | null, nowMs: number, staleAfterS: number, path = "/", unrenderable = false): string | null => {
  const s = site(t, nowMs, staleAfterS, unrenderable);
  return s.size === 1 && s.has("/") && (unrenderable || typeof t?.observedAt !== "string") ? s.get("/")! : s.get(path) ?? null;
};

// the status words (collector: statusOf), in roll-up order, as written on the page
const ORDER = ["blocked", "unreadable", "dirty", "needs-rebase", "off-wip", "extra-branches", "unpushed", "ahead", "no-wip", "clean"];
const LABEL: Record<string, string> = { blocked: "Blocked", unreadable: "Unreadable", dirty: "Dirty", "needs-rebase": "Needs rebase", "off-wip": "Off wip", "extra-branches": "Extra branches", unpushed: "Unpushed", ahead: "Work on the wip", "no-wip": "No wip", clean: "Clean" };
// nothing to act on by itself: work sitting on the wip is the design (one commit on top of main)
const CALM = new Set(["clean", "no-wip", "ahead"]);
const word = (s: string) => (LABEL[s] ?? String(s)).toLowerCase();

// What there is to act on in a repository. A missing wip branch is not one by itself (almost every repository has none); it is reported only beside
// something that is.
export function attentionOf(r: any, wipBranch: string): string[] {
  const w = r.wip ?? {};
  const a: string[] = [];
  const reasons: string[] = r.reasons ?? [];
  if (r.blockedBy) a.push(`blocked: ${r.blockedBy}`);
  for (const p of r.problems ?? []) a.push(`unreadable: ${p}`);
  const behind = w.behindMain ?? 0, h = r.health ?? {};
  if (r.uncommitted === null) a.push("uncommitted files: unknown");
  else if (r.uncommitted > 0) a.push(plural(r.uncommitted, "uncommitted file"));
  if (behind > 0) a.push(`wip is ${plural(behind, "commit")} behind ${r.defaultBranch}`);
  if (reasons.includes("off-wip")) a.push(`checked out on ${r.branch ?? "a detached head"}, not ${wipBranch}`);
  if (r.otherRemoteBranchesByBobby.length) a.push(`${plural(r.otherRemoteBranchesByBobby.length, "other origin branch", "other origin branches")} by Bobby`);
  if (reasons.includes("unpushed")) a.push(w.origin ? `wip is ${plural(w.aheadOfOrigin ?? 0, "commit")} ahead of origin's copy of it, not pushed` : "wip branch not on origin, not pushed");
  if (r.otherLocalBranches.length) a.push(plural(r.otherLocalBranches.length, "other local branch", "other local branches"));
  if (typeof h.stashes === "number" && h.stashes > 0) a.push(plural(h.stashes, "stash", "stashes"));
  if (typeof h.worktrees === "number" && h.worktrees > 1 && !(r.worktrees ?? []).length) a.push(plural(h.worktrees - 1, "extra worktree"));
  if (a.length && !reasons.includes("unreadable") && !w.local) a.push("no local wip branch");
  return a;
}

// The one-branch rule (collector: health): why a repository fails it, as plain facts; [] = it passes. A payload from an older collector has no health.
export function healthFacts(r: any, wipBranch: string): string[] {
  const h = r.health;
  if (!h || h.ok) return [];
  const a: string[] = [];
  const n = h.extraBranchCount ?? 0;
  if (n > 0) a.push(`${plural(n, "extra branch", "extra branches")}: ${h.extraBranches.slice(0, INLINE).join(", ")}${n > Math.min(INLINE, h.extraBranches.length) ? " and others" : ""}`);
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

// the short state of a repository with nothing to report: where it is checked out and how its wip stands
function quietState(r: any): string {
  const w = r.wip ?? {};
  const where = r.branch ? `on ${esc(r.branch)}` : "on a detached head";
  const wip = !(w.local || w.origin) ? "no wip branch" : w.aheadOfMain === null || w.behindMain === null ? "wip, main not compared" : w.aheadOfMain > 0 ? `wip ${plural(w.aheadOfMain, "commit")} ahead of main${w.origin ? ", on origin" : ", local only"}` : `wip, level with main${w.local && !w.origin ? ", local only (nothing to push)" : ""}`;
  return `${where}, ${wip}`;
}

// The goal groups, in page order (collector: statusGroup): in-progress, open, blocked, anything else, done or closed.
const GROUPS = ["In progress", "Open", "Blocked", "Other status", "Done"];
const GROUP_PATH = ["in-progress", "open", "blocked", "other-status", "done"];
const groupOf = (status: unknown): number => { const s = String(status ?? "").toLowerCase(); return s === "in-progress" ? 0 : s === "open" ? 1 : s === "blocked" ? 2 : s === "done" || s === "closed" ? 4 : 3; };

// distinct url slugs from ids or names: lower case, letters and digits, a clash gets a number
const slugger = (strip: RegExp) => {
  const used = new Set<string>();
  return (raw: unknown): string => {
    const base = String(raw).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(strip, "") || "x";
    let k = base, n = 2; while (used.has(k)) k = `${base}-${n++}`;
    used.add(k); return k;
  };
};

function pages(t: any, pageMs: number): Map<string, P> {
  const out = new Map<string, P>();
  // A list of at most BUDGET items per page: `base`, then `base/2`, `base/3`. Each page names the next one; a later page leads back to the one before.
  const paged = (base: string, title: string, intro: string, items: string[], up: Up, empty: string, tail = "") => {
    const n = Math.max(1, Math.ceil(items.length / BUDGET));
    const at = (k: number) => (k === 0 ? base : `${base}/${k + 1}`), name = (k: number) => (k === 0 ? title : `${title}, page ${k + 1}`);
    for (let k = 0; k < n; k++) out.set(at(k), {
      title: name(k),
      body: (k === 0 ? intro : "") + (items.length ? ul(items.slice(k * BUDGET, (k + 1) * BUDGET)) : `<p>${empty}</p>`) + (k + 1 < n ? `<p>${go(at(k + 1), `More: ${name(k + 1)}`)}</p>` : tail),
      up: k ? [[at(k - 1), name(k - 1)], ...up] : up,
    });
  };

  // A free text: its first part, escaped, for the page that owns it, and (when there is more) the link to the rest, which is pages of its own under `base`.
  const prose = (base: string, title: string, text: unknown, up: Up, short = title): { first: string; more: string } => {
    const parts = chunks(String(text ?? ""));
    const at = (k: number) => (k === 0 ? base : `${base}/${k + 1}`), name = (k: number) => (k === 0 ? `${title}, continued` : `${title}, continued, page ${k + 1}`);
    parts.slice(1).forEach((part, k, rest) => out.set(at(k), { title: name(k), body: `<p>${esc(part)}</p>` + (k + 1 < rest.length ? `<p>${go(at(k + 1), `More: ${name(k + 1)}`)}</p>` : ""), up: k ? [[at(k - 1), name(k - 1)], ...up] : up }));
    return { first: esc(parts[0]), more: parts.length > 1 ? go(base, `More: ${short}, continued`) : "" };
  };

  const repos: any[] = t.repos, goals = t.goals, wip: string = t.wipBranch;
  const items: any[] = goals.status === "ok" ? goals.items : [];
  const meetings: any[] = Array.isArray(t.meetings) ? t.meetings : [];

  // ---- goals: each goal is a page; the cycle's goals (collector: why includes "cycle") are one list by priority, the rest one list per status group
  const isCycle = (g: any) => Array.isArray(g.why) && g.why.includes("cycle");
  const goalSlug = slugger(/^goal-/), slugs = new Map<string, string>(items.map((g) => [g.id, goalSlug(g.id)]));
  const meetSlug = slugger(/^meeting-/), mslugs = new Map<any, string>(meetings.map((m) => [m, meetSlug(m.id)]));
  const cycle = items.filter(isCycle).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || String(a.id).localeCompare(String(b.id))), rest = items.filter((g) => !isCycle(g));
  const goalsTitle = cycle.length ? "Other goals" : "Goals";
  const goalPath = (g: any) => `/goal/${slugs.get(g.id)}`;
  const goalLine = (g: any, showStatus: boolean) => `${go(goalPath(g), g.name)}${showStatus ? `. Status: ${esc(g.status ?? "unknown")}` : ""}${Number.isInteger(g.priority) ? `. Priority: ${g.priority}` : ""}.`;
  for (const g of items) {
    const writtenMs = Date.parse(g.observedAt ?? ""), lag = pageMs - writtenMs;
    // goal text is written by hand or by an agent: say so when it is much older than the git reads, and when its date is later than them (a wrong clock)
    const older = !Number.isFinite(lag) ? "" : lag > 6 * 3600 * 1000 ? `, ${ago(lag).replace(" ago", "")} before this page's git reads` : lag < -60 * 1000 ? ", a time later than this page's git reads, so the record's clock is wrong" : "";
    const facts = [`Status: ${esc(g.status ?? "unknown")}.`, `Owner: ${esc(g.owner ?? "unknown")}.`, Number.isInteger(g.priority) ? `Priority: ${g.priority}.` : "", g.repo ? `Repository: ${esc(g.repo)}.` : "", `Text written: ${when(g.observedAt)}${older}.`].filter(Boolean).join(" ");
    const doc = g.doc ? (safeUrl(g.doc) ? link(g.doc, isZulip(g.doc) ? "Planning topic" : "Document") : `Document: ${esc(g.doc)}`) : "";
    const said = typeof g.context === "string" && g.context ? go(`${goalPath(g)}/said`, "What was said when this goal was set") : "";
    const from = meetings.filter((m) => m.goals.includes(g.id)).map((m) => go(`/meeting/${mslugs.get(m)}`, `Meeting: ${m.name}`));
    const list: [string, string] = isCycle(g) ? ["/cycle", "This cycle"] : [`/goals/${GROUP_PATH[groupOf(g.status)]}`, GROUPS[groupOf(g.status)]];
    const here: [string, string] = [goalPath(g), g.name];
    const next = g.next ? prose(`${goalPath(g)}/next`, `Next: ${g.name}`, g.next, [here, HUB], "Next") : { first: "none recorded.", more: "" };
    out.set(goalPath(g), {
      title: g.name,
      body: `<p>Next: ${next.first}${next.more ? ` ${next.more}` : ""}</p><p>Facts: ${facts}</p>${doc || said || from.length ? `<p>${[doc, said, ...from].filter(Boolean).join(", ")}.</p>` : ""}`,
      up: [list, HUB],
    });
    if (said) {
      const q = prose(`${goalPath(g)}/said/more`, `Said: ${g.name}`, g.context, [[`${goalPath(g)}/said`, `Said: ${g.name}`], here, HUB], "what was said");
      out.set(`${goalPath(g)}/said`, {
        title: `Said: ${g.name}`,
        body: `<p>What was said when this goal was set. Reference, not a task: the task is the goal's Next line.</p><blockquote><p>${q.first}</p></blockquote>${q.more ? `<p>${q.more}</p>` : ""}`,
        up: [here, HUB],
      });
    }
  }
  if (cycle.length) paged("/cycle", "This cycle", "<p>The goals set at cycle planning, in priority order. A status of open means not started.</p>", cycle.map((g) => goalLine(g, true)), [HUB], "");
  const present = GROUPS.map((_, gi) => rest.filter((g) => groupOf(g.status) === gi));
  present.forEach((of, gi) => { if (of.length) paged(`/goals/${GROUP_PATH[gi]}`, GROUPS[gi], "", of.map((g) => goalLine(g, gi >= 3)), [["/goals", goalsTitle], HUB], ""); });
  out.set("/goals/about", {
    title: "How to read a goal",
    body: "<p>Each goal gives the outcome wanted, then Next (the action to take), then its facts. Goal text is written by a person or an agent and can be older than the repository facts, which are read from git every round; each goal says when its text was written. An owner whose name starts with work- or personal- is a fleet agent seat, not a person.</p>",
    up: [["/goals", goalsTitle], HUB],
  });
  out.set("/goals", {
    title: goalsTitle,
    body: (goals.status === "ok"
      ? (rest.length ? ul(present.map((of, gi) => (of.length ? go(`/goals/${GROUP_PATH[gi]}`, GROUPS[gi]) : "")).filter(Boolean)) : cycle.length ? "<p>No other goals.</p>" : "<p>No Empathic goals.</p>") + (goals.note ? `<p>${esc(goals.note)}</p>` : "")
      : `<p>Goals could not be read this time: ${esc(goals.note)}.</p>`) + `<p>${go("/goals/about", "How to read a goal")}</p>`,
    up: [HUB],
  });

  // ---- repositories: each is a page; the ones with something to act on are one list, the rest another
  const rank = (r: any) => ORDER.indexOf(r.status);
  const isQuiet = (r: any) => CALM.has(r.status) && (!r.health || r.health.ok);
  const busy = repos.filter((r) => !isQuiet(r)).sort((a, b) => rank(a) - rank(b)), quiet = repos.filter(isQuiet);
  const rated = repos.filter((r) => r.health), passing = rated.filter((r) => r.health.ok);
  const repoSlug = slugger(/^$/), rslugs = new Map<any, string>(repos.map((r) => [r, repoSlug(r.name)]));
  const repoPath = (r: any) => `/repo/${rslugs.get(r)}`;
  // its state in a word or two: the first status, or that it fails the one-branch rule, or nothing to report
  const stateOf = (r: any) => (isQuiet(r) ? "nothing to report" : CALM.has(r.status) ? "fails the one-branch rule" : word(r.status));
  for (const r of repos) {
    const w = r.wip ?? {}, here: [string, string] = [repoPath(r), r.name];
    // nothing to act on from the status, yet it is not quiet: it fails the one-branch rule, so the rule's own facts are what needs attention
    const attention0 = attentionOf({ ...r, blockedBy: null }, wip), attention = attention0.length || r.blockedBy ? attention0 : healthFacts(r, wip);
    const why = r.blockedBy ? prose(`${repoPath(r)}/blocked`, `Why ${r.name} is blocked`, r.blockedBy, [here, HUB]) : null;
    const rel = (a: number | null, b: number | null, base: string) => (a === null || b === null ? null : `${plural(a, "commit")} ahead of and ${plural(b, "commit")} behind ${base}`);
    const facts = [
      `Checked out: ${r.branch ? esc(r.branch) : "a detached head"}${r.head ? ` at ${esc(r.head)}` : ""}.`,
      w.local || w.origin
        ? `wip branch: ${w.local ? "local" : "not local"}, ${w.origin ? "on origin" : "not on origin"}${rel(w.aheadOfMain, w.behindMain, `origin/${esc(r.defaultBranch)}`) ? `; ${rel(w.aheadOfMain, w.behindMain, `origin/${esc(r.defaultBranch)}`)}` : ""}${rel(w.aheadOfOrigin, w.behindOrigin, "origin's copy of it") ? `; ${rel(w.aheadOfOrigin, w.behindOrigin, "origin's copy of it")}` : ""}.`
        : "wip branch: none, local or on origin.",
      `Cake cut: ${r.cake === true ? "yes" : r.cake === false ? "no" : "unknown"}. Uncommitted files: ${r.uncommitted === null ? "unknown" : r.uncommitted}. Last commit: ${when(r.lastCommit)}.`,
    ];
    // a short list of names is one sentence here; a long one is a list page of its own
    const names = (label: string, key: string, list: string[]) => {
      if (!list.length) return `${esc(label)}: none.`;
      if (list.length <= INLINE) return `${esc(label)}: ${list.join(", ")}.`;
      paged(`${repoPath(r)}/${key}`, `${label} of ${r.name}`, "", list, [here, HUB], "");
      return `${go(`${repoPath(r)}/${key}`, `${label} of ${r.name}`)}.`;
    };
    const wts = r.worktrees.map((x: any) => `${esc(x.path.split("/").pop())} on ${x.branch ? esc(x.branch) : "a detached head"}${x.missing ? ", directory missing" : typeof x.uncommitted === "number" && x.uncommitted > 0 ? `, ${plural(x.uncommitted, "uncommitted file")}` : ""}`);
    facts.push(names("Other local branches", "local-branches", r.otherLocalBranches.map(esc)), names("Other origin branches by Bobby", "origin-branches", r.otherRemoteBranchesByBobby.map(esc)), names("Worktrees", "worktrees", wts));
    if (r.problems.length) facts.push(`Read problems: ${esc(r.problems.join("; "))}.`);
    const outside = [safeUrl(r.github) ? link(r.github, `${r.name} on GitHub`) : "", factoRepoLink(r, t.links)].filter(Boolean);
    const lead = isQuiet(r) ? `<p>Nothing to report: ${quietState(r)}.</p>` : `<p>Needs attention:</p>${ul([...(why ? [`blocked: ${why.first}${why.more ? ` ${why.more}` : ""}`] : []), ...(attention.length || why ? attention : (r.reasons ?? []).map(word)).map(esc)].slice(0, BUDGET))}`;
    out.set(repoPath(r), {
      title: `${r.name}: ${stateOf(r)}`,
      body: lead + ul(facts) + (outside.length ? `<p>${outside.join(", ")}.</p>` : ""),
      up: [isQuiet(r) ? ["/repos/quiet", "Nothing to report"] : ["/repos/attention", "Needs attention"], HUB],
    });
  }
  const REPOS: [string, string] = ["/repos", "Repositories"];
  paged("/repos/attention", "Needs attention", "", busy.map((r) => `${go(repoPath(r), r.name)}: ${esc(stateOf(r))}.`), [REPOS, HUB], "No repository needs attention.");
  paged("/repos/quiet", "Nothing to report", "", quiet.map((r) => `${go(repoPath(r), r.name)}: ${quietState(r)}.`), [REPOS, HUB], "Every repository has something to report.");
  // the roll-up: one line per status that occurs, blocked first (why is on the repository's own page); a repository is under every reason that applies
  const rollup = ORDER.filter((s) => repos.some((r) => (r.reasons ?? [r.status]).includes(s))).map((s) => {
    const rs = repos.filter((r) => (r.reasons ?? [r.status]).includes(s));
    const names = rs.slice(0, INLINE).map((r) => esc(r.name)).join(", ") + (rs.length > INLINE ? " and others" : "");
    return s === "clean" ? `Clean (${rs.length}): listed under Nothing to report` : `${LABEL[s]} (${rs.length}): ${names}`;
  });
  paged("/repos/status", "Repositories by status", "", rollup, [REPOS, HUB], "No repositories.");
  if (rated.length) out.set("/repos/rule", {
    title: "The one-branch rule",
    body: `<p>The one-branch rule checks branch shape only: one local branch (the wip), checked out, clean, no stashes, no extra worktrees, not behind the default branch, pushed. It does not check that the code builds. Each repository should only have its wip branch on origin; Bobby's other origin branches are projections.</p>`
      + `<p>${passing.length} of ${plural(rated.length, "repository", "repositories")} pass. ${passing.length < rated.length ? `The ones that fail are under ${go("/repos/attention", "Needs attention")}, each with its reasons.` : "No repository fails the one-branch rule."}</p>`,
    up: [REPOS, HUB],
  });
  if (t.notRepos.length) paged("/repos/other", "Other directories", `<p>Directories under ${esc(t.root)} that are not git repositories.</p>`, t.notRepos.map(esc), [REPOS, HUB], "");
  out.set("/repos", {
    title: "Repositories",
    body: `<p>${plural(repos.length, "repository", "repositories")} under ${esc(t.root)}. Branches count as Bobby's by this rule: ${esc(t.authorRule)}.</p>`
      + ul([go("/repos/attention", "Needs attention"), go("/repos/quiet", "Nothing to report"), go("/repos/status", "Repositories by status"), rated.length ? go("/repos/rule", "The one-branch rule") : "", t.notRepos.length ? go("/repos/other", "Other directories") : ""].filter(Boolean)),
    up: [HUB],
  });

  // ---- meetings: written only when there is one to show or the read failed (an older collector sends neither)
  const meetingsFailed = t.meetingsStatus?.status === "unavailable";
  for (const m of meetings) {
    const here = `/meeting/${mslugs.get(m)}`, outside = [safeUrl(m.notesUrl) ? link(m.notesUrl, "Notes") : "", safeUrl(m.recordingUrl) ? link(m.recordingUrl, "Recording") : ""].filter(Boolean);
    const sum = m.summary ? prose(`${here}/summary`, `Summary of the meeting ${m.name}`, m.summary, [[here, `Meeting: ${m.name}`], HUB], "Summary") : null;
    out.set(here, {
      title: `Meeting: ${m.name}`,
      body: `<p>Date: ${when(m.startTime)}</p>` + (sum ? `<p>Summary: ${sum.first}${sum.more ? ` ${sum.more}` : ""}</p>` : "") + `<p>${[...outside, go(`${here}/goals`, "Goals from this meeting")].join(", ")}.</p>`,
      up: [["/meetings", "Meetings"], HUB],
    });
    const byId = new Map<string, any>(items.map((g) => [g.id, g]));
    paged(`${here}/goals`, `Goals from the meeting ${m.name}`, "", m.goals.map((id: string) => (byId.has(id) ? go(goalPath(byId.get(id)), byId.get(id).name) : esc(id))), [[here, `Meeting: ${m.name}`], HUB], "");
  }
  if (meetings.length) paged("/meetings", "Meetings", "<p>Meetings that a goal relates to, newest first.</p>", meetings.map((m) => `${go(`/meeting/${mslugs.get(m)}`, m.name)}, ${when(m.startTime)}.`), [HUB], "");
  else if (meetingsFailed) out.set("/meetings", { title: "Meetings", body: `<p>Meetings could not be read this time: ${esc(t.meetingsStatus.note)}.</p>`, up: [HUB] });

  paged("/links", "Links", "", t.links.map((l: any) => `${link(l.url, l.name)}${l.note ? `: ${esc(l.note)}` : ""}`), [HUB], "No links.");

  // ---- the hub: what needs attention comes first and is always there (the first few repositories, each a link to its page, or that nothing does);
  // then one link per section, each with the little that says whether to go in
  const TOP = 3;
  out.set("/", {
    title: SITE,
    body: `<h2>Needs attention</h2>` + (busy.length
      ? ul(busy.slice(0, TOP).map((r) => `${go(repoPath(r), r.name)}: ${esc(stateOf(r))}.`)) + (busy.length > TOP ? `<p>${go("/repos/attention", "More: every repository that needs attention")}</p>` : "")
      : "<p>Nothing needs attention.</p>")
    + `<h2>Sections</h2>` + ul([
      cycle.length ? `${go("/cycle", "This cycle")}: the goals set at cycle planning.` : "",
      `${go("/goals", goalsTitle)}${goals.status === "ok" ? (rest.length ? `: ${present.map((of, gi) => (of.length ? `${of.length} ${GROUPS[gi].toLowerCase()}` : "")).filter(Boolean).join(", ")}` : ": none") : ": could not be read this time"}.`,
      `${go("/repos", "Repositories")}: ${plural(repos.length, "repository", "repositories")}${rated.length ? `, ${passing.length} of ${rated.length} pass the one-branch rule` : ""}.`,
      out.has("/meetings") ? `${go("/meetings", "Meetings")}${meetings.length ? `: ${esc(meetings[0].name)}` : ": could not be read this time"}.` : "",
      `${go("/links", "Links")}: ${t.links.slice(0, 3).map((l: any) => esc(l.name)).join(", ")}${t.links.length > 3 ? " and others" : ""}.`,
    ].filter(Boolean)),
    up: [],
  });
  return out;
}
