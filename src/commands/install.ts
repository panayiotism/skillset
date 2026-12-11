// `skillset install` and `skillset update`: manifest + registry + this machine →
// pinned skills in .claude/skills, settings files and the lockfile.

import { join } from "node:path";
import { applyToProject, installedSkills } from "../apply/apply.ts";
import { writeJson } from "../apply/json-file.ts";
import { compile } from "../compile/compile.ts";
import { buildLockfile, LOCK_FILE } from "../domain/lockfile.ts";
import { registryOf, requiredEnvRefs } from "../domain/manifest.ts";
import { readInventory, type MachineEnv } from "../inventory/inventory.ts";
import { readProjectSkills } from "../inventory/skills.ts";
import { openRegistry, type Registry } from "../registry/registry.ts";
import { resolveSkills } from "../registry/resolve.ts";
import { hasManifest, loadLockfile, loadManifest, UserError } from "./project.ts";
import { recordSync } from "./sync.ts";

export interface InstallOptions {
  force?: boolean;
  /** CI: use the lockfile as is, fail if it doesn't cover the manifest. */
  frozen?: boolean;
  /** Re-resolve these skills from the registry (`update`). */
  update?: readonly string[];
  env: Record<string, string | undefined>;
}

export interface CommandResult {
  exitCode: number;
  lines: string[];
}

export async function install(
  projectDir: string,
  machine: MachineEnv,
  options: InstallOptions,
): Promise<CommandResult> {
  let result: CommandResult;
  try {
    result = await installOnce(projectDir, machine, options);
  } catch (err) {
    // Record the failure too, so the next session can report it, then let the CLI print it.
    if (await hasManifest(projectDir)) {
      await recordSync(projectDir, machine, { exitCode: 1, lines: [(err as Error).message] }).catch(() => {});
    }
    throw err;
  }
  await recordSync(projectDir, machine, result);
  return result;
}

async function installOnce(
  projectDir: string,
  machine: MachineEnv,
  options: InstallOptions,
): Promise<CommandResult> {
  const manifest = await loadManifest(projectDir);
  const previous = await loadLockfile(projectDir);

  // 1. Pin the skills. Nothing is written if any can't be resolved.
  let registry: Registry | undefined;
  const open = async () => (registry ??= await openRegistry(registryOf(manifest), machine));
  const resolution = await resolveSkills(manifest, previous, open, {
    frozen: options.frozen ?? false,
    update: options.update ?? [],
  });
  if (resolution.errors.length > 0) {
    return { exitCode: 1, lines: ["Nothing was written:", ...resolution.errors.map((e) => `  - ${e}`)] };
  }

  // 2. Compile against this machine.
  const inventory = await readInventory(machine, { connectors: manifest.connectors.length > 0 });
  const managed = new Set([...Object.keys(resolution.pins), ...Object.keys(await installedSkills(projectDir))]);
  const projectSkills = (await readProjectSkills(projectDir)).filter((s) => !managed.has(s));
  const output = compile({ manifest, inventory, projectSkills });

  // 3. Write.
  const pins = resolution.pins;
  const result = await applyToProject(projectDir, output, {
    force: options.force ?? false,
    skills: {
      pins,
      registry: {
        exportTree: async (tree, dest) => (await open()).exportTree(tree, dest),
      },
    },
  });
  if (!result.ok) {
    return { exitCode: 1, lines: ["Nothing was written:", ...result.conflicts.map((c) => `  - ${c}`)] };
  }
  // Like `npm ci`, a frozen install never rewrites the lockfile.
  const lock = buildLockfile(manifest, inventory, output.connectorUrls, { registry: resolution.registry, pins }, previous);
  const lockChanged = !options.frozen && JSON.stringify(lock) !== JSON.stringify(previous);
  if (lockChanged) await writeJson(join(projectDir, LOCK_FILE), lock);

  // 4. Report.
  const lines: string[] = [];
  for (const file of result.files) lines.push(`${file.changed ? "wrote    " : "unchanged"} ${file.path}`);
  lines.push(`${lockChanged ? "wrote    " : "unchanged"} ${LOCK_FILE}`);
  const verbs = { install: "installed", replace: "updated  ", remove: "removed  ", keep: "" } as const;
  for (const action of result.skills) {
    if (action.kind !== "keep") lines.push(`${verbs[action.kind]} skill ${action.name}`);
  }
  const kept = result.skills.filter((a) => a.kind === "keep").length;
  if (kept > 0) lines.push(`unchanged ${kept} skill(s)`);
  if (resolution.changes.length > 0) lines.push("", "Lockfile:", ...resolution.changes.map((c) => `  - ${c}`));

  const warnings = [...output.warnings, ...result.notes];
  for (const [name, spec] of Object.entries(manifest.mcpServers)) {
    const missing = requiredEnvRefs(spec).filter((v) => !options.env[v]);
    if (missing.length > 0) warnings.push(`MCP server ${name} needs ${missing.join(", ")} set on this machine`);
  }
  if (warnings.length > 0) lines.push("", "Warnings:", ...warnings.map((w) => `  - ${w}`));
  // Skill switches apply mid-session (case 16); plugin and MCP changes are untested mid-session.
  lines.push("", "Skill changes apply right away; plugin and MCP server changes may need a new session. `skillset check` confirms.");
  return { exitCode: 0, lines };
}

/** `skillset update [names…]`: move pins forward to what the registry has now. */
export async function update(
  projectDir: string,
  machine: MachineEnv,
  names: string[],
  options: Omit<InstallOptions, "update" | "frozen">,
): Promise<CommandResult> {
  const manifest = await loadManifest(projectDir);
  const all = Object.keys(manifest.skills);
  const unknown = names.filter((n) => !all.includes(n));
  if (unknown.length > 0) throw new UserError(`not in skillset.json: ${unknown.join(", ")}`);
  return install(projectDir, machine, { ...options, update: names.length > 0 ? names : all });
}
