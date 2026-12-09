// The one view both renderers read (Bobby 11-28, page v2: "payload first"). `viewOf(tree)` turns a page tree (projector.ts pageTree / fleetTree, the
// framed JSON-LD that is also written as index.jsonld) into sections of lines; `html(tree)` and `text(view)` (the `phobos-page` CLI) both render
// that view, so the page and the CLI cannot disagree: every line's text is made here, once.
// Every line keeps its source {shape, record, by, observedAt, contract} for `phobos-page show` and index.jsonld; the HTML does not print it. The HTML is FLAT
// (Bobby: never hide content under toggles; he uses a screen reader): no <details>, no <summary>, no "show more". Each family is an <h3> followed by its
// members as a plain list, always visible. Type-only imports from projector.ts (no runtime cycle).
import type { RowT, SectionT, Tree } from "./projector.ts";

export type Src = { shape: string; record: string; by: string; observedAt: string | null; contract: string | null; verdict: string | null; stale: boolean };
export type Line = { id?: string; text: string; state?: string; link?: { text: string; href: string }; src?: Src };
export type Family = { id: string; name: string; summary: string; defaults: string | null; members: Line[] };
export type Section = { id: string; name: string; command: string; lines: Line[]; families: Family[] };
export type View = { kind: "machine" | "fleet"; title: string; renderedAt: string; staleAfter: string; sections: Section[] };

const dec = (id: string) => { const x = id.replace(/^facto:/, ""); try { return decodeURIComponent(x); } catch { return x; } };
const srcOf = (r: RowT, now: string): Src => ({
  shape: r["ipso:shape"], record: dec(r["prov:wasDerivedFrom"]["@id"]), by: r["prov:wasAttributedTo"], observedAt: r["schema:dateModified"] ?? null,
  contract: r["ipso:contract"]?.["ipso:declaredIn"] ?? null, verdict: r["ipso:verdictFrom"] ?? null,
  stale: !!r["ipso:staleAfter"] && Date.parse(r["ipso:staleAfter"]) < Date.parse(now),
});
// the page node: the one typed schema:WebPage (a pushed tree need not list it first), else the first node
export const pageNode = (t: Tree): any => (t["@graph"] as any[]).find((n) => Array.isArray(n["@type"]) && n["@type"].includes("schema:WebPage")) ?? t["@graph"][0];
const sectionOf = (t: Tree, id: string) => (pageNode(t)["schema:hasPart"] as SectionT[]).find((s) => s["schema:identifier"] === id);
// only http(s) and in-page links are ever rendered as hrefs
export const safeHref = (h: unknown): h is string => typeof h === "string" && /^(https?:\/\/|#)/i.test(h);
const link = (r: RowT) => (safeHref(r["schema:url"]) ? { text: r["ipso:linkText"] ?? `Open ${r["schema:name"]}`, href: r["schema:url"] } : undefined);

// ---- units: families, with only what differs from the family's default ----
const FIELDS = [
  ["where", (r: RowT) => `runs ${r["ipso:where"]}`, "runs undeclared"],
  ["needs", (r: RowT) => { const n = r["ipso:needs"]; return n === undefined ? "needs not declared" : n.length ? `needs ${n.join(", ")}` : "needs nothing"; }, "needs not declared"],
  ["health", (r: RowT) => `health ${r["ipso:state"] ?? "unknown"}${r["ipso:probe"] && r["ipso:probe"] !== "none declared" ? ` by ${r["ipso:probe"]}` : ""}`, "health unknown"],
  ["portability", (r: RowT) => r["ipso:portability"] ?? "portability unknown", "portability unknown"],
  ["host", (r: RowT) => `on ${r["ipso:host"]}`, ""],
] as const;
const mode = (xs: string[]) => { const c = new Map<string, number>(); for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1); return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0]; };

