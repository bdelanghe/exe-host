// The emp-hub page: the pushed payload (programs/emp-hub/collect.ts in bdelanghe/home) as plain semantic HTML for a screen reader. One h1, one h2 per
// section, one h3 per repository with something to act on (listed first) and one h3 "Nothing to report" holding the rest as a plain list, short lists, real links. No details, summary, accordion, toggle or "show more": every fact is on the page. Every value
// is escaped; a link is made only from an http(s) URL. Times are written out ("30 Nov 2026, 20:00 UTC") inside <time datetime>, with their age.
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const safeUrl = (u: unknown): string | null => (typeof u === "string" && /^https?:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const link = (url: unknown, text: string) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}">${esc(text)}</a>` : esc(text); };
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

const STYLE = `<style>:root{color-scheme:light dark;--fg:#1b1b1f;--bg:#fff;--line:#555;font:16px/1.5 system-ui,sans-serif}@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--bg:#16161a;--line:#aaa}}body{background:var(--bg);color:var(--fg);margin:0}main{max-width:46rem;margin:auto;padding:0 1rem 2rem}h1{font-size:1.5rem}h2{font-size:1.25rem;margin-top:2rem}h3{font-size:1.05rem;margin-top:1.5rem}a{color:inherit}.notice{border:2px solid var(--line);padding:.5rem .75rem;margin:.75rem 0;font-weight:600}</style>`;
const HEAD = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Empathic hub</title>${STYLE}</head><body><main><h1>Empathic hub</h1>`;
const TAIL = `</main></body></html>\n`;
const notice = (msg: string) => `<p class="notice" role="status">${msg}</p>`;

export const page = (t: any | null, nowMs: number, staleAfterS: number, unrenderable = false): string => {
  const at = typeof t?.observedAt === "string" ? t.observedAt : null;
  if (!t || !at) return `${HEAD}${notice("No data has been received yet. Last seen: never.")}${TAIL}`;
  const age = nowMs - Date.parse(at), stale = age > staleAfterS * 1000;
  const status = stale
    ? notice(`Last seen ${when(at)}, ${esc(ago(age))}: ${esc(t.host)} has not reported since. What follows is the last good copy.`)
    : `<p>Observed ${when(at)} on ${esc(t.host)}.</p>`;
  if (unrenderable) return `${HEAD}${notice(`Last seen ${when(at)}: the stored copy could not be rendered, so there is nothing newer to show.`)}${TAIL}`;
  return `${HEAD}${status}${body(t, Date.parse(at))}${TAIL}`;
};

// the status words (collector: statusOf), in roll-up order, as written on the page
const ORDER = ["blocked", "unreadable", "dirty", "needs-rebase", "off-wip", "extra-branches", "unpushed", "ahead", "no-wip", "clean"];
const LABEL: Record<string, string> = { blocked: "Blocked", unreadable: "Unreadable", dirty: "Dirty", "needs-rebase": "Needs rebase", "off-wip": "Off wip", "extra-branches": "Extra branches", unpushed: "Unpushed", ahead: "Work on the wip", "no-wip": "No wip", clean: "Clean" };
const QUIET = new Set(["clean", "no-wip"]);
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

// one line for a repository with nothing to report: its name, its short state, its link
function quietLine(r: any, links?: any[]): string {
  const w = r.wip ?? {};
  const where = r.branch ? `on ${esc(r.branch)}` : "on a detached head";
  const wip = !(w.local || w.origin) ? "no wip branch" : w.aheadOfMain === null || w.behindMain === null ? "wip, main not compared" : w.aheadOfMain > 0 ? `wip ${plural(w.aheadOfMain, "commit")} ahead of main${w.origin ? ", on origin" : ", local only"}` : `wip, level with main${w.local && !w.origin ? ", local only (nothing to push)" : ""}`;
  const bs: string[] = r.otherLocalBranches, shown = bs.slice(0, 5).map(esc).join(", ");
  const extra = [bs.length ? `${plural(bs.length, "other local branch", "other local branches")}: ${shown}${bs.length > 5 ? ` and ${bs.length - 5} more` : ""}` : "", r.problems.length ? plural(r.problems.length, "read problem") : "", r.cake === true ? "cake cut: yes" : ""].filter(Boolean);
  return `${esc(r.name)}: ${where}, ${wip}${extra.length ? `, ${extra.join(", ")}` : ""}${safeUrl(r.github) ? `. ${link(r.github, `${r.name} on GitHub`)}` : ""}${factoRepoLink(r, links) ? ` ${factoRepoLink(r, links)}` : ""}`;
}

function repoSection(r: any, attention0: string[], wipBranch = "", links?: any[]): string {
  // nothing to act on from the status, yet the section exists: it fails the one-branch rule, so the rule's own facts are what needs attention
  const attention = attention0.length ? attention0 : healthFacts(r, wipBranch);
  const w = r.wip ?? {};
  const rel = (a: number | null, b: number | null, base: string) => (a === null || b === null ? null : `${plural(a, "commit")} ahead of and ${plural(b, "commit")} behind ${base}`);
  const facts = [
    `Checked out: ${r.branch ? esc(r.branch) : "a detached head"}${r.head ? ` at ${esc(r.head)}` : ""}.`,
    w.local || w.origin
      ? `wip branch: ${w.local ? "local" : "not local"}, ${w.origin ? "on origin" : "not on origin"}${rel(w.aheadOfMain, w.behindMain, `origin/${esc(r.defaultBranch)}`) ? `; ${rel(w.aheadOfMain, w.behindMain, `origin/${esc(r.defaultBranch)}`)}` : ""}${rel(w.aheadOfOrigin, w.behindOrigin, "origin's copy of it") ? `; ${rel(w.aheadOfOrigin, w.behindOrigin, "origin's copy of it")}` : ""}.`
      : "wip branch: none, local or on origin.",
    `Cake cut: ${r.cake === true ? "yes" : r.cake === false ? "no" : "unknown"}.`,
    `Uncommitted files: ${r.uncommitted === null ? "unknown" : r.uncommitted}.`,
    `Last commit: ${when(r.lastCommit)}.`,
  ];
  const branches = (title: string, list: string[]) => (list.length ? `<p>${esc(title)}</p>${ul(list.map(esc))}` : `<p>${esc(title)}: none.</p>`);
  const wts = r.worktrees.length
    ? `<p>Worktrees: ${r.worktrees.length}.</p>${ul(r.worktrees.map((x: any) => `${esc(x.path.split("/").pop())} on ${x.branch ? esc(x.branch) : "a detached head"}${x.missing ? ", directory missing" : typeof x.uncommitted === "number" && x.uncommitted > 0 ? `, ${plural(x.uncommitted, "uncommitted file")}` : ""}`))}`
    : "<p>Worktrees: none.</p>";
  return `<h3>${esc(r.name)}: ${CALM.has(r.status) ? "fails the one-branch rule" : word(r.status)}</h3>`
    + `<p>Needs attention:</p>${ul((attention.length ? attention : (r.reasons ?? []).map(word)).map(esc))}`
    + (safeUrl(r.github) ? `<p>${link(r.github, `${r.name} on GitHub`)}.${factoRepoLink(r, links) ? ` ${factoRepoLink(r, links)}.` : ""}</p>` : "")
    + ul(facts)
    + branches("Other local branches", r.otherLocalBranches)
    + branches("Other origin branches by Bobby (each repository should only have its wip branch; the rest are projections)", r.otherRemoteBranchesByBobby)
    + wts
    + (r.problems.length ? `<p>Read problems: ${esc(r.problems.join("; "))}.</p>` : "");
}

// The goal groups, in page order (collector: statusGroup): in-progress, open, blocked, anything else, done or closed.
const GROUPS = ["In progress", "Open", "Blocked", "Other status", "Done"];
const groupOf = (status: unknown): number => { const s = String(status ?? "").toLowerCase(); return s === "in-progress" ? 0 : s === "open" ? 1 : s === "blocked" ? 2 : s === "done" || s === "closed" ? 4 : 3; };

// One goal: its name (the outcome wanted), Next (the action to take), one line of facts, the document, and the way to its Context. Each paragraph says what it is.
// `showStatus`: the group heading names the status for the first three groups only.
function goalItem(g: any, slug: string, showStatus: boolean, pageMs = NaN): string {
  const writtenMs = Date.parse(g.observedAt ?? ""), lag = pageMs - writtenMs;
  const older = Number.isFinite(lag) && lag > 6 * 3600 * 1000 ? `, ${ago(lag).replace(" ago", "")} before this page's git reads` : "";
  const facts = [
    showStatus ? `Status: ${esc(g.status ?? "unknown")}.` : "",
    `Owner: ${esc(g.owner ?? "unknown")}.`,
    Number.isInteger(g.priority) ? `Priority: ${g.priority}.` : "",
    g.repo ? `Repository: ${esc(g.repo)}.` : "",
    `Text written: ${when(g.observedAt)}${older}.`,
  ].filter(Boolean).join(" ");
  const doc = g.doc ? (safeUrl(g.doc) ? link(g.doc, isZulip(g.doc) ? "Planning topic" : "Document") : `Document: ${esc(g.doc)}`) : "";
  const ctx = typeof g.context === "string" && g.context ? `<a href="#context-${slug}">Context</a>` : "";
  return `<p>Goal: ${esc(g.name)}</p><p>Next: ${g.next ? esc(g.next) : "none recorded."}</p><p>Facts: ${facts}</p>${doc || ctx ? `<p>${[doc, ctx].filter(Boolean).join(" ")}</p>` : ""}`;
}

