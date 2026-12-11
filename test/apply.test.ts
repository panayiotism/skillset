import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyToProject, mergeOwned, PATHS } from "../src/apply/apply.ts";
import { compile } from "../src/compile/compile.ts";
import { inventory, manifest } from "./fixtures.ts";

const project = () => mkdtemp(join(tmpdir(), "skillset-test-"));
const readJson = async (dir: string, p: string) => JSON.parse(await readFile(join(dir, p), "utf8"));
const output = (raw: object = {}) => compile({ manifest: manifest(raw), inventory: inventory(), projectSkills: [] });

test("mergeOwned replaces owned keys, removes undefined ones and keeps the rest", () => {
  const merged = mergeOwned(
    { permissions: { allow: ["Bash(ls)"] }, enabledPlugins: { old: true }, disableBundledSkills: true },
    { enabledPlugins: { new: true }, disableBundledSkills: undefined },
    ["enabledPlugins", "disableBundledSkills"],
  );
  assert.deepEqual(merged, { permissions: { allow: ["Bash(ls)"] }, enabledPlugins: { new: true } });
});

test("writes both settings files, .mcp.json and the .gitignore block, keeping other keys", async () => {
  const dir = await project();
  await mkdir(join(dir, ".claude"));
  await writeFile(join(dir, PATHS.shared), JSON.stringify({ permissions: { deny: ["Bash(rm *)"] } }));
  await writeFile(join(dir, PATHS.gitignore), "node_modules/\n");

  const result = await applyToProject(dir, output());
  assert.ok(result.ok);

  const shared = await readJson(dir, PATHS.shared);
  assert.deepEqual(shared.permissions, { deny: ["Bash(rm *)"] });
  assert.equal(shared.disableBundledSkills, true);
  assert.deepEqual(shared.allowedMcpServers, []);
  const local = await readJson(dir, PATHS.local);
  assert.equal(local.skillOverrides["my-checklist"], "off");
  assert.deepEqual(await readJson(dir, PATHS.mcp), { mcpServers: {} });

  const gitignore = await readFile(join(dir, PATHS.gitignore), "utf8");
  assert.match(gitignore, /^node_modules\/\n# >>> skillset \(managed\) >>>\n\.claude\/settings\.local\.json\n/);
});

test("a second run with the same input changes nothing", async () => {
  const dir = await project();
  await applyToProject(dir, output());
  const again = await applyToProject(dir, output());
  assert.ok(again.ok);
  assert.deepEqual(again.files.filter((f) => f.changed), []);
});

test("refuses to overwrite owned keys edited by hand, unless forced", async () => {
  const dir = await project();
  await applyToProject(dir, output());
  const shared = await readJson(dir, PATHS.shared);
  shared.disableBundledSkills = false;
  await writeFile(join(dir, PATHS.shared), JSON.stringify(shared));

  const refused = await applyToProject(dir, output());
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.conflicts.join(), /\.claude\/settings\.json was edited by hand/);

  const forced = await applyToProject(dir, output(), { force: true });
  assert.ok(forced.ok);
  assert.equal((await readJson(dir, PATHS.shared)).disableBundledSkills, true);
});

test("editing keys skillset doesn't own is fine", async () => {
  const dir = await project();
  await applyToProject(dir, output());
  const shared = await readJson(dir, PATHS.shared);
  shared.permissions = { allow: ["Read"] };
  await writeFile(join(dir, PATHS.shared), JSON.stringify(shared));
  assert.ok((await applyToProject(dir, output())).ok);
});

test("on first run, servers in an existing .mcp.json that the manifest omits block the write", async () => {
  const dir = await project();
  await writeFile(join(dir, PATHS.mcp), JSON.stringify({ mcpServers: { legacy: { command: "x" } } }));
  const refused = await applyToProject(dir, output());
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.conflicts.join(), /servers skillset\.json doesn't list: legacy/);
});

test("the .gitignore block is updated in place, not duplicated", async () => {
  const dir = await project();
  await writeFile(
    join(dir, PATHS.gitignore),
    "a\n# >>> skillset (managed) >>>\nold-entry\n# <<< skillset <<<\nb\n",
  );
  await applyToProject(dir, output());
  const text = await readFile(join(dir, PATHS.gitignore), "utf8");
  assert.equal(text.split("# >>> skillset").length, 2);
  assert.ok(!text.includes("old-entry"));
  assert.ok(text.startsWith("a\n") && text.endsWith("b\n"));
});