export function familiesOf(rows: RowT[], now: string): { families: Family[]; same: string | null } {
  // a column every row leaves at the same unknown value is hidden from every family, and said once
  const hidden = FIELDS.filter(([, f, unk]) => unk && rows.length > 0 && rows.every((r) => f(r) === unk)).map(([k]) => k);
  const shown = FIELDS.filter(([k]) => !hidden.includes(k) && (k !== "host" || rows.some((r) => r["ipso:host"])));
  const by = new Map<string, RowT[]>();
  for (const r of rows) by.set(r["ipso:family"] ?? "ungrouped", [...(by.get(r["ipso:family"] ?? "ungrouped") ?? []), r]);
  const names = [...by.keys()].sort((a, b) => (a === "ungrouped" ? 1 : b === "ungrouped" ? -1 : a.localeCompare(b)));
  const families = names.map((name): Family => {
    const rs = by.get(name)!, def = new Map(shown.map(([k, f]) => [k, mode(rs.map(f))] as const));
    const hosted = rs.filter((r) => r["ipso:where"] === "hosted").length, launchd = rs.filter((r) => r["ipso:where"] === "launchd").length;
    return {
      id: `family-${name}`, name, summary: `${name} · ${rs.length} unit${rs.length === 1 ? "" : "s"} · ${hosted} hosted / ${launchd} launchd`,
      defaults: shown.length ? `Most members: ${shown.map(([k]) => def.get(k)).join(" · ")}` : null,
      members: rs.map((r) => {
        const diff = shown.map(([k, f]) => (f(r) === def.get(k) ? null : f(r))).filter((x): x is string => !!x);
        const stale = r["ipso:staleAfter"] && Date.parse(r["ipso:staleAfter"]) < Date.parse(now) ? "record stale" : null;
        const folded = (r["ipso:folded"] ?? []).length ? `with ${(r["ipso:folded"] as string[]).join(", ")}` : null;
        const holds = (r["ipso:holds"] ?? []).length ? `holds ${(r["ipso:holds"] as string[]).join("; ")}` : null;
        const l = link(r);
        return { id: `unit-${r["schema:name"]}`, text: [r["schema:name"], ...diff, folded, holds, stale].filter(Boolean).join(" · "), src: srcOf(r, now), ...(l ? { link: l } : {}) };
      }),
    };
  });
  return { families, same: hidden.length ? `Same for every unit: ${hidden.map((k) => FIELDS.find(([x]) => x === k)![2]).join(", ")}.` : null };
}

// ---- the view ----
export function viewOf(t: Tree): View {
  const page = pageNode(t), now: string = page["schema:dateModified"], kind = (page["@type"] as string[]).includes("ipso:FleetPage") ? "fleet" : "machine";
  const rowsOf = (id: string) => sectionOf(t, id)?.["ipso:row"] ?? [];
  const plain = (r: RowT): Line => ({ id: undefined, text: r["schema:text"] ? `${r["schema:name"]}: ${r["schema:text"]}` : r["schema:name"], state: r["ipso:state"], src: srcOf(r, now), ...(link(r) ? { link: link(r) } : {}) });
  const sections: Section[] = [];
  const add = (id: string, name: string, command: string, lines: Line[] = [], families: Family[] = []) => sections.push({ id, name, command, lines, families });
  if (kind === "machine") {
    const v = rowsOf("vitals"), idn = (k: string) => v.find((r) => r["schema:name"] === k && r["ipso:role"] === "identity");
    const identity = ["host.name", "host.type", "host.arch", "os.description", "tailnetName"].map((k) => idn(k)?.["schema:text"]).filter(Boolean).concat(idn("bootedAt") ? [`booted ${idn("bootedAt")!["schema:text"]}`] : []);
    const first = idn("host.name") ?? v.find((r) => r["ipso:role"] === "identity");
    const lines: Line[] = [];
    if (first) lines.push({ text: identity.join(" · "), src: srcOf(first, now) });
    for (const r of v.filter((x) => x["ipso:role"] === "vital")) lines.push({ text: `${r["schema:name"]}: ${r["schema:text"]} (${r["ipso:state"]})`, state: r["ipso:state"], src: srcOf(r, now) });
    const src = sectionOf(t, "vitals")?.["ipso:source"];
    if (src) lines.push({ text: `Source: ${src}.` });
    const gens = ["darwinGen", "homeGen"].map((k) => [k, idn(k) ?? v.find((r) => r["schema:name"] === k)] as const);
    if (gens.some(([, r]) => r)) lines.push({ text: `Built from: ${gens.filter(([, r]) => r).map(([k, r]) => `${k === "darwinGen" ? "darwin" : "home"} ${r!["schema:text"]}`).join(", ")}.`, src: srcOf(gens.find(([, r]) => r)![1]!, now) });
    add("vitals", "Vitals", "phobos-page vitals", lines);
    const att = rowsOf("attention");
    add("attention", "Attention", "phobos-page attention", att.length ? att.map(plain) : [{ text: "Nothing needs attention." }]);
    const cov = rowsOf("coverage");
    add("coverage", "Coverage", "phobos-page coverage", cov.length ? cov.map(plain) : [{ text: "Nothing: every unit declares a probe and every record family has a publisher." }]);
    const u = familiesOf(rowsOf("units"), now);
    add("units", "Units", "phobos-page units --machine", u.same ? [{ text: u.same }] : (u.families.length ? [] : [{ text: "None." }]), u.families);
    const n = rowsOf("names");
    add("names", "Services and names", "phobos-page names", n.length ? n.map(plain) : [{ text: "None." }]);
    add("grants", "macOS grants", "phobos-page grants", rowsOf("grants").map(plain));
    add("communication", "Communication", "phobos-page communication", rowsOf("communication").map(plain));
  } else {
    const u = familiesOf(rowsOf("units"), now);
    add("units", "Units", "phobos-page units", u.same ? [{ text: u.same }] : u.families.length ? [] : [{ text: "None." }], u.families);
    const n = rowsOf("names");
    add("names", "Services and names", "phobos-page names --fleet", n.length ? n.map(plain) : [{ text: "None." }]);
    const all = rowsOf("coverage"), np = all.filter((r) => r["ipso:probe"] === "none declared" && r["ipso:count"] === undefined), cov = all.filter((r) => !np.includes(r));
    const fam: Family[] = np.length ? [{ id: "no-probe", name: "No health probe declared", summary: `No health probe declared · ${np.length} unit${np.length === 1 ? "" : "s"}`, defaults: null, members: np.map((r) => ({ id: `no-probe-${r["schema:name"]}`, text: r["ipso:host"] ? `${r["schema:name"]} · on ${r["ipso:host"]}` : r["schema:name"], src: srcOf(r, now) })) }] : [];
    add("coverage", "Coverage", "phobos-page coverage", cov.length || fam.length ? cov.map(plain) : [{ text: "Nothing: every unit declares a probe." }], fam);
  }
  // a section whose read failed says why (the section's ipso:note), first
  for (const s of sections) { const note = sectionOf(t, s.id)?.["ipso:note"]; if (note) s.lines.unshift({ text: String(note) }); }
  return { kind, title: page["schema:name"], renderedAt: now, staleAfter: page["ipso:staleAfter"], sections };
}

