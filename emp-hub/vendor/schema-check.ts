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
    if (s.maxLength !== undefined && v.length > s.maxLength) e.push(`${path}: longer than ${s.maxLength}`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) e.push(`${path}: does not match ${s.pattern}`);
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
export const empHubProblems = (schema: any, payload: unknown): string[] => validate(schema, schema, payload);
