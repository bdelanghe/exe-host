// A small JSON Schema subset (type, enum, required, properties, additionalProperties false, items, minItems, minLength, pattern, oneOf, local $ref),
// the same subset tests/fleet-map-page.test.ts uses, with a `fleetPage` helper for the pushed fleet tree: the @graph holds exactly one node typed
// ipso:FleetPage and it must satisfy #/$defs/page. Returns the list of problems; [] means it conforms.
export const validate = (root: any, s: any, v: any, path = "$"): string[] => {
  if (s.$ref) return validate(root, s.$ref.split("/").slice(1).reduce((a: any, k: string) => a[k], root), v, path);
  if (s.oneOf) return s.oneOf.some((x: any) => validate(root, x, v, path).length === 0) ? [] : [`${path}: matches no oneOf branch`];
  if (s.enum && !s.enum.includes(v)) return [`${path}: ${JSON.stringify(v)} not in enum`];
  const t = v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
  if (s.type && s.type !== t) return [`${path}: expected ${s.type}, got ${t}`];
  const e: string[] = [];
  if (t === "string") {
    if (s.minLength && v.length < s.minLength) e.push(`${path}: shorter than ${s.minLength}`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) e.push(`${path}: does not match ${s.pattern}`);
  }
  if (t === "array") {
    if (s.minItems && v.length < s.minItems) e.push(`${path}: fewer than ${s.minItems} items`);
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
export const fleetTreeProblems = (schema: any, tree: any): string[] => {
  const e = validate(schema, schema, tree);
  if (e.length) return e;
  const pages = tree["@graph"].filter((n: any) => Array.isArray(n["@type"]) && n["@type"].includes("ipso:FleetPage"));
  if (pages.length !== 1) return [`$["@graph"]: ${pages.length} nodes typed ipso:FleetPage, want 1`];
  return validate(schema, schema.$defs.page, pages[0], `$["@graph"][page]`);
};
