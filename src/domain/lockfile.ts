// The lockfile (skillset.lock.json): exact pins, committed. Pure.

import type { Inventory } from "./inventory.ts";
import type { Manifest } from "./manifest.ts";

export const LOCK_FILE = "skillset.lock.json";

/** A registry skill pinned to one commit, plus the git tree hash of its folder. */
export interface SkillPin {
  /** The manifest's version for it when pinned (`latest`, a tag, a commit). */
  spec: string;
  commit: string;
  /** Git's hash of skills/<name>/ at that commit: changes only when that folder does. */
  tree: string;
}

export interface Lockfile {
  lockfileVersion: 1;
  /** The Claude Code version the pins were resolved with. */
  claudeCode: string;
  /** The registry the skills were resolved against. */
  registry?: string;
  skills: Record<string, SkillPin>;
  /** Claude Code can't install a chosen version, so this only records what was installed. */
  plugins: Record<string, { version: string | null }>;
  /** The allowlist matches connectors by URL (case 13). */
  connectors: Record<string, { url: string }>;
}

export function buildLockfile(
  manifest: Manifest,
  inventory: Inventory,
  connectorUrls: Record<string, string>,
  skills: { registry: string; pins: Record<string, SkillPin> },
  previous?: Lockfile,
): Lockfile {
  const plugins: Lockfile["plugins"] = {};
  for (const id of [...manifest.plugins].sort()) {
    const installed = inventory.plugins.find((p) => p.id === id);
    plugins[id] = { version: installed?.version ?? previous?.plugins[id]?.version ?? null };
  }
  const connectors: Lockfile["connectors"] = {};
  for (const name of [...manifest.connectors].sort()) {
    const url = connectorUrls[name] ?? previous?.connectors[name]?.url;
    if (url !== undefined) connectors[name] = { url };
  }
  const hasSkills = Object.keys(skills.pins).length > 0;
  return {
    lockfileVersion: 1,
    claudeCode: inventory.claudeVersion,
    ...(hasSkills ? { registry: skills.registry } : {}),
    skills: sortKeys(skills.pins),
    plugins,
    connectors,
  };
}

function sortKeys<T>(obj: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}
