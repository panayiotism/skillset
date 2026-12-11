import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { applyToProject, PATHS } from "../src/apply/apply.ts";
import { PLACEHOLDER } from "../src/apply/skills.ts";
import { compile } from "../src/compile/compile.ts";
import type { SkillPin } from "../src/domain/lockfile.ts";
import { checkSkillFolders } from "../src/commands/check.ts";
import { openRegistry } from "../src/registry/registry.ts";
import { inventory, manifest } from "./fixtures.ts";
import { skillMd, tempDir, TestRegistry } from "./git-fixtures.ts";

async function setup() {
  const reg = await TestRegistry.create({ alpha: skillMd("alpha"), beta: skillMd("beta") });
  const root = await tempDir();
  const registry = await openRegistry(`git:${reg.path}`, { cacheDir: join(root, "c"), dataDir: join(root, "d") });
  const project = await tempDir();
  const pin = (name: string): SkillPin => ({ spec: "latest", commit: reg.head(), tree: reg.tree(name) });
  const output = compile({ manifest: manifest(), inventory: inventory(), projectSkills: [] });
  const apply = (pins: Record<string, SkillPin>, force = false) =>
    applyToProject(project, output, { force, skills: { pins, registry } });
  return { reg, project, pin, apply };
}

const exists = (p: string) => access(p).then(() => true, () => false);

test("installs pinned skills, adds the placeholder and git-ignores each skill folder", async () => {
  const { project, pin, apply } = await setup();
  const result = await apply({ alpha: pin("alpha"), beta: pin("beta") });
  assert.ok(result.ok);
  assert.deepEqual(result.skills.map((a) => `${a.kind} ${a.name}`), ["install alpha", "install beta"]);
  assert.equal(await readFile(join(project, ".claude/skills/alpha/SKILL.md"), "utf8"), skillMd("alpha"));
  assert.ok(await exists(join(project, PLACEHOLDER)));
  const gitignore = await readFile(join(project, PATHS.gitignore), "utf8");
  assert.match(gitignore, /\.claude\/skills\/alpha\/\n\.claude\/skills\/beta\/\n# <<< skillset <<</);

  const again = await apply({ alpha: pin("alpha"), beta: pin("beta") });
  assert.ok(again.ok);
  assert.deepEqual(again.skills.map((a) => a.kind), ["keep", "keep"]);
});

test("a moved pin replaces the folder; a dropped skill is removed and un-ignored", async () => {
  const { reg, project, pin, apply } = await setup();
  await apply({ alpha: pin("alpha"), beta: pin("beta") });
  await reg.commit({ "skills/alpha/SKILL.md": skillMd("alpha", "v2") });

  const result = await apply({ alpha: pin("alpha") });
  assert.ok(result.ok);
  assert.deepEqual(result.skills.map((a) => `${a.kind} ${a.name}`), ["replace alpha", "remove beta"]);
  assert.match(await readFile(join(project, ".claude/skills/alpha/SKILL.md"), "utf8"), /v2/);
  assert.equal(await exists(join(project, ".claude/skills/beta")), false);
  assert.doesNotMatch(await readFile(join(project, PATHS.gitignore), "utf8"), /beta/);
});

test("a hand-edited skill folder blocks the install until --force", async () => {
  const { project, pin, apply } = await setup();
  await apply({ alpha: pin("alpha") });
  await writeFile(join(project, ".claude/skills/alpha/notes.md"), "mine");
  await writeFile(join(project, ".claude/skills/alpha/SKILL.md"), "edited");

  // Unchanged pin, but the folder no longer matches it.
  const blocked = await apply({ alpha: pin("alpha") });
  assert.equal(blocked.ok, false);
  assert.match(blocked.ok ? "" : blocked.conflicts.join(), /alpha\/ was edited since skillset installed it/);

  const forced = await apply({ alpha: pin("alpha") }, true);
  assert.ok(forced.ok);
  assert.equal(await readFile(join(project, ".claude/skills/alpha/SKILL.md"), "utf8"), skillMd("alpha"));
  assert.equal(await exists(join(project, ".claude/skills/alpha/notes.md")), false);
});

test("a folder skillset didn't install is never replaced silently, unless it already matches", async () => {
  const { project, pin, apply } = await setup();
  await mkdir(join(project, ".claude/skills/alpha"), { recursive: true });
  await writeFile(join(project, ".claude/skills/alpha/SKILL.md"), "the project's own alpha");
  const blocked = await apply({ alpha: pin("alpha") });
  assert.equal(blocked.ok, false);
  assert.match(blocked.ok ? "" : blocked.conflicts.join(), /already exists and skillset didn't install it/);
  assert.equal(await readFile(join(project, ".claude/skills/alpha/SKILL.md"), "utf8"), "the project's own alpha");

  // An identical copy (say, from a teammate's earlier commit) is adopted.
  await writeFile(join(project, ".claude/skills/alpha/SKILL.md"), skillMd("alpha"));
  const adopted = await apply({ alpha: pin("alpha") });
  assert.ok(adopted.ok);
  assert.deepEqual(adopted.skills.map((a) => a.kind), ["keep"]);
});

test("check reports skills that aren't pinned, aren't installed or were edited", async () => {
  const { reg, project, pin, apply } = await setup();
  const spec = `git:${reg.path}`;
  const m = manifest({ registry: spec, skills: { alpha: "latest", beta: "latest", gamma: "latest" } });
  const lock = {
    lockfileVersion: 1 as const, claudeCode: "x", registry: spec,
    skills: { alpha: pin("alpha"), beta: pin("beta") }, plugins: {}, connectors: {},
  };
  await apply({ alpha: pin("alpha") });
  assert.deepEqual(await checkSkillFolders(project, m, lock), [
    "skill beta isn't installed: run `skillset install`",
    "skill gamma isn't pinned in the lockfile: run `skillset install`",
  ]);
  await writeFile(join(project, ".claude/skills/alpha/SKILL.md"), "edited");
  const problems = await checkSkillFolders(project, m, lock);
  assert.match(problems[0] ?? "", /^skill alpha differs from its pinned copy/);
});
