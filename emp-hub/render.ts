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
    : `<p>Observed ${when(at)}, ${esc(ago(age))}, on ${esc(t.host)}.</p>`;
  if (unrenderable) return `${HEAD}${notice(`Last seen ${when(at)}: the stored copy could not be rendered, so there is nothing newer to show.`)}${TAIL}`;
  return `${HEAD}${status}${body(t)}${TAIL}`;
};

// the status words (collector: statusOf), in roll-up order, as written on the page
const ORDER = ["blocked", "unreadable", "dirty", "needs-rebase", "off-wip", "extra-branches", "unpushed", "ahead", "no-wip", "clean"];
const LABEL: Record<string, string> = { blocked: "Blocked", unreadable: "Unreadable", dirty: "Dirty", "needs-rebase": "Needs rebase", "off-wip": "Off wip", "extra-branches": "Extra branches", unpushed: "Unpushed", ahead: "Ahead", "no-wip": "No wip", clean: "Clean" };
const QUIET = new Set(["clean", "no-wip"]);
const word = (s: string) => (LABEL[s] ?? String(s)).toLowerCase();

// What there is to act on in a repository. A missing wip branch is not one by itself (almost every repository has none); it is reported only beside
// something that is.
export function attentionOf(r: any, wipBranch: string): string[] {
  const w = r.wip ?? {};
  const a: string[] = [];
  const reasons: string[] = r.reasons ?? [];
  if (r.blockedBy) a.push(`blocked: ${r.blockedBy}`);
  for (const p of r.problems ?? []) a.push(`unreadable: ${p}`);
  const ahead = w.aheadOfMain ?? 0, behind = w.behindMain ?? 0;
  if (r.uncommitted === null) a.push("uncommitted files: unknown");
  else if (r.uncommitted > 0) a.push(plural(r.uncommitted, "uncommitted file"));
  if (behind > 0) a.push(`wip is ${plural(behind, "commit")} behind ${r.defaultBranch}`);
  if (reasons.includes("off-wip")) a.push(`checked out on ${r.branch ?? "a detached head"}, not ${wipBranch}`);
  if (r.otherRemoteBranchesByBobby.length) a.push(`${plural(r.otherRemoteBranchesByBobby.length, "other origin branch", "other origin branches")} by Bobby`);
  if (reasons.includes("unpushed")) a.push(w.origin ? `wip is ${plural(w.aheadOfOrigin ?? 0, "commit")} ahead of origin's copy of it, not pushed` : "wip branch not on origin, not pushed");
  if (ahead > 0) a.push(`wip is ${plural(ahead, "commit")} ahead of ${r.defaultBranch}`);
  if (r.otherLocalBranches.length) a.push(plural(r.otherLocalBranches.length, "other local branch", "other local branches"));
  if (a.length && !reasons.includes("unreadable")) {
    if (!w.local) a.push("no local wip branch");
    else if (!w.origin) a.push("wip branch not on origin");
  }
  return a;
}

// one line for a repository with nothing to report: its name, its short state, its link
function quietLine(r: any): string {
  const w = r.wip ?? {};
  const where = r.branch ? `on ${esc(r.branch)}` : "on a detached head";
  const wip = !(w.local || w.origin) ? "no wip branch" : w.aheadOfMain === null || w.behindMain === null ? "wip, main not compared" : "wip, level with main";
  const bs: string[] = r.otherLocalBranches, shown = bs.slice(0, 5).map(esc).join(", ");
  const extra = [bs.length ? `${plural(bs.length, "other local branch", "other local branches")}: ${shown}${bs.length > 5 ? ` and ${bs.length - 5} more` : ""}` : "", r.problems.length ? plural(r.problems.length, "read problem") : "", r.cake === true ? "cake cut: yes" : ""].filter(Boolean);
  return `${esc(r.name)}: ${where}, ${wip}${extra.length ? `, ${extra.join(", ")}` : ""}${safeUrl(r.github) ? `. ${link(r.github, `${r.name} on GitHub`)}` : ""}`;
}

