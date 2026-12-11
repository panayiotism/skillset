// `skillset check`: start a real session in the project and compare what it
// loaded with what the manifest allows. The only proof enforcement works.

import { pluginName } from "../domain/inventory.ts";
import type { Inventory } from "../domain/inventory.ts";
import type { Manifest } from "../domain/manifest.ts";
import { HOST_MCP_SERVERS, SELF_PLUGIN } from "../compile/compile.ts";
import type { SessionInit } from "../inventory/claude-cli.ts";
import { readInventory, type MachineEnv } from "../inventory/inventory.ts";
import { readProjectSkills } from "../inventory/skills.ts";
import { join } from "node:path";
import { reusablePin } from "../registry/resolve.ts";
import { SKILLS_PATH } from "../apply/skills.ts";
import { treeHash } from "../inventory/tree-hash.ts";
import type { Lockfile } from "../domain/lockfile.ts";
import { loadLockfile, loadManifest } from "./project.ts";
import type { CommandResult } from "./install.ts";

export interface CheckReport {
  unexpected: { skills: string[]; plugins: string[]; mcpServers: string[] };
  missing: { skills: string[]; plugins: string[]; mcpServers: string[] };
}

/** Pure comparison of a session's init message against the manifest. */
export function compareSession(
  session: SessionInit,
  manifest: Manifest,
  inventory: Inventory,
  projectSkills: string[],
): CheckReport {
  const keptBuiltinPlugins = inventory.plugins
    .filter((p) => p.builtin)
    .map((p) => p.id)
    .filter((id) => manifest.builtinPlugins === undefined || manifest.builtinPlugins.includes(id));
  const allowedPlugins = new Set([...manifest.plugins, ...keptBuiltinPlugins]);
  const pluginPrefixes = [...allowedPlugins, `${SELF_PLUGIN}@`].map((id) => pluginName(id) + ":");

  // Skills of built-in plugins have no prefix, so they're allowed while those plugins are kept.
  const builtinPluginSkills = keptBuiltinPlugins.length > 0 ? inventory.builtinPluginSkills : [];
  const allowedSkills = new Set([
    ...Object.keys(manifest.skills),
    ...manifest.builtinSkills,
    ...projectSkills,
    ...builtinPluginSkills,
  ]);
  const skillAllowed = (s: string) => allowedSkills.has(s) || pluginPrefixes.some((p) => s.startsWith(p));

  const allowedServers = new Set([
    ...Object.keys(manifest.mcpServers),
    ...manifest.connectors,
    ...manifest.builtinMcpServers,
  ]);
  const serverAllowed = (name: string) => {
    if (allowedServers.has(name)) return true;
    const plugin = /^plugin:([^:]+):/.exec(name)?.[1];
    return plugin !== undefined && [...allowedPlugins].some((id) => pluginName(id) === plugin);
  };

  const loadedServers = session.mcpServers.map((s) => s.name);
  const loadedPluginNames = new Set(session.plugins.map(pluginName));
  return {
    unexpected: {
      skills: session.skills.filter((s) => !skillAllowed(s)).sort(),
      plugins: session.plugins
        .filter((id) => !allowedPlugins.has(id) && pluginName(id) !== SELF_PLUGIN)
        .sort(),
      mcpServers: loadedServers.filter((s) => !serverAllowed(s)).sort(),
    },
    missing: {
      skills: [...Object.keys(manifest.skills), ...manifest.builtinSkills]
        .filter((s) => !session.skills.includes(s))
        .sort(),
      plugins: manifest.plugins.filter((id) => !loadedPluginNames.has(pluginName(id))).sort(),
      mcpServers: [...Object.keys(manifest.mcpServers), ...manifest.connectors]
        .filter((s) => !loadedServers.includes(s))
        .sort(),
    },
  };
}

/** Each registry skill must be pinned and installed exactly as pinned. Reads the disk only. */
export async function checkSkillFolders(
  projectDir: string,
  manifest: Manifest,
  lock: Lockfile | undefined,
): Promise<string[]> {
  const problems: string[] = [];
  for (const name of Object.keys(manifest.skills).sort()) {
    const pin = reusablePin(manifest, lock, name);
    if (pin === undefined) {
      problems.push(`skill ${name} isn't pinned in the lockfile: run \`skillset install\``);
      continue;
    }
    const tree = await treeHash(join(projectDir, SKILLS_PATH, name));
    if (tree === undefined) problems.push(`skill ${name} isn't installed: run \`skillset install\``);
    else if (tree !== pin.tree) {
      problems.push(`skill ${name} differs from its pinned copy (edited in ${SKILLS_PATH}/${name}/?): change it in the registry, then \`skillset install --force\``);
    }
  }
  return problems;
}

export async function check(projectDir: string, machine: MachineEnv): Promise<CommandResult> {
  const manifest = await loadManifest(projectDir);
  const folderProblems = await checkSkillFolders(projectDir, manifest, await loadLockfile(projectDir));
  const inventory = await readInventory(machine, { connectors: false });
  const projectSkills = await readProjectSkills(projectDir);
  const session = await machine.cli.probe(projectDir);
  const report = compareSession(session, manifest, inventory, projectSkills);

  const lines = [
    `Started a session in ${projectDir} (Claude Code ${session.version}). It loaded ` +
      `${session.skills.length} skills, ${session.plugins.length} plugins, ` +
      `${session.mcpServers.length} MCP servers.`,
  ];
  const section = (title: string, kind: keyof CheckReport["unexpected"], list: string[]) => {
    if (list.length > 0) lines.push(`${title} ${kind}: ${list.join(", ")}`);
  };
  for (const kind of ["skills", "plugins", "mcpServers"] as const) {
    section("Not in the manifest, but loaded —", kind, report.unexpected[kind]);
  }
  for (const kind of ["skills", "plugins", "mcpServers"] as const) {
    section("In the manifest, but not loaded —", kind, report.missing[kind]);
  }
  // Interactive sessions add this server themselves; a headless check can't see it (T3).
  const hostOnly = HOST_MCP_SERVERS.filter((s) => !manifest.builtinMcpServers.includes(s));
  if (hostOnly.length > 0) {
    lines.push(`Not checkable headless: ${hostOnly.join(", ")} (only interactive sessions add it; skillset denies it).`);
  }

  lines.push(...folderProblems);
  const problems =
    Object.values(report.unexpected).flat().length + Object.values(report.missing).flat().length + folderProblems.length;
  lines.push(problems === 0 ? "OK: the session matches skillset.json." : `${problems} problem(s).`);
  return { exitCode: problems === 0 ? 0 : 1, lines };
}
