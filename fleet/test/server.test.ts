// bun test fleet/test: the fleet page host on a golden tree (the projector's own output, vendored from bdelanghe/home). Run: cd fleet && bun test
// Checks: fresh tree renders with its observedAt and no notice; a stale tree and a missing tree each show "Last seen" above content (never a blank
// or error page); PUT /tree needs the owner login (empty OWNER_LOGIN refuses all), the size cap, JSON and the schema, and replaces the tree atomically;
// /healthz says ok with the age; the vendored files match vendor/VENDORED.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, handler, page } from "../server.ts";

const here = import.meta.dir;
const goldenRaw = readFileSync(join(here, "fleet-tree.golden.jsonld"), "utf8");
const golden = JSON.parse(goldenRaw);
// the golden is vendored, so it is in whichever label home used when it was vendored (ipso, or ipsov after home's rename); the tests below name it through GL
const GL: "ipso" | "ipsov" = "ipsov" in golden["@context"] ? "ipsov" : "ipso";
const OBSERVED = "2026-11-28T18:01:00.000Z";
const at = (s: number) => Date.parse(OBSERVED) + s * 1000;
const fresh = () => mkdtempSync(join(tmpdir(), "fleet-state-"));
const mk = (state: string, o: { owner?: string; now?: number; max?: number } = {}) =>
  handler({ ...config({ STATE: state, OWNER_LOGIN: o.owner ?? "owner@github", MAX_BYTES: String(o.max ?? 2097152) }, () => o.now ?? at(60)) });
const put = (body: string, login: string | null = "owner@github") => new Request("http://x/tree", { method: "PUT", body, headers: login ? { "tailscale-user-login": login } : {} });

test("a fresh tree renders with its observedAt and no notice", () => {
  const h = page(golden, at(60), 900);
  expect(h).toContain(`<time datetime="${OBSERVED}">`);
  expect(h).toContain("<title>Fleet</title>");
  expect(h).not.toContain("Last seen");
});

test("a tree past its own ipso:staleAfter (observedAt + 900 s here) shows 'Last seen <time>' above the last good content", () => {
  const h = page(golden, at(901), 600);
  expect(h).toContain(`Last seen <time datetime="${OBSERVED}">${OBSERVED}</time>`);
  expect(h.indexOf("Last seen")).toBeLessThan(h.indexOf("<h2"));
  expect(h).toContain("changeling");
  // the tree's own staleAfter wins over the configured default
  expect(page(golden, at(900), 600)).not.toContain("Last seen");
  // a tree with no ipso:staleAfter falls back to observedAt + the configured seconds (900 by default)
  const bare = JSON.parse(goldenRaw); delete bare["@graph"][0][`${GL}:staleAfter`];
  expect(page(bare, at(899), 900)).not.toContain("Last seen");
  expect(page(bare, at(901), 900)).toContain("Last seen");
});

test("a missing or unreadable tree shows 'Last seen: never', not a blank page", async () => {
  const h = page(null, at(0), 600);
  expect(h).toContain("Last seen: never");
  expect(h).toContain("<h1>Fleet</h1>");
  const r = await mk(fresh())(new Request("http://x/"));
  expect(r.status).toBe(200);
  expect(await r.text()).toContain("Last seen: never");
});

test("PUT /tree: owner only, empty OWNER_LOGIN refuses all, no header refused", async () => {
  const s = fresh();
  expect((await mk(s)(put(goldenRaw))).status).toBe(200);
  expect((await mk(s)(put(goldenRaw, "someone@github"))).status).toBe(403);
  expect((await mk(s)(put(goldenRaw, null))).status).toBe(403);
  const closed = handler({ ...config({ STATE: s, OWNER_LOGIN: "" }, () => at(60)) });
  expect((await closed(put(goldenRaw, ""))).status).toBe(403);
  expect((await closed(put(goldenRaw))).status).toBe(403);
  expect((await mk(s)(new Request("http://x/tree", { method: "POST", body: "x", headers: { "tailscale-user-login": "owner@github" } }))).status).toBe(405);
});

