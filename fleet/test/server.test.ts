// bun test fleet/test: the fleet page host on a golden tree (the projector's own output, vendored from bdelanghe/home). Run: cd fleet && bun test
// Checks: fresh tree renders with its observedAt and no notice; a stale tree and a missing tree each show "Last seen" above content (never a blank
// or error page); PUT /tree needs the owner login (empty OWNER_LOGIN refuses all), the size cap, JSON and the schema, and replaces the tree atomically;
// /healthz says ok with the age; the vendored files match vendor/VENDORED.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, handler, page } from "../server.ts";

const here = import.meta.dir;
const goldenRaw = readFileSync(join(here, "fleet-tree.golden.jsonld"), "utf8");
const golden = JSON.parse(goldenRaw);
const OBSERVED = "2026-11-28T18:01:00.000Z";
const at = (s: number) => Date.parse(OBSERVED) + s * 1000;
const fresh = () => mkdtempSync(join(tmpdir(), "fleet-state-"));
const mk = (state: string, o: { owner?: string; now?: number; max?: number } = {}) =>
  handler({ ...config({ STATE: state, OWNER_LOGIN: o.owner ?? "owner@github", MAX_BYTES: String(o.max ?? 2097152) }, () => o.now ?? at(60)) });
const put = (body: string, login: string | null = "owner@github") => new Request("http://x/tree", { method: "PUT", body, headers: login ? { "tailscale-user-login": login } : {} });

test("a fresh tree renders with its observedAt and no notice", () => {
  const h = page(golden, at(60), 600);
  expect(h).toContain(`<time datetime="${OBSERVED}">`);
  expect(h).toContain("<title>Fleet</title>");
  expect(h).not.toContain("Last seen");
});

test("a stale tree shows 'Last seen <time>' above the last good content", () => {
  const h = page(golden, at(601), 600);
  expect(h).toContain(`Last seen <time datetime="${OBSERVED}">${OBSERVED}</time>`);
  expect(h.indexOf("Last seen")).toBeLessThan(h.indexOf("<h2"));
  expect(h).toContain("changeling");
  expect(page(golden, at(600), 600)).not.toContain("Last seen");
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

test("the vendored files are the ones vendor/VENDORED names (re-vendor with fleet/vendor.sh)", () => {
  const rows = readFileSync(join(here, "../vendor/VENDORED"), "utf8").trim().split("\n").slice(1).map((l) => l.split(" "));
  expect(rows.length).toBe(4);
  for (const [f, sha] of rows) expect(execFileSync("git", ["hash-object", join(here, "..", f!)]).toString().trim()).toBe(sha!);
});
