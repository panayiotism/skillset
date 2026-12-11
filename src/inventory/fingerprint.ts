// A cheap fingerprint of everything `install` depends on, so the session hook
// can skip a sync when nothing changed. Reads files only: no `claude`, no git.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Lockfile } from "../domain/lockfile.ts";
import { treeHash } from "./tree-hash.ts";

const PROJECT_FILES = [
  "skillset.json",
  "skillset.lock.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".mcp.json",
];

export async function syncFingerprint(projectDir: string, claudeDir: string, toolVersion: string): Promise<string> {
  const hash = createHash("sha256").update(`skillset ${toolVersion}\n`);
  const add = (label: string, value: string) => hash.update(`${label}\0${value}\0`);
  for (const file of PROJECT_FILES) add(file, await text(join(projectDir, file)));
  add("personal", (await names(join(claudeDir, "skills"))).join(","));
  add("synced", (await names(join(claudeDir, "skills", "synced"))).join(","));
  add("plugins", await text(join(claudeDir, "plugins", "installed_plugins.json")));
  add("marketplaces", await text(join(claudeDir, "plugins", "known_marketplaces.json")));
  // Installed skill folders: a deleted or edited folder needs a sync.
  let lock: Lockfile | undefined;
  try {
    lock = JSON.parse(await text(join(projectDir, "skillset.lock.json"))) as Lockfile;
  } catch {
    lock = undefined;
  }
  for (const name of Object.keys(lock?.skills ?? {}).sort()) {
    add(`skill ${name}`, (await treeHash(join(projectDir, ".claude", "skills", name))) ?? "missing");
  }
  return hash.digest("hex");
}

async function text(path: string): Promise<string> {
  return readFile(path, "utf8").catch(() => "");
}

async function names(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).sort();
}