function repoSection(r: any, attention: string[]): string {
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
  return `<h3>${esc(r.name)}: ${word(r.status)}</h3>`
    + `<p>Needs attention:</p>${ul((attention.length ? attention : (r.reasons ?? []).map(word)).map(esc))}`
    + (safeUrl(r.github) ? `<p>${link(r.github, `${r.name} on GitHub`)}.</p>` : "")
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
function goalItem(g: any, slug: string, showStatus: boolean): string {
  const facts = [
    showStatus ? `Status: ${esc(g.status ?? "unknown")}.` : "",
    `Owner: ${esc(g.owner ?? "unknown")}.`,
    Number.isInteger(g.priority) ? `Priority: ${g.priority}.` : "",
    g.repo ? `Repository: ${esc(g.repo)}.` : "",
    `Observed: ${when(g.observedAt)}.`,
  ].filter(Boolean).join(" ");
  const doc = g.doc ? (safeUrl(g.doc) ? link(g.doc, isZulip(g.doc) ? "Planning topic" : "Document") : `Document: ${esc(g.doc)}`) : "";
  const ctx = typeof g.context === "string" && g.context ? `<a href="#context-${slug}">Context</a>` : "";
  return `<p>Goal (the outcome wanted): ${esc(g.name)}</p><p>Next: ${g.next ? esc(g.next) : "none recorded."}</p><p>Facts: ${facts}</p>${doc || ctx ? `<p>${[doc, ctx].filter(Boolean).join(" ")}</p>` : ""}`;
}

// The one-branch rule (collector: health): why a repository fails it, as plain facts; [] = it passes. A payload from an older collector has no health.
export function healthFacts(r: any, wipBranch: string): string[] {
  const h = r.health;
  if (!h || h.ok) return [];
  const a: string[] = [];
  const n = h.extraBranchCount ?? 0;
  if (n > 0) a.push(`${plural(n, "extra branch", "extra branches")}: ${h.extraBranches.map(esc).join(", ")}${n > h.extraBranches.length ? ` and ${n - h.extraBranches.length} more` : ""}`);
  if (!r.wip?.local) a.push("no local wip branch");
  if (h.onBranch !== wipBranch) a.push(`checked out on ${h.onBranch ? esc(h.onBranch) : "a detached head"}, not ${esc(wipBranch)}`);
  if (h.stashes === null) a.push("stashes unknown"); else if (h.stashes > 0) a.push(plural(h.stashes, "stash", "stashes"));
  if (h.worktrees === null) a.push("worktrees unknown"); else if (h.worktrees > 1) a.push(plural(h.worktrees - 1, "extra worktree"));
  if (h.dirty === null) a.push("uncommitted files unknown"); else if (h.dirty > 0) a.push(plural(h.dirty, "uncommitted file"));
  if (h.wipBehind === null) { if (r.wip?.local) a.push(`not compared with origin/${esc(r.defaultBranch)}`); } else if (h.wipBehind > 0) a.push(`${h.wipBehind} behind ${esc(r.defaultBranch)}`);
  if (!h.wipPushed && r.wip?.local) a.push("wip not pushed");
  if (!a.length) a.push("does not pass");
  return a;
}

// Under Repositories, before the per-repository sections: who fails the one-branch rule and why, then who passes. The words carry the meaning.
function healthHtml(rated: any[], wip: string): string {
  if (!rated.length) return "";
  const bad = rated.filter((r) => !r.health.ok), good = rated.filter((r) => r.health.ok);
  return `<h3>Needs attention</h3>` + (bad.length ? ul(bad.map((r) => `${esc(r.name)}: fails the one-branch rule: ${healthFacts(r, wip).join("; ")}`)) : "<p>No repository fails the one-branch rule.</p>")
    + (good.length ? `<h3>Passes the one-branch rule</h3>${ul(good.map((r) => `${esc(r.name)}: passes`))}` : "");
}

function body(t: any): string {
  const repos: any[] = t.repos, goals = t.goals;
  // needs attention = the derived status is neither clean nor no-wip (collector: statusOf)
  const rank = (r: any) => ORDER.indexOf(r.status);
  const busy = repos.filter((r) => !QUIET.has(r.status)).sort((a, b) => rank(a) - rank(b)), quiet = repos.filter((r) => QUIET.has(r.status));
  // the roll-up: one line per status that occurs, blocked first, with its count and the repository names (blocked: and why)
  const rated = repos.filter((r) => r.health), failing = rated.filter((r) => !r.health.ok);
  const summary = ul([
    `${plural(repos.length, "repository", "repositories")} under ${esc(t.root)}`,
    ...(rated.length ? [`One-branch rule: ${rated.length - failing.length} of ${rated.length} repositories pass`] : []),
    // a repository is listed under every reason that applies (its heading keeps the first); a line appears only when something is under it
    ...ORDER.filter((s) => repos.some((r) => (r.reasons ?? [r.status]).includes(s))).map((s) => {
      const rs = repos.filter((r) => (r.reasons ?? [r.status]).includes(s));
      const names = s === "blocked" ? rs.map((r) => `${esc(r.name)}${r.blockedBy ? ` (${esc(r.blockedBy)})` : ""}`).join("; ") : rs.map((r) => esc(r.name)).join(", ");
      return `${LABEL[s]} (${rs.length}): ${names}`;
    }),
  ]);
  const items: any[] = goals.status === "ok" ? goals.items : [];
  // one anchor per goal, from its id (a clash gets a number): the goal's own item, and its place in the Context section
  const slugs = new Map<string, string>(), used = new Set<string>();
  for (const g of items) {
    const base = String(g.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^goal-/, "") || "goal";
    let k = base, n = 2; while (used.has(k)) k = `${base}-${n++}`;
    used.add(k); slugs.set(g.id, k);
  }
  const goalsHtml = goals.status === "ok"
    ? (items.length ? GROUPS.map((grp, gi) => {
        const of = items.filter((g) => groupOf(g.status) === gi);
        return of.length ? `<h3>${grp}</h3><ul>${of.map((g) => `<li id="goal-${slugs.get(g.id)}">${goalItem(g, slugs.get(g.id)!, gi >= 3)}</li>`).join("")}</ul>` : "";
      }).join("") : "<p>No Empathic goals.</p>") + (goals.note ? `<p>${esc(goals.note)}</p>` : "")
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
  return `<h2>Summary</h2>${summary}`
    + `<h2>Goals</h2>${goalsHtml}`
    + `<h2>Repositories</h2><p>${esc(t.authorRule)}.</p>${healthHtml(rated, t.wipBranch)}${busy.map((r) => repoSection(r, attentionOf(r, t.wipBranch))).join("")}${quiet.length ? `<h3>Nothing to report</h3>${ul(quiet.map(quietLine))}` : ""}`
    + others
    + `<h2>Links</h2>${ul(t.links.map((l: any) => `${link(l.url, l.name)}${l.note ? `: ${esc(l.note)}` : ""}`))}`
    + meetingsHtml + contextHtml;
}