// ---- the CLI's text: the lines the page shows with its families closed; `open` names the families whose members follow ----
export const lineText = (l: Line) => (l.link ? `${l.text} · ${l.link.text}` : l.text);
export function text(v: View, only?: string, open: (f: Family) => boolean = () => false): string[] {
  const out: string[] = [];
  if (!only) out.push(v.title, `Rendered ${v.renderedAt}; stale after ${v.staleAfter}.`);
  for (const s of v.sections.filter((x) => !only || x.id === only)) {
    out.push(s.name, `Command: ${s.command}`, ...s.lines.map(lineText));
    for (const f of s.families) { out.push(f.summary); if (open(f)) { if (f.defaults) out.push(f.defaults); out.push(...f.members.map(lineText)); } }
  }
  return out;
}

// ---- HTML ----
export const esc = (x: unknown) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const lineHtml = (l: Line) => `<li${l.id ? ` id="${esc(l.id)}"` : ""}${l.state ? ` data-state="${esc(l.state)}"` : ""}>${esc(l.text)}${l.link ? ` · <a href="${esc(l.link.href)}">${esc(l.link.text)}</a>` : ""}</li>`;
const familyHtml = (f: Family) => `<h3 id="${esc(f.id)}">${esc(f.summary)}</h3>${f.defaults ? `<p>${esc(f.defaults)}</p>` : ""}<ul>${f.members.map(lineHtml).join("")}</ul>`;
const STYLE = `:root{color-scheme:light dark;--fg:#1b1b1f;--bg:#fff;--dim:#5a5a64;--line:#d6d6dc;font:16px/1.45 system-ui,sans-serif}@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--bg:#16161a;--dim:#a2a2ae;--line:#34343c}}`
  + `body{background:var(--bg);color:var(--fg);margin:0}main{max-width:46rem;margin:auto;padding:0 1rem 1rem}h1{font-size:1.4rem;margin:.6rem 0 .1rem}h2{font-size:1.1rem;margin:.9rem 0 .1rem}h3{font-size:1rem;margin:.7rem 0 .1rem;font-weight:600;border-top:1px solid var(--line);padding-top:.3rem}`
  + `.meta,.cmd{color:var(--dim);font-size:.9em;margin:.1rem 0}ul{margin:.2rem 0;padding-left:1.1rem}`;
export const FLEET_INTRO = "This page shows the fleet's units, their service names and probe coverage. It does not show seats, stints or goals yet.";
export function html(t: Tree, _now?: string): string {
  const v = viewOf(t);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(v.title)}</title>
<link rel="alternate" type="application/ld+json" href="index.jsonld">
<style>${STYLE}</style>
</head><body><main>
<h1>${esc(v.title)}</h1>
<p class="meta">Rendered <time datetime="${esc(v.renderedAt)}">${esc(v.renderedAt)}</time>; stale after <time datetime="${esc(v.staleAfter)}">${esc(v.staleAfter)}</time>.</p>
${v.kind === "fleet" ? `<p class="meta">${esc(FLEET_INTRO)}</p>\n` : ""}${v.sections.map((s) => `<section aria-labelledby="h-${esc(s.id)}" id="${esc(s.id)}"><h2 id="h-${esc(s.id)}">${esc(s.name)}</h2><p class="cmd">Command: <code>${esc(s.command)}</code></p>`
    + `${s.lines.length ? `<ul>${s.lines.map(lineHtml).join("")}</ul>` : ""}${s.families.map(familyHtml).join("")}</section>`).join("\n")}
</main></body></html>
`;
}
