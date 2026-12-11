import assert from "node:assert/strict";
import { chmod, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { parseRegistrySource } from "../src/domain/registry-source.ts";
import { treeHash } from "../src/inventory/tree-hash.ts";
import { createRegistry, openRegistry, RegistryError } from "../src/registry/registry.ts";
import { runGit, skillMd, tempDir, TestRegistry } from "./git-fixtures.ts";

const env = async () => {
  const root = await tempDir();
  return { cacheDir: join(root, "cache"), dataDir: join(root, "data") };
};

test("registry sources: local, github, git URL, git path; anything else is an error", () => {
  assert.deepEqual(parseRegistrySource("local"), { kind: "local", spec: "local" });
  assert.deepEqual(parseRegistrySource("github:me/skills.git"), {
    kind: "github", spec: "github:me/skills", owner: "me", repo: "skills", url: "https://github.com/me/skills.git",
  });
  assert.equal((parseRegistrySource("git:git@host:me/skills.git") as { kind: string }).kind, "git-url");
  assert.equal((parseRegistrySource("git:file:///srv/skills") as { kind: string }).kind, "git-url");
  assert.equal((parseRegistrySource("git:/srv/skills") as { kind: string }).kind, "git-path");
  assert.ok("error" in parseRegistrySource("git:relative/path"));
  assert.ok("error" in parseRegistrySource("me/skills"));
});

test("treeHash matches git's own tree hash, with folders, executables, symlinks and empty folders", async () => {
  const dir = await tempDir();
  await mkdir(join(dir, "scripts", "nested"), { recursive: true });
  await mkdir(join(dir, "empty"));
  await writeFile(join(dir, "SKILL.md"), skillMd("x"));
  await writeFile(join(dir, "scripts", "run.sh"), "#!/bin/sh\necho hi\n");
  await chmod(join(dir, "scripts", "run.sh"), 0o755);
  await writeFile(join(dir, "scripts", "nested", "a.txt"), "a");
  await writeFile(join(dir, "scripts-notes.md"), "sorts between scripts and scripts/");
  await symlink("SKILL.md", join(dir, "link.md"));
  runGit(dir, "init", "--quiet");
  runGit(dir, "add", "-A");
  const expected = runGit(dir, "write-tree");
  assert.equal(await treeHash(dir), expected);
  assert.equal(await treeHash(join(dir, "missing")), undefined);
});

test("a git-path registry resolves heads, refs and skill trees, and exports exactly the pinned tree", async () => {
  const reg = await TestRegistry.create({ alpha: skillMd("alpha") });
  reg.tag("v1");
  const registry = await openRegistry(`git:${reg.path}`, await env());
  const head = await registry.head();
  assert.equal(head, reg.head());
  assert.equal(await registry.resolveRef("v1"), head);
  assert.equal(await registry.resolveRef("nope"), undefined);
  assert.equal(await registry.skillTree(head, "alpha"), reg.tree("alpha"));
  assert.equal(await registry.skillTree(head, "missing"), undefined);
  assert.equal(await registry.skillTree(head, "../README.md"), undefined);

  const dest = join(await tempDir(), "alpha");
  await registry.exportTree(reg.tree("alpha"), dest);
  assert.equal(await readFile(join(dest, "SKILL.md"), "utf8"), skillMd("alpha"));
  assert.equal(await treeHash(dest), reg.tree("alpha"));
});

test("a URL registry is mirrored into the cache and only fetched again on refresh", async () => {
  const reg = await TestRegistry.create({ alpha: skillMd("alpha") });
  const e = await env();
  const first = await openRegistry(`git:file://${reg.path}`, e);
  assert.equal(await first.head(), reg.head());

  const newer = await reg.commit({ "skills/alpha/SKILL.md": skillMd("alpha", "v2") });
  const second = await openRegistry(`git:file://${reg.path}`, e);
  assert.notEqual(await second.head(), newer, "the mirror isn't fetched until asked");
  await second.refresh();
  assert.equal(await second.head(), newer);
});

test("missing registries fail with a hint", async () => {
  const e = await env();
  await assert.rejects(openRegistry("local", e), /skillset registry init/);
  await assert.rejects(openRegistry("git:/does/not/exist", e), RegistryError);
  await assert.rejects(openRegistry("git:file:///does/not/exist", e), /couldn't clone/);
});

test("createRegistry makes a repo with a first commit, and refuses an existing folder", async () => {
  const e = await env();
  const path = join(e.dataDir, "registry");
  await createRegistry(path);
  const registry = await openRegistry("local", e);
  assert.match(await registry.head(), /^[0-9a-f]{40}$/);
  await assert.rejects(createRegistry(path), /already exists/);
});
