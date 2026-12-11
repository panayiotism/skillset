import assert from "node:assert/strict";
import { lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readUserConfig } from "../src/apply/user-config.ts";
import { add as addTo, remove as removeFrom } from "../src/domain/manifest-edit.ts";
import { add, init, remove, search } from "../src/commands/edit.ts";
import { sessionStart, MANAGED_NOTE } from "../src/commands/hook.ts";
import { importSkills, parseGithubSource } from "../src/commands/import.ts";
import { setup } from "../src/commands/setup.ts";
import { recordSync, syncDecision } from "../src/commands/sync.ts";
import { localRegistryPath, openRegistry } from "../src/registry/registry.ts";
import { runGit, skillMd, tempDir, TestRegistry } from "./git-fixtures.ts";
import { fakeMachine } from "./machine.ts";

const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const exists = (p: string) => lstat(p).then(() => true, () => false);

test("manifest edits keep other fields, skip duplicates and remove from every field", () => {
  const raw = { registry: "local", plugins: ["a@m"], custom: 1 };
  const added = addTo(addTo(raw, { kind: "plugin", id: "a@m" }), { kind: "skill", name: "s", version: "latest" });
  assert.deepEqual(added, { registry: "local", plugins: ["a@m"], custom: 1, skills: { s: "latest" } });
  assert.deepEqual(raw.plugins, ["a@m"], "the input is not changed");
  const { manifest, removedFrom } = removeFrom({ ...added, builtinSkills: ["s"] }, "s");
  assert.deepEqual(removedFrom, ["skills", "builtinSkills"]);
  assert.deepEqual(manifest["skills"], {});
});

test("GitHub sources: tree URLs, blob URLs to SKILL.md, and github:o/r/path@ref", () => {
  assert.deepEqual(parseGithubSource("https://github.com/anthropics/skills/tree/main/skills/pdf"), {
    owner: "anthropics", repo: "skills", ref: "main", path: "skills/pdf",
  });
  assert.deepEqual(parseGithubSource("https://github.com/o/r/blob/v1/a/b/SKILL.md"), { owner: "o", repo: "r", ref: "v1", path: "a/b" });
  assert.deepEqual(parseGithubSource("github:o/r/skills/x@abc"), { owner: "o", repo: "r", path: "skills/x", ref: "abc" });
  assert.deepEqual(parseGithubSource("github:o/r/skills/x"), { owner: "o", repo: "r", path: "skills/x" });
  assert.equal(parseGithubSource("./skills/x"), undefined);
});

test("setup --registry local creates the registry and records it; setup alone reports status", async () => {
  const machine = await fakeMachine();
  const before = await setup(machine, {});
  assert.match(before.lines[0] ?? "", /^Registry: not set/);
  const result = await setup(machine, { registry: "local" });
  assert.equal(result.exitCode, 0);
  assert.equal((await readUserConfig(machine.configDir)).registry, "local");
  assert.ok(await exists(join(localRegistryPath(machine), "skills")));
  // Running it again reuses the registry.
  assert.match((await setup(machine, { registry: "local" })).lines[0] ?? "", /^Using the local registry/);
});