test("PUT /tree: over the cap is 413, non-JSON 400, a schema failure 422 and none of them replaces the stored tree", async () => {
  const s = fresh();
  expect((await mk(s)(put(goldenRaw))).status).toBe(200);
  expect((await mk(s, { max: 100 })(put(goldenRaw))).status).toBe(413);
  expect((await mk(s)(put("{nope"))).status).toBe(400);
  const bad = JSON.parse(goldenRaw); delete bad["@graph"][0]["schema:dateModified"];
  const r = await mk(s)(put(JSON.stringify(bad)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("schema:dateModified");
  expect(JSON.parse(readFileSync(join(s, "tree.json"), "utf8"))).toEqual(golden);
  expect(readdirSync(s)).toEqual(["tree.json"]);
});

test("GET / serves the stored tree; /healthz says ok with its age, or that there is no tree", async () => {
  const s = fresh();
  expect(await (await mk(s)(new Request("http://x/healthz"))).text()).toBe("ok no tree yet\n");
  await mk(s)(put(goldenRaw));
  const h = await (await mk(s, { now: at(90) })(new Request("http://x/"))).text();
  expect(h).toContain(`<time datetime="${OBSERVED}">`);
  expect(await (await mk(s, { now: at(90) })(new Request("http://x/healthz"))).text()).toBe(`ok observed ${OBSERVED} age 90s\n`);
  expect((await mk(s)(new Request("http://x/nope"))).status).toBe(404);
});

test("GET /sitemap.xml is a urlset of the served pages, absolute https from the Host, as application/xml", async () => {
  const r = await mk(fresh())(new Request("http://x/sitemap.xml", { headers: { host: "fleet.example.ts.net" } }));
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("application/xml");
  const body = await r.text();
  expect(body).toStartWith(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`);
  expect(body).toContain("<url><loc>https://fleet.example.ts.net/</loc></url>");
  expect(body.match(/<loc>/g)).toHaveLength(1);
});

test("GET /index.jsonld is the stored tree exactly as pushed, as application/ld+json; 404 before the first push", async () => {
  const s = fresh();
  expect((await mk(s)(new Request("http://x/index.jsonld"))).status).toBe(404);
  await mk(s)(put(goldenRaw));
  const r = await mk(s)(new Request("http://x/index.jsonld"));
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("application/ld+json");
  expect(await r.text()).toBe(goldenRaw);
  // the page names it as its alternate
  expect(await (await mk(s)(new Request("http://x/"))).text()).toContain(`<link rel="alternate" type="application/ld+json" href="index.jsonld">`);
});

test("WebMCP: the page carries its sections as data and loads /webmcp.js, which registers one read-only tool per section named after its command", async () => {
  const s = fresh();
  await mk(s)(put(goldenRaw));
  const h = await (await mk(s, { now: at(60) })(new Request("http://x/"))).text();
  expect(h).toContain(`<script src="/webmcp.js"></script>`);
  const block = h.match(/<script type="application\/json" id="webmcp-data">([^<]*)<\/script>/)![1]!;
  const data = JSON.parse(block);
  expect(data.tools.length).toBeGreaterThan(0);
  expect(data.tools.length).toBe(data.view.sections.length);
  for (const t of data.tools) expect(t.name).toMatch(/^phobos_page_[A-Za-z0-9_]+$/);
  // nothing of a line's source record reaches the browser
  expect(block).not.toContain("prov:wasDerivedFrom");
  expect(block).not.toContain('"record"');
  // no inline script: the only executable script is the same-origin file
  expect([...h.matchAll(/<script(?![^>]*type="application\/json")[^>]*>/g)].map((m) => m[0])).toEqual([`<script src="/webmcp.js">`]);
  const js = await mk(s)(new Request("http://x/webmcp.js"));
  expect(js.headers.get("content-type")).toContain("text/javascript");
  const src = await js.text();
  expect(src).toContain("modelContext");
  // run the script against a fake document: it registers every tool, each answers with its section's lines, and a family filter narrows
  const registered: any[] = [];
  const doc = { getElementById: (id: string) => (id === "webmcp-data" ? { textContent: block } : null), modelContext: { registerTool: (t: any) => { registered.push(t); } } };
  new Function("document", src)(doc);
  expect(registered.map((t) => t.name)).toEqual(data.tools.map((t: any) => t.name));
  for (const t of registered) {
    expect(t.annotations.readOnlyHint).toBe(true);
    const out = t.execute({});
    expect(out.page).toBe("Fleet");
    expect(out.lines).toEqual(data.view.sections.find((x: any) => x.command && t.name === x.command.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "")).lines);
  }
  const withFam = registered.find((t) => t.inputSchema.properties.family);
  if (withFam) {
    const all = withFam.execute({});
    const one = all.families[0].name;
    expect(withFam.execute({ family: one }).families.map((f: any) => f.name)).toEqual([one]);
  }
  // no modelContext: the script does nothing
  expect(() => new Function("document", src)({ getElementById: () => ({ textContent: block }) })).not.toThrow();
});

test("GET /events is an event stream: a tree event at once, then one when a PUT stores a tree", async () => {
  const s = fresh(), h = mk(s), ac = new AbortController();
  const r = await h(new Request("http://x/events", { signal: ac.signal }));
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("text/event-stream");
  const reader = r.body!.getReader(), dec = new TextDecoder();
  const next = async () => dec.decode((await reader.read()).value);
  expect(await next()).toBe(`event: tree\ndata: {"observedAt":null}\n\n`);
  expect((await h(put(goldenRaw))).status).toBe(200);
  expect(await next()).toBe(`event: tree\ndata: {"observedAt":"${OBSERVED}"}\n\n`);
  // a refused write announces nothing; a reader that goes away is dropped
  expect((await h(put("{}"))).status).toBe(422);
  await reader.cancel();
  const { openStreams } = await import("../server.ts");
  expect(openStreams()).toBe(0);
  // a new stream starts from the stored tree
  const r2 = await h(new Request("http://x/events"));
  const rd2 = r2.body!.getReader();
  expect(dec.decode((await rd2.read()).value)).toBe(`event: tree\ndata: {"observedAt":"${OBSERVED}"}\n\n`);
  await rd2.cancel();
});

test("the vendored files are the ones vendor/VENDORED names (re-vendor with fleet/vendor.sh)", () => {
  const rows = readFileSync(join(here, "../vendor/VENDORED"), "utf8").trim().split("\n").slice(1).map((l) => l.split(" "));
  expect(rows.length).toBe(4);
  for (const [f, sha] of rows) expect(execFileSync("git", ["hash-object", join(here, "..", f!)]).toString().trim()).toBe(sha!);
});

// inputs that pass the schema but a renderer may choke on. The vendored renderer finds the page node by type and decodes ids safely, so those two render;
// a row with no prov:wasDerivedFrom and a section whose ipso:row is not an array still throw, and those must be a 422 on PUT and a notice (200) on GET.
const mutate = (f: (t: any) => void) => { const t = JSON.parse(goldenRaw); f(t); return JSON.stringify(t); };
const row0 = (t: any) => t["@graph"][0]["schema:hasPart"][0][`${GL}:row`][0];
const throwing: [string, string][] = [
  ["a row with no prov:wasDerivedFrom", mutate((t) => { delete row0(t)["prov:wasDerivedFrom"]; })],
  ["a section whose row list is not an array", mutate((t) => { t["@graph"][0]["schema:hasPart"][0][`${GL}:row`] = 5; })],
];
const rendering: [string, string][] = [
  ["the FleetPage node not first in @graph", mutate((t) => { t["@graph"].reverse(); })],
  ["a bad percent-escape in a record id", mutate((t) => { row0(t)["prov:wasDerivedFrom"]["@id"] = "facto:fleet%2"; })],
];

for (const [name, body] of throwing) {
  test(`PUT: ${name} passes the schema, cannot render, is a 422 and leaves the stored tree alone`, async () => {
    const s = fresh();
    expect((await mk(s)(put(goldenRaw))).status).toBe(200);
    const r = await mk(s)(put(body));
    expect(r.status).toBe(422);
    expect(await r.text()).toContain("cannot be rendered");
    expect(JSON.parse(readFileSync(join(s, "tree.json"), "utf8"))).toEqual(golden);
  });
  test(`GET: a stored tree with ${name} serves the Last seen notice page with 200, not an error`, async () => {
    const s = fresh();
    writeFileSync(join(s, "tree.json"), body);
    const r = await mk(s)(new Request("http://x/"));
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain("Last seen");
    expect(h).toContain(OBSERVED);
    expect(h).toContain("<h1>Fleet</h1>");
  });
}
for (const [name, body] of rendering) {
  test(`PUT and GET: ${name} renders, is stored and is served`, async () => {
    const s = fresh();
    expect((await mk(s)(put(body))).status).toBe(200);
    const r = await mk(s)(new Request("http://x/"));
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("changeling");
  });
}

test("every response carries the Content-Security-Policy; a refused write logs the login seen, stripped and cut to 80 characters", async () => {
  const s = fresh(), lines: string[] = [], orig = console.log;
  console.log = (x: string) => { lines.push(String(x)); };
  try {
    for (const req of [new Request("http://x/healthz"), new Request("http://x/nope"), put(goldenRaw), new Request("http://x/index.jsonld"), new Request("http://x/webmcp.js")]) {
      expect((await mk(s)(req)).headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    }
    // the page alone may load a script, and only its own (/webmcp.js)
    expect((await mk(s)(new Request("http://x/"))).headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; script-src 'self'");
    const r = await mk(s)(put(goldenRaw, "evil\u0007" + "x".repeat(200)));
    expect(r.status).toBe(403);
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  } finally { console.log = orig; }
  expect(lines).toHaveLength(1);
  const login = lines[0].split("Tailscale-User-Login: ")[1];
  expect(login).toBe("evil" + "x".repeat(76));
});

test("the rendered page links only to http(s) or in-page targets", async () => {
  const s = fresh();
  const body = mutate((t) => { const n = t["@graph"][0]["schema:hasPart"].find((x: any) => x["schema:identifier"] === "names")[`${GL}:row`]; n[0]["schema:url"] = "javascript:alert(1)"; });
  expect((await mk(s)(put(body))).status).toBe(200);
  const h = await (await mk(s)(new Request("http://x/"))).text();
  expect(h).not.toContain("javascript:");
  for (const m of h.matchAll(/<a href="([^"]+)"/g)) expect(m[1]).toMatch(/^(https?:\/\/|#)/);
});

// ---- both spellings of the vocabulary label (home renamed ipso -> ipsov; same IRI). The golden is vendored, so it carries whichever label the vendored code
// reads; each test rewrites it into BOTH spellings from its raw text (not through server.ts's relabel) and feeds both. Run: cd fleet && bun test
import { relabel, vendoredLabel, VENDOR_LABEL } from "../server.ts";
const spell = (raw: string, label: "ipso" | "ipsov") => raw.replace(/"ipsov?(?=[:"])/g, `"${label}`);
const LABELS = ["ipso", "ipsov"] as const;

test("the golden really is in one spelling, and spell() makes the other (the test's own premise)", () => {
  expect(spell(goldenRaw, "ipso")).toContain('"ipso:staleAfter"');
  expect(spell(goldenRaw, "ipso")).not.toContain("ipsov");
  expect(spell(goldenRaw, "ipsov")).toContain('"ipsov:staleAfter"');
  expect(spell(goldenRaw, "ipsov")).toContain('"ipsov": "https://ipso.bounded.tools/vocab#"');
  expect(spell(goldenRaw, "ipsov")).not.toContain('"ipso:');
});

for (const label of LABELS) {
  const raw = spell(goldenRaw, label), tree = JSON.parse(raw);
  test(`${label}: a tree pushed with this label is accepted, stored exactly as pushed, rendered and served`, async () => {
    const s = fresh();
    expect((await mk(s)(put(raw))).status).toBe(200);
    expect(readFileSync(join(s, "tree.json"), "utf8")).toBe(raw);
    const h = await (await mk(s, { now: at(90) })(new Request("http://x/"))).text();
    expect(h).toContain(`<time datetime="${OBSERVED}">`);
    expect(h).toContain("changeling");
    expect(h).not.toContain("Last seen");
    expect(await (await mk(s, { now: at(90) })(new Request("http://x/healthz"))).text()).toBe(`ok observed ${OBSERVED} age 90s\n`);
  });
  test(`${label}: the tree's own staleAfter decides staleness, and a tree without one falls back to observedAt + the configured seconds`, () => {
    expect(page(tree, at(900), 600)).not.toContain("Last seen");
    expect(page(tree, at(901), 600)).toContain(`Last seen <time datetime="${OBSERVED}">`);
    const bare = JSON.parse(raw); delete bare["@graph"][0][`${label}:staleAfter`];
    expect(page(bare, at(599), 600)).not.toContain("Last seen");
    expect(page(bare, at(601), 600)).toContain("Last seen");
  });
  test(`${label}: a page node without its staleAfter is a 422 (the check reads this spelling, it does not skip it)`, async () => {
    const bad = JSON.parse(raw); delete bad["@graph"][0][`${label}:staleAfter`];
    expect((await mk(fresh())(put(JSON.stringify(bad)))).status).toBe(422);
  });
}

test("both spellings render the very same page", () => {
  expect(page(JSON.parse(spell(goldenRaw, "ipso")), at(60), 900)).toBe(page(JSON.parse(spell(goldenRaw, "ipsov")), at(60), 900));
});

test("a stored tree from before the rename is served, and a later push in the new spelling replaces it (the window where data and code disagree)", async () => {
  const s = fresh();
  writeFileSync(join(s, "tree.json"), spell(goldenRaw, "ipso"));
  expect(await (await mk(s)(new Request("http://x/"))).text()).toContain("changeling");
  const next = spell(goldenRaw, "ipsov");
  expect((await mk(s)(put(next))).status).toBe(200);
  expect(readFileSync(join(s, "tree.json"), "utf8")).toBe(next);
  expect(await (await mk(s)(new Request("http://x/"))).text()).toContain("changeling");
});

// the golden's rows all have state "unknown", which the page hides; a row set to "down" shows as "health down", so a row read in the wrong spelling would be seen
test("a tree that mixes the two spellings (page node in one, a row in the other) renders, and the row's state in the other spelling reaches the page", async () => {
  const t = JSON.parse(spell(goldenRaw, "ipsov"));
  const row = t["@graph"][0]["schema:hasPart"][0]["ipsov:row"][0];
  delete row["ipsov:state"]; row["ipso:state"] = "down";
  const s = fresh();
  expect((await mk(s)(put(JSON.stringify(t)))).status).toBe(200);
  const h = await (await mk(s)(new Request("http://x/"))).text();
  expect(h).toContain("changeling");
  expect(h).toContain("health down");
  const control = JSON.parse(spell(goldenRaw, "ipsov")); expect(page(control, at(60), 900)).not.toContain("health down");
});

// the new label side, written out literally in ipsov: (not through GL or spell())
test("ipsov literal: a tree written in ipsov: is accepted, its row state shows, its own staleAfter decides staleness, and a missing one is a 422", async () => {
  const t = JSON.parse(spell(goldenRaw, "ipsov"));
  expect(t["@context"]["ipsov"]).toBe("https://ipso.bounded.tools/vocab#");
  expect(t["@graph"][0]["@type"]).toContain("ipsov:FleetPage");
  t["@graph"][0]["schema:hasPart"][0]["ipsov:row"][0]["ipsov:state"] = "down";
  const s = fresh();
  expect((await mk(s)(put(JSON.stringify(t)))).status).toBe(200);
  expect(await (await mk(s)(new Request("http://x/"))).text()).toContain("health down");
  expect(page(t, at(900), 600)).not.toContain("Last seen");
  expect(page(t, at(901), 600)).toContain("Last seen");
  delete t["@graph"][0]["ipsov:staleAfter"];
  const r = await mk(fresh())(put(JSON.stringify(t)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("staleAfter");
});

// the base rejected a tree whose page node lacks its own staleAfter; a __proto__ key must not be a way round that (relabel used to copy it into the prototype)
test("a __proto__ key smuggling staleAfter past the schema check is a 422 and leaves the stored tree alone; so is one deeper in", async () => {
  const t = JSON.parse(goldenRaw); delete t["@graph"][0][`${GL}:staleAfter`];
  const evil = JSON.stringify(t).replace('"schema:name":"Fleet"', `"schema:name":"Fleet","__proto__":{"${GL}:staleAfter":"not-an-instant"}`);
  expect(evil).toContain('"__proto__"');
  const s = fresh();
  expect((await mk(s)(put(goldenRaw))).status).toBe(200);
  const r = await mk(s)(put(evil));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("__proto__");
  const deep = JSON.stringify(golden).replace('"schema:name":"changeling"', '"schema:name":"changeling","__proto__":{"x":1}');
  expect(deep).toContain('"__proto__"');
  expect((await mk(s)(put(deep))).status).toBe(422);
  expect(JSON.parse(readFileSync(join(s, "tree.json"), "utf8"))).toEqual(golden);
});

test("relabel copies a __proto__ key as an own key and never alters a prototype", () => {
  const src = JSON.parse('{"__proto__":{"ipso:x":1},"ipso:y":2}');
  const out = relabel(src, "ipsov");
  expect(Object.getPrototypeOf(out)).toBe(Object.prototype); // a plain object, like the base's tree
  expect(Object.hasOwn(out, "__proto__")).toBe(true);
  expect(Object.keys(out).sort()).toEqual(["__proto__", "ipsov:y"]);
  expect(out["ipsov:x"]).toBeUndefined();
  expect(({} as any)["ipsov:x"]).toBeUndefined();
});

// objects where the renderer expects text: the base printed "[object Object]" (a null-prototype copy made it throw, so these were 422s). Same status and text as the base.
const objectInputs: [string, (t: any) => void][] = [
  ["a row whose schema:text is an object", (t) => { t["@graph"][0]["schema:hasPart"][1][`${GL}:row`][0]["schema:text"] = { "@value": "x" }; }],
  ["a row whose needs holds an object", (t) => { row0(t)[`${GL}:needs`] = [{ "@id": "facto:x" }]; }],
  ["a section whose note is an object", (t) => { t["@graph"][0]["schema:hasPart"][0][`${GL}:note`] = { "@value": "n" }; }],
];
for (const [name, f] of objectInputs) {
  test(`${name} is accepted (200), stored, and the page prints it as the base did ("[object Object]")`, async () => {
    const body = mutate(f), s = fresh();
    expect((await mk(s)(put(body))).status).toBe(200);
    const r = await mk(s)(new Request("http://x/"));
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain("[object Object]");
    expect(h).not.toContain("could not be rendered");
    expect(page(JSON.parse(body), at(60), 900)).toBe(h);
    // a tree of this shape stored in the other spelling is served the same
    const other = fresh(); writeFileSync(join(other, "tree.json"), spell(body, GL === "ipso" ? "ipsov" : "ipso"));
    expect(await (await mk(other)(new Request("http://x/"))).text()).toBe(h);
  });
}

// both spellings of one key: refused on PUT everywhere (one rule), and if one is stored anyway the vendored label wins in the check, the render and the staleness alike
test("a push carrying both spellings of one key is a 422; a stored one is read with the vendored label winning, for staleness as well", async () => {
  const other = GL === "ipso" ? "ipsov" : "ipso";
  const t = JSON.parse(goldenRaw); t["@graph"][0][`${other}:staleAfter`] = "2099-01-01T00:00:00Z";
  const s = fresh();
  const r = await mk(s)(put(JSON.stringify(t)));
  expect(r.status).toBe(422);
  expect(await r.text()).toContain("both");
  expect(readdirSync(s)).toEqual([]);
  // the context's two prefix definitions count as one key too
  const c = JSON.parse(goldenRaw); c["@context"][other] = "https://ipso.bounded.tools/vocab#";
  expect((await mk(fresh())(put(JSON.stringify(c)))).status).toBe(422);
  // stored by hand (an older host could have): the vendored label's own staleAfter decides, as the base would have
  expect(page(t, at(901), 600)).toContain("Last seen");
  const s2 = fresh(); writeFileSync(join(s2, "tree.json"), JSON.stringify(t));
  expect(await (await mk(s2, { now: at(901) })(new Request("http://x/"))).text()).toContain("Last seen");
});

test("a push nested deeper than the limit is a 422, not a stack overflow", async () => {
  const s = fresh();
  for (const body of ["[".repeat(20000) + "]".repeat(20000), '{"a":'.repeat(20000) + "1" + "}".repeat(20000)]) {
    const r = await mk(s)(put(body));
    expect(r.status).toBe(422);
    expect(await r.text()).toContain("nested deeper than 64");
  }
  expect(readdirSync(s)).toEqual([]);
  // the golden tree is nowhere near the limit
  expect((await mk(s)(put(goldenRaw))).status).toBe(200);
});

test("vendoredLabel reads the label the vendored schema requires, and the server targets it", () => {
  expect(vendoredLabel({ $defs: { page: { required: ["@id", "ipso:staleAfter"] } } })).toBe("ipso");
  expect(vendoredLabel({ $defs: { page: { required: ["@id", "ipsov:staleAfter"] } } })).toBe("ipsov");
  expect(vendoredLabel({})).toBe("ipso");
  const real = JSON.parse(readFileSync(join(here, "../vendor/fleet-tree.schema.json"), "utf8"));
  expect(VENDOR_LABEL).toBe(vendoredLabel(real));
  expect(JSON.stringify(real)).toContain(`"${VENDOR_LABEL}:staleAfter"`);
});

test("relabel rewrites names, @type values and the @context prefix, never text; is idempotent; an existing target key wins", () => {
  const src = { "@context": { ipso: "https://ipso.bounded.tools/vocab#", "ipso:staleAfter": { "@type": "xsd:dateTime" } },
    "@graph": [{ "@type": ["schema:WebPage", "ipso:FleetPage"], "ipso:row": [{ "@type": "ipso:Row", "schema:text": "ipso:state and ipsov:x stay", "ipso:state": "up" }] }] };
  const out = relabel(src, "ipsov");
  expect(out["@context"]).toEqual({ ipsov: "https://ipso.bounded.tools/vocab#", "ipsov:staleAfter": { "@type": "xsd:dateTime" } });
  expect(out["@graph"][0]["@type"]).toEqual(["schema:WebPage", "ipsov:FleetPage"]);
  expect(out["@graph"][0]["ipsov:row"][0]).toEqual({ "@type": "ipsov:Row", "schema:text": "ipso:state and ipsov:x stay", "ipsov:state": "up" });
  expect(relabel(out, "ipsov")).toEqual(out);
  expect(relabel(out, "ipso")).toEqual(src);
  expect(relabel({ "ipso:a": 1, "ipsov:a": 2 }, "ipsov")).toEqual({ "ipsov:a": 2 });
  expect(relabel({ "ipso:a": 1, "ipsov:a": 2 }, "ipso")).toEqual({ "ipso:a": 1 });
  expect(src["@graph"][0]["ipso:row"]).toBeDefined(); // the input is not mutated
  // a property that merely starts with the letters is not a label
  expect(relabel({ ipsology: 1, "ipsoX:y": 2 }, "ipsov")).toEqual({ ipsology: 1, "ipsoX:y": 2 });
});
