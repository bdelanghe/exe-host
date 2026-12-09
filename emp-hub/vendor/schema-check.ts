// A small JSON Schema subset checker for emp-hub.schema.json: type (one name or a list; integer and null included), enum, required, properties,
// additionalProperties false, items, minItems, maxItems, minLength, maxLength, minimum, pattern, local $ref. exe-host's emp-hub/vendor/ holds a byte copy (home is private, so
// the image build cannot fetch it); emp-hub/vendor.sh refreshes it. Returns the problems; [] means the value conforms.
export const validate = (root: any, s: any, v: any, path = "$"): string[] => {
  if (s.$ref) return validate(root, s.$ref.split("/").slice(1).reduce((a: any, k: string) => a[k], root), v, path);
  if (s.enum && !s.enum.includes(v)) return [`${path}: ${JSON.stringify(v)} not in enum`];
  const t = v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" && Number.isInteger(v) ? "integer" : typeof v;
  if (s.type) {
    const want: string[] = Array.isArray(s.type) ? s.type : [s.type];
    if (!want.some((w) => w === t || (w === "number" && t === "integer"))) return [`${path}: expected ${want.join("|")}, got ${t}`];
  }
  const e: string[] = [];
  if (t === "string") {
    if (s.minLength && v.length < s.minLength) e.push(`${path}: shorter than ${s.minLength}`);
    const tooLong = s.maxLength !== undefined && v.length > s.maxLength;
    if (tooLong) e.push(`${path}: longer than ${s.maxLength}`);
    // a string already over its length bound is not matched against the pattern: one long value must not cost a regex's worst case
    if (s.pattern && !tooLong && !new RegExp(s.pattern).test(v)) e.push(`${path}: does not match ${s.pattern}`);
  }
  if ((t === "integer" || t === "number") && s.minimum !== undefined && v < s.minimum) e.push(`${path}: below ${s.minimum}`);
  if (t === "array") {
    if (s.minItems && v.length < s.minItems) e.push(`${path}: fewer than ${s.minItems} items`);
    if (s.maxItems !== undefined && v.length > s.maxItems) e.push(`${path}: more than ${s.maxItems} items`);
    if (s.items) v.forEach((x: any, i: number) => e.push(...validate(root, s.items, x, `${path}[${i}]`)));
  }
  if (t === "object") {
    for (const r of s.required ?? []) if (!(r in v)) e.push(`${path}: missing ${r}`);
    for (const [k, x] of Object.entries(v)) {
      if (s.properties?.[k]) e.push(...validate(root, s.properties[k], x, `${path}.${k}`));
      else if (s.additionalProperties === false) e.push(`${path}: unexpected ${k}`);
    }
  }
  return e;
};
// What the schema subset cannot say: each repo's status is the first of its reasons, blocked is in reasons exactly when blockedBy is a non-empty string, an
// unreadable repository is never also clean or no-wip, and the pulse's tallies count exactly its activities (below).
const consistency = (p: any): string[] => {
  const e: string[] = [];
  (Array.isArray(p?.repos) ? p.repos : []).forEach((r: any, i: number) => {
    const at = `$.repos[${i}]`, rs: unknown[] = Array.isArray(r?.reasons) ? r.reasons : [];
    if (rs.length && r.status !== rs[0]) e.push(`${at}: status ${r.status} is not the first reason ${rs[0]}`);
    const has = typeof r?.blockedBy === "string" && r.blockedBy.length > 0;
    if (has !== rs.includes("blocked")) e.push(`${at}: blocked is in reasons exactly when blockedBy is a non-empty string`);
    if (r?.status === "blocked" && !has) e.push(`${at}: status blocked needs a non-empty blockedBy`);
    if (rs.includes("unreadable") && (rs.includes("clean") || rs.includes("no-wip"))) e.push(`${at}: an unreadable repository is neither clean nor no-wip`);
  });
  // the pulse: ids unique, newest first, and each tally counts exactly the activities sent (so a drill-in's count is what its screen holds); an
  // unavailable pulse lists nothing
  const pu = p?.pulse;
  if (pu && typeof pu === "object" && Array.isArray(pu.activities)) {
    const acts: any[] = pu.activities;
    if (pu.status === "unavailable" && (acts.length || [pu.byKind, pu.byRepository, pu.byPerson].some((t) => Array.isArray(t) && t.length))) e.push("$.pulse: an unavailable pulse lists nothing");
    if (new Set(acts.map((a) => a?.id)).size !== acts.length) e.push("$.pulse.activities: an id repeats");
    for (let i = 1; i < acts.length; i++) if (Date.parse(acts[i]?.time) > Date.parse(acts[i - 1]?.time)) { e.push(`$.pulse.activities[${i}]: not newest first`); break; }
    for (const [k, f] of [["byKind", "kind"], ["byRepository", "repository"], ["byPerson", "actor"]] as const) {
      const want = new Map<string, number>();
      for (const a of acts) want.set(String(a?.[f]), (want.get(String(a?.[f])) ?? 0) + 1);
      const got: any[] = Array.isArray(pu[k]) ? pu[k] : [];
      const same = got.length === want.size && got.every((t) => want.get(t?.key) === t?.count);
      if (!same) e.push(`$.pulse.${k}: does not count exactly the activities sent`);
    }
  }
  return e;
};
export const empHubProblems = (schema: any, payload: unknown): string[] => { const e = validate(schema, schema, payload); return e.length ? e : consistency(payload); };