test("setup with an existing remote repo; a missing one fails without --create; an empty one gets seeded", async () => {
  const machine = await fakeMachine();
  const reg = await TestRegistry.create({ alpha: skillMd("alpha") });
  const ok = await setup(machine, { registry: `git:file://${reg.path}` });
  assert.match(ok.lines.join("\n"), /\(1 skill\(s\)\)/);
  await assert.rejects(setup(machine, { registry: "git:file:///nope/registry" }), /can't read/);

  const empty = await tempDir();
  runGit(empty, "init", "--quiet", "--bare");
  const seeded = await setup(machine, { registry: `git:file://${empty}` });
  assert.match(seeded.lines.join("\n"), /Added the registry layout/);
});

test("import copies local skills into the registry in one commit; --move removes originals (links only)", async () => {
  const machine = await fakeMachine();
  await setup(machine, { registry: "local" });
  const home = await tempDir();
  await mkdir(join(home, "one"));
  await writeFile(join(home, "one", "SKILL.md"), skillMd("one"));
  const target = await tempDir();
  await writeFile(join(target, "SKILL.md"), skillMd("two"));
  await symlink(target, join(home, "two-link"));

  const project = await tempDir();
  const result = await importSkills(project, machine, [join(home, "one"), join(home, "two-link")], { move: true });
  assert.equal(result.exitCode, 0, result.lines.join("\n"));
  const registry = await openRegistry("local", machine);
  const names = (await registry.listSkills(await registry.head())).map((s) => s.name);
  assert.deepEqual(names, ["one", "two"]);
  assert.equal(await exists(join(home, "one")), false);
  assert.equal(await exists(join(home, "two-link")), false);
  assert.ok(await exists(join(target, "SKILL.md")), "a link's target stays");

  await mkdir(join(home, "again"));
  await writeFile(join(home, "again", "SKILL.md"), skillMd("one"));
  await assert.rejects(importSkills(project, machine, [join(home, "again")]), /already has one/);
});

test("import pushes to a remote registry through a working clone", async () => {
  const machine = await fakeMachine();
  const remote = await tempDir();
  runGit(remote, "init", "--quiet", "--bare", "--initial-branch", "main");
  await setup(machine, { registry: `git:file://${remote}` });
  const src = await tempDir();
  await writeFile(join(src, "SKILL.md"), skillMd("pushed"));
  await importSkills(await tempDir(), machine, [src], { name: "pushed" });
  assert.match(runGit(remote, "ls-tree", "-r", "--name-only", "main"), /skills\/pushed\/SKILL\.md/);
});

test("init drafts from .mcp.json and project plugins; add/remove edit it; search finds registry skills", async () => {
  const machine = await fakeMachine();
  await setup(machine, { registry: "local" });
  const src = await tempDir();
  await writeFile(join(src, "SKILL.md"), skillMd("deploy-checklist", "Checks a deploy before it ships."));
  const project = await tempDir();
  await importSkills(project, machine, [src]);

  await mkdir(join(project, ".claude"));
  await writeFile(join(project, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "a@m": true, "b@m": false, "skillset@skillset": true } }));
  await writeFile(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db-mcp", env: { TOKEN: "${DB_TOKEN}" } } } }));
  await init(project, machine);
  const drafted = await json(join(project, "skillset.json"));
  assert.equal(drafted.registry, "local");
  assert.deepEqual(drafted.plugins, ["a@m"]);
  assert.deepEqual(drafted.mcpServers.db.requiredEnv, ["DB_TOKEN"]);
  await assert.rejects(init(project, machine), /already exists/);

  const found = await search(project, machine, ["deploy"]);
  assert.match(found.lines[0] ?? "", /^deploy-checklist — Checks a deploy/);

  const env = {};
  await add(project, machine, ["deploy-checklist", "c@m", "claude.ai Mail"], { noInstall: true, env });
  await add(project, machine, [], { noInstall: true, env, mcp: { name: "docs", url: "https://x/mcp" } });
  await add(project, machine, [], { noInstall: true, env, mcp: { name: "local", command: ["node", "${ROOT}/s.js"] } });
  await add(project, machine, ["code-review"], { noInstall: true, env });
  let m = await json(join(project, "skillset.json"));
  assert.deepEqual(m.skills, { "deploy-checklist": "latest" });
  assert.deepEqual(m.plugins, ["a@m", "c@m"]);
  assert.deepEqual(m.connectors, ["claude.ai Mail"]);
  assert.deepEqual(m.builtinSkills, ["code-review"]);
  assert.deepEqual(m.mcpServers.docs, { type: "http", url: "https://x/mcp" });
  assert.deepEqual(m.mcpServers.local, { command: "node", args: ["${ROOT}/s.js"], requiredEnv: ["ROOT"] });

  await assert.rejects(add(project, machine, ["no-such-thing"], { noInstall: true, env }), /don't know "no-such-thing"/);
  await remove(project, machine, ["c@m", "deploy-checklist"], { noInstall: true, env });
  m = await json(join(project, "skillset.json"));
  assert.deepEqual(m.plugins, ["a@m"]);
  assert.deepEqual(m.skills, {});
  await assert.rejects(remove(project, machine, ["c@m"], { noInstall: true, env }), /isn't in skillset.json/);
});

test("init --dismiss and setup --dismiss silence the session hook's offers", async () => {
  const machine = await fakeMachine();
  const project = await tempDir();
  runGit(project, "init", "--quiet");
  const started: string[] = [];
  const deps = { env: { CLAUDE_PROJECT_DIR: project }, startBackgroundInstall: (d: string) => started.push(d) };
  const context = async () => {
    const out = await sessionStart({}, machine, deps);
    return out === "" ? "" : (JSON.parse(out).hookSpecificOutput.additionalContext as string);
  };
  let text = await context();
  assert.match(text, /\/skillset:setup/);
  assert.match(text, /\/skillset:init/);
  await setup(machine, { dismiss: true });
  await init(project, machine, { dismiss: true });
  assert.equal(await context(), "");
  assert.deepEqual(started, []);

  // Probe sessions are left alone entirely.
  assert.equal(await sessionStart({}, machine, { ...deps, env: { ...deps.env, SKILLSET_PROBE: "1" } }), "");
  void text;
});

test("with a manifest the hook notes it, syncs only on change, and reports a failure until something changes", async () => {
  const machine = await fakeMachine();
  await setup(machine, { registry: "local" });
  const project = await tempDir();
  await writeFile(join(project, "skillset.json"), "{}");
  const started: string[] = [];
  const deps = { env: { CLAUDE_PROJECT_DIR: project }, startBackgroundInstall: (d: string) => started.push(d) };

  const first = JSON.parse(await sessionStart({}, machine, deps)).hookSpecificOutput.additionalContext;
  assert.equal(first, MANAGED_NOTE);
  assert.deepEqual(started, [project], "no record yet: sync");

  await recordSync(project, machine, { exitCode: 0, lines: ["ok"] });
  assert.deepEqual(await syncDecision(project, machine), { action: "none" });

  await recordSync(project, machine, { exitCode: 1, lines: ["boom"] });
  const failed = JSON.parse(await sessionStart({}, machine, deps)).hookSpecificOutput.additionalContext;
  assert.match(failed, /last `skillset install` in this project failed[\s\S]*boom/);

  await writeFile(join(project, "skillset.json"), '{"connectors":[]}');
  assert.deepEqual(await syncDecision(project, machine), { action: "install" });
});
