import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { Lockfile } from "../src/domain/lockfile.ts";
import { openRegistry } from "../src/registry/registry.ts";
import { resolveSkills } from "../src/registry/resolve.ts";
import { manifest } from "./fixtures.ts";
import { skillMd, tempDir, TestRegistry } from "./git-fixtures.ts";

async function setup() {
  const reg = await TestRegistry.create({ alpha: skillMd("alpha"), beta: skillMd("beta") });
  const root = await tempDir();
  const spec = `git:${reg.path}`;
  const open = () => openRegistry(spec, { cacheDir: join(root, "c"), dataDir: join(root, "d") });
  const m = (skills: Record<string, string>) => manifest({ registry: spec, skills });
  const lock = (pins: Lockfile["skills"]): Lockfile => ({
    lockfileVersion: 1, claudeCode: "x", registry: spec, skills: pins, plugins: {}, connectors: {},
  });
  return { reg, open, m, lock, spec };
}

test("no skills: nothing to resolve, and the registry isn't opened", async () => {
  const r = await resolveSkills(manifest(), undefined, () => Promise.reject(new Error("opened")));
  assert.deepEqual(r.pins, {});
  assert.deepEqual(r.errors, []);
});

test("latest pins the current head and the skill's tree", async () => {
  const { reg, open, m } = await setup();
  const r = await resolveSkills(m({ alpha: "latest" }), undefined, open);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.pins, { alpha: { spec: "latest", commit: reg.head(), tree: reg.tree("alpha") } });
  assert.deepEqual(r.changes, [`added alpha (${reg.head().slice(0, 7)})`]);
});

test("an existing pin stays put when the registry moves on, until update", async () => {
  const { reg, open, m, lock } = await setup();
  const old = { spec: "latest", commit: reg.head(), tree: reg.tree("alpha") };
  await reg.commit({ "skills/alpha/SKILL.md": skillMd("alpha", "v2") });

  const kept = await resolveSkills(m({ alpha: "latest" }), lock({ alpha: old }), open);
  assert.deepEqual(kept.pins["alpha"], old);
  assert.deepEqual(kept.changes, []);

  const updated = await resolveSkills(m({ alpha: "latest" }), lock({ alpha: old }), open, { update: ["alpha"] });
  assert.equal(updated.pins["alpha"]?.commit, reg.head());
  assert.equal(updated.pins["alpha"]?.tree, reg.tree("alpha"));
  assert.match(updated.changes[0] ?? "", /^updated alpha /);
});

test("update keeps the old pin when only other skills changed", async () => {
  const { reg, open, m, lock } = await setup();
  const old = { spec: "latest", commit: reg.head(), tree: reg.tree("alpha") };
  await reg.commit({ "skills/beta/SKILL.md": skillMd("beta", "v2") });
  const r = await resolveSkills(m({ alpha: "latest" }), lock({ alpha: old }), open, { update: ["alpha"] });
  assert.deepEqual(r.pins["alpha"], old);
  assert.deepEqual(r.changes, []);
});

test("a tag or commit pins that version; changing the spec re-resolves", async () => {
  const { reg, open, m, lock } = await setup();
  const v1 = reg.head();
  reg.tag("v1");
  await reg.commit({ "skills/alpha/SKILL.md": skillMd("alpha", "v2") });

  const byTag = await resolveSkills(m({ alpha: "v1" }), undefined, open);
  assert.equal(byTag.pins["alpha"]?.commit, v1);
  const byCommit = await resolveSkills(m({ alpha: v1.slice(0, 10) }), undefined, open);
  assert.equal(byCommit.pins["alpha"]?.commit, v1);

  const latest = { spec: "latest", commit: reg.head(), tree: reg.tree("alpha") };
  const switched = await resolveSkills(m({ alpha: "v1" }), lock({ alpha: latest }), open);
  assert.equal(switched.pins["alpha"]?.commit, v1);
});

test("frozen uses the lockfile and refuses anything it doesn't cover", async () => {
  const { reg, open, m, lock } = await setup();
  const pin = { spec: "latest", commit: reg.head(), tree: reg.tree("alpha") };
  const ok = await resolveSkills(m({ alpha: "latest" }), lock({ alpha: pin }), open, { frozen: true });
  assert.deepEqual(ok.errors, []);
  const bad = await resolveSkills(m({ alpha: "latest", beta: "latest" }), lock({ alpha: pin }), open, { frozen: true });
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0] ?? "", /^beta: not pinned/);
});

test("a different registry in the lockfile means re-resolving", async () => {
  const { reg, open, m } = await setup();
  const pin = { spec: "latest", commit: "0".repeat(40), tree: "0".repeat(40) };
  const other: Lockfile = { lockfileVersion: 1, claudeCode: "x", registry: "local", skills: { alpha: pin }, plugins: {}, connectors: {} };
  const r = await resolveSkills(m({ alpha: "latest" }), other, open);
  assert.equal(r.pins["alpha"]?.commit, reg.head());
});

test("errors: unknown skill, unknown version, pinned commit that's gone; removals are reported", async () => {
  const { reg, open, m, lock } = await setup();
  const r = await resolveSkills(m({ ghost: "latest", alpha: "v9" }), undefined, open);
  assert.deepEqual(r.errors.sort(), [
    `alpha: registry git:${reg.path} has no version "v9"`,
    `ghost: registry git:${reg.path} has no skills/ghost/ at ${reg.head().slice(0, 7)}`,
  ]);
  const gone = { spec: "latest", commit: "1".repeat(40), tree: "1".repeat(40) };
  const r2 = await resolveSkills(m({ alpha: "latest" }), lock({ alpha: gone, beta: gone }), open);
  assert.match(r2.errors[0] ?? "", /^alpha: pinned commit 1111111 isn't in registry/);
  assert.deepEqual(r2.changes, ["removed beta"]);
});
