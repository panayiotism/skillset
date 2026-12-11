// Loading a project's manifest and lockfile, shared by the commands.

import { join } from "node:path";
import { LOCK_FILE, type Lockfile } from "../domain/lockfile.ts";
import { MANIFEST_FILE, parseManifest, registryOf, type Manifest } from "../domain/manifest.ts";
import { access } from "node:fs/promises";
import { readJsonObject } from "../apply/json-file.ts";
import { readUserConfig } from "../apply/user-config.ts";

export class UserError extends Error {}

export async function loadManifest(projectDir: string): Promise<Manifest> {
  const path = join(projectDir, MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = await readJsonObject(path);
  } catch (err) {
    throw new UserError(`${MANIFEST_FILE} isn't valid JSON: ${(err as Error).message}`);
  }
  if (raw === undefined) throw new UserError(`no ${MANIFEST_FILE} in ${projectDir}`);
  const parsed = parseManifest(raw);
  if (!parsed.ok) {
    throw new UserError(`${MANIFEST_FILE} has problems:\n` + parsed.errors.map((e) => `  - ${e}`).join("\n"));
  }
  return parsed.manifest;
}

export async function hasManifest(projectDir: string): Promise<boolean> {
  return access(join(projectDir, MANIFEST_FILE)).then(() => true, () => false);
}

export async function loadLockfile(projectDir: string): Promise<Lockfile | undefined> {
  return (await readJsonObject(join(projectDir, LOCK_FILE))) as Lockfile | undefined;
}

/**
 * The registry a command works with: the project's, if it has a manifest,
 * else the one chosen in `skillset setup`.
 */
export async function registryFor(projectDir: string, configDir: string): Promise<string> {
  if (await hasManifest(projectDir)) return registryOf(await loadManifest(projectDir));
  const config = await readUserConfig(configDir);
  if (config.registry === undefined) throw new UserError("no skills registry yet: run `skillset setup` first");
  return config.registry;
}