// The one-branch rule (collector: health): why a repository fails it, as plain facts; [] = it passes. A payload from an older collector has no health.
export function healthFacts(r: any, wipBranch: string): string[] {
  const h = r.health;
  if (!h || h.ok) return [];
  const a: string[] = [];
  const n = h.extraBranchCount ?? 0;
  if (n > 0) a.push(`${plural(n, "extra branch", "extra branches")}: ${h.extraBranches.join(", ")}${n > h.extraBranches.length ? ` and ${n - h.extraBranches.length} more` : ""}`);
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

// Under Repositories, before the per-repository sections: who fails the one-branch rule and why, then who passes. The words carry the meaning.
function healthHtml(rated: any[], wip: string): string {
  if (!rated.length) return "";
  const bad = rated.filter((r) => !r.health.ok), good = rated.filter((r) => r.health.ok);
  return `<p>The one-branch rule checks branch shape only: one local branch (the wip), checked out, clean, no stashes, no extra worktrees, not behind the default branch, pushed. It does not check that the code builds.</p><h3>Fails the one-branch rule</h3>` + (bad.length ? ul(bad.map((r) => `${esc(r.name)}: ${esc(healthFacts(r, wip).join("; "))}`)) : "<p>No repository fails the one-branch rule.</p>")
    + (good.length ? `<h3>Passes the one-branch rule</h3><p>${bad.length ? `The other ${plural(good.length, "repository", "repositories")}` : `All ${plural(good.length, "repository", "repositories")}`}.</p>` : "");
}

function body(t: any, pageMs = NaN): string {
  const repos: any[] = t.repos, goals = t.goals;
  // needs attention = the derived status is neither clean nor no-wip (collector: statusOf)
  const rank = (r: any) => ORDER.indexOf(r.status);
  const isQuiet = (r: any) => CALM.has(r.status) && (!r.health || r.health.ok);
  const busy = repos.filter((r) => !isQuiet(r)).sort((a, b) => rank(a) - rank(b)), quiet = repos.filter(isQuiet);
  // the roll-up: one line per status that occurs, blocked first, with its count and the repository names (blocked: and why)
  const rated = repos.filter((r) => r.health), failing = rated.filter((r) => !r.health.ok);
  const items: any[] = goals.status === "ok" ? goals.items : [];
  // the cycle's goals (collector: why includes "cycle") are their own section, first on the page, by priority whatever their status
  const isCycle = (g: any) => Array.isArray(g.why) && g.why.includes("cycle");
  const summary = ul([
    `${plural(repos.length, "repository", "repositories")} under ${esc(t.root)}`,
    ...(rated.length ? [`One-branch rule: ${rated.length - failing.length} of ${rated.length} repositories pass`] : []),
    // a repository is listed under every reason that applies (its heading keeps the first); a line appears only when something is under it
    ...(items.length ? [`Goals: ${items.filter(isCycle).length} this cycle; others: ${GROUPS.map((grp, gi) => [items.filter((g: any) => !isCycle(g) && groupOf(g.status) === gi).length, grp.toLowerCase()] as const).filter(([n]) => n).map(([n, l]) => `${n} ${l}`).join(", ") || "none"}`] : []),
    ...ORDER.filter((s) => repos.some((r) => (r.reasons ?? [r.status]).includes(s))).map((s) => {
      const rs = repos.filter((r) => (r.reasons ?? [r.status]).includes(s));
      const names = s === "blocked" ? rs.map((r) => `${esc(r.name)}${r.blockedBy ? ` (${esc(r.blockedBy)})` : ""}`).join("; ") : rs.map((r) => esc(r.name)).join(", ");
      return s === "clean" ? `Clean (${rs.length}): named under Repositories` : `${LABEL[s]} (${rs.length}): ${names}`;
    }),
  ]);
  // one anchor per goal, from its id (a clash gets a number): the goal's own item, and its place in the Context section
  const slugs = new Map<string, string>(), used = new Set<string>();
  for (const g of items) {
    const base = String(g.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^goal-/, "") || "goal";
    let k = base, n = 2; while (used.has(k)) k = `${base}-${n++}`;
    used.add(k); slugs.set(g.id, k);
  }
  const cycle = items.filter(isCycle).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || String(a.id).localeCompare(String(b.id))), rest = items.filter((g) => !isCycle(g));
  const li = (g: any, showStatus: boolean) => `<li id="goal-${slugs.get(g.id)}">${goalItem(g, slugs.get(g.id)!, showStatus, pageMs)}</li>`;
  const GOAL_INTRO = "<p>Each goal gives the outcome wanted, then Next (the action to take), then its facts. Goal text is written by a person or an agent and can be older than the repository facts, which are read from git every round; each goal says when its text was written. An owner whose name starts with work- or personal- is a fleet agent seat, not a person.</p>";
  const cycleHtml = cycle.length ? `<h2>This cycle</h2><p>The goals set at cycle planning, in priority order${Array.isArray(t.meetings) && t.meetings.length ? " (the meeting is under Meetings)" : ""}. A status of open means not started.</p>${GOAL_INTRO}<ul>${cycle.map((g) => li(g, true)).join("")}</ul>` : "";
  const goalsHtml = goals.status === "ok"
    ? (rest.length ? (cycle.length ? "" : GOAL_INTRO) + GROUPS.map((grp, gi) => {
        const of = rest.filter((g) => groupOf(g.status) === gi);
        return of.length ? `<h3>${grp}</h3><ul>${of.map((g) => li(g, gi >= 3)).join("")}</ul>` : "";
      }).join("") : cycle.length ? "<p>No other goals.</p>" : "<p>No Empathic goals.</p>") + (goals.note ? `<p>${esc(goals.note)}</p>` : "")
    : `<p>Goals could not be read this time: ${esc(goals.note)}.</p>`;
  const nameOf = new Map<string, string>(items.map((g) => [g.id, g.name]));
  const goalLink = (id: string) => (slugs.has(id) ? `<a href="#goal-${slugs.get(id)}">${esc(nameOf.get(id))}</a>` : esc(id));
  // Meetings: written only when there is one to show or the read failed (an older collector sends neither)
  const meetings: any[] = Array.isArray(t.meetings) ? t.meetings : [];
  const meetingsHtml = meetings.length
    ? `<h2>Meetings</h2><p>Meetings that a goal above relates to, newest first.</p>` + meetings.map((m: any) => `<h3>${esc(m.name)}</h3>`
      + `<p>Date: ${when(m.startTime)}</p>`
      + (m.summary ? `<p>Summary: ${esc(m.summary)}</p>` : "")
      + (safeUrl(m.notesUrl) || safeUrl(m.recordingUrl) ? `<p>${[safeUrl(m.notesUrl) ? link(m.notesUrl, "Notes") : "", safeUrl(m.recordingUrl) ? link(m.recordingUrl, "Recording") : ""].filter(Boolean).join(" ")}</p>` : "")
      + `<p>Goals from this meeting:</p>${ul(m.goals.map((id: string) => goalLink(id)))}`).join("")
    : t.meetingsStatus?.status === "unavailable" ? `<h2>Meetings</h2><p>Meetings could not be read this time: ${esc(t.meetingsStatus.note)}.</p>` : "";
  // Context: what was said when a goal was set, one entry per goal that has it, each with its way back
  const withContext = items.filter((g) => typeof g.context === "string" && g.context);
  const contextHtml = withContext.length
    ? `<h2>Context</h2><p>What was said when each goal was set. Reference, not a task: the task is the goal's Next line.</p>` + withContext.map((g) => `<h3 id="context-${slugs.get(g.id)}">${esc(g.name)}</h3><p>Said:</p><blockquote><p>${esc(g.context)}</p></blockquote><p><a href="#goal-${slugs.get(g.id)}">Back to the goal</a></p>`).join("")
    : "";
  const others = t.notRepos.length ? `<h2>Other directories</h2><p>Directories under ${esc(t.root)} that are not git repositories: ${esc(t.notRepos.join(", "))}.</p>` : "";
  return cycleHtml + `<h2>Summary</h2>${summary}`
    + `<h2>${cycle.length ? "Other goals" : "Goals"}</h2>${goalsHtml}`
    + `<h2>Repositories</h2><p>${esc(t.authorRule)}.</p>${healthHtml(rated, t.wipBranch)}${busy.map((r) => repoSection(r, attentionOf(r, t.wipBranch), t.wipBranch, t.links)).join("")}${quiet.length ? `<h3>Nothing to report</h3>${ul(quiet.map((r) => quietLine(r, t.links)))}` : ""}`
    + others
    + `<h2>Links</h2>${ul(t.links.map((l: any) => `${link(l.url, l.name)}${l.note ? `: ${esc(l.note)}` : ""}`))}`
    + meetingsHtml + contextHtml;
}
