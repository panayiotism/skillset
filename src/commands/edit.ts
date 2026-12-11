// `skillset add`, `remove`, `search`, `available` and `init`: everything that
// shapes a project's skillset.json, so nobody edits it by hand.


import { join } from "node:path";
import { readJsonObject, writeJson } from "../apply/json-file.ts";
import { readUserConfig, updateUserConfig } from "../apply/user-config.ts";
import { pluginName } from "../domain/inventory.ts";
import { add as addTo, remove as removeFrom, type Addition, type RawManifest } from "../domain/manifest-edit.ts";
import { MANIFEST_FILE, parseManifest, requiredEnvRefs, type McpServerSpec } from "../domain/manifest.ts";
import { LATEST } from "../domain/registry-source.ts";
import { SELF_PLUGIN } from "../compile/compile.ts";
import { readInventory, type MachineEnv } from "../inventory/inventory.ts";
import { readProjectSkills } from "../inventory/skills.ts";
import { openRegistry, type SkillInfo } from "../registry/registry.ts";
import { install, type CommandResult } from "./install.ts";
import { hasManifest, loadManifest, registryFor, UserError } from "./project.ts";

const PLUGIN_ID = /^[^@\s]+@[^@\s]+$/;

// --- search / available -------------------------------------------------------

async function registrySkills(projectDir: string, machine: MachineEnv): Promise<{ spec: string; skills: SkillInfo[] }> {
  const spec = await registryFor(projectDir, machine.configDir);
  const registry = await openRegistry(spec, machine);
  await registry.refresh();
  return { spec, skills: await registry.listSkills(await registry.head()) };
}

export async function search(projectDir: string, machine: MachineEnv, words: string[]): Promise<CommandResult> {
  const { spec, skills } = await registrySkills(projectDir, machine);
  const want = words.map((w) => w.toLowerCase());
  const hits = skills.filter((s) => want.every((w) => `${s.name} ${s.description}`.toLowerCase().includes(w)));
  const used = (await hasManifest(projectDir)) ? Object.keys((await loadManifest(projectDir)).skills) : [];
  const lines = hits.map((s) => `${s.name}${used.includes(s.name) ? " (in use)" : ""} — ${s.description}`);
  lines.push("", `${hits.length} of ${skills.length} skill(s) in ${spec}.${hits.length > 0 ? " Add one: skillset add <name>" : ""}`);
  return { exitCode: 0, lines };
}

/** Everything that could go into this project's manifest, grouped, with what's already in it marked. */
export async function available(projectDir: string, machine: MachineEnv): Promise<CommandResult> {
  const manifest = (await hasManifest(projectDir)) ? await loadManifest(projectDir) : undefined;
  const inventory = await readInventory(machine, { connectors: true });
  const mark = (inUse: boolean) => (inUse ? " (in use)" : "");
  const lines: string[] = [];

  try {
    const { spec, skills } = await registrySkills(projectDir, machine);
    lines.push(`Registry skills (${spec}) — skillset add <name>:`);
    for (const s of skills) lines.push(`  ${s.name}${mark(manifest?.skills[s.name] !== undefined)} — ${s.description}`);
    if (skills.length === 0) lines.push("  (none yet: skillset import <folder or GitHub URL>)");
  } catch (err) {
    lines.push(`Registry skills: ${(err as Error).message}`);
  }
  lines.push("", "Personal skills (~/.claude/skills) — import first: skillset import --move ~/.claude/skills/<folder>:");
  lines.push(...listOrNone(inventory.personalSkills));
  lines.push("", "Built-in skills — skillset add <name>:");
  lines.push(...listOrNone([...inventory.bundledSkills, ...inventory.syncedSkills].map((n) => n + mark(manifest?.builtinSkills.includes(n) ?? false))));
  lines.push("", "Plugins — skillset add <name@marketplace>:");
  const plugins = inventory.plugins.filter((p) => !p.builtin && pluginName(p.id) !== SELF_PLUGIN);
  lines.push(...listOrNone(plugins.map((p) => p.id + mark(manifest?.plugins.includes(p.id) ?? false))));
  lines.push("", 'claude.ai connectors — skillset add "<name>":');
  lines.push(...listOrNone(inventory.connectors.map((c) => c.name + mark(manifest?.connectors.includes(c.name) ?? false))));
  lines.push("", "MCP servers — skillset add --mcp <name> --url <url>, or skillset add --mcp <name> -- <command> [args…]");
  return { exitCode: 0, lines };
}

function listOrNone(items: string[]): string[] {
  return items.length === 0 ? ["  (none)"] : items.map((i) => `  ${i}`);
}

// --- add / remove ---------------------------------------------------------------

export interface AddOptions {
  /** Version for registry skills: a tag or commit. Default `latest`. */
  version?: string;
  /** Add an MCP server under this name instead of classifying `items`. */
  mcp?: { name: string; url?: string; command?: string[] };
  /** Only edit skillset.json, don't run install. */
  noInstall?: boolean;
  env: Record<string, string | undefined>;
}

export async function add(
  projectDir: string,
  machine: MachineEnv,
  items: string[],
  options: AddOptions,
): Promise<CommandResult> {
  const raw = await readRaw(projectDir);
  const additions: Addition[] = [];
  if (options.mcp !== undefined) additions.push(mcpAddition(options.mcp));
  if (items.length > 0) additions.push(...(await classify(projectDir, machine, items, options.version)));
  if (additions.length === 0) throw new UserError("nothing to add: give names, or --mcp <name> with --url or -- <command>");

  let next = raw;
  for (const a of additions) next = addTo(next, a);
  await writeValidated(projectDir, next);
  const lines = additions.map((a) => `added ${describe(a)}`);
  return finish(projectDir, machine, lines, options);
}

export async function remove(
  projectDir: string,
  machine: MachineEnv,
  names: string[],
  options: Pick<AddOptions, "noInstall" | "env">,
): Promise<CommandResult> {
  if (names.length === 0) throw new UserError("give the names to remove");
  let next = await readRaw(projectDir);
  const lines: string[] = [];
  for (const name of names) {
    const result = removeFrom(next, name);
    if (result.removedFrom.length === 0) throw new UserError(`${name} isn't in ${MANIFEST_FILE}`);
    next = result.manifest;
    lines.push(`removed ${name} (${result.removedFrom.join(", ")})`);
  }
  await writeValidated(projectDir, next);
  return finish(projectDir, machine, lines, options);
}

async function finish(
  projectDir: string,
  machine: MachineEnv,
  lines: string[],
  options: Pick<AddOptions, "noInstall" | "env">,
): Promise<CommandResult> {
  if (options.noInstall) return { exitCode: 0, lines: [...lines, "", "Run `skillset install` to apply."] };
  const result = await install(projectDir, machine, { env: options.env });
  return { exitCode: result.exitCode, lines: [...lines, "", ...result.lines] };
}

/** Works out what each name is: plugin, connector, registry skill or built-in skill. */
async function classify(
  projectDir: string,
  machine: MachineEnv,
  items: string[],
  version: string | undefined,
): Promise<Addition[]> {
  let registry: SkillInfo[] | undefined;
  let builtin: string[] | undefined;
  const out: Addition[] = [];
  for (const item of items) {
    if (PLUGIN_ID.test(item)) {
      out.push(item.endsWith("@builtin") ? { kind: "builtinPlugin", id: item } : { kind: "plugin", id: item });
      continue;
    }
    if (item.startsWith("claude.ai ")) {
      out.push({ kind: "connector", name: item });
      continue;
    }
    registry ??= (await registrySkills(projectDir, machine).catch(() => ({ skills: [] as SkillInfo[] }))).skills;
    if (registry.some((s) => s.name === item)) {
      out.push({ kind: "skill", name: item, version: version ?? LATEST });
      continue;
    }
    if (builtin === undefined) {
      const inv = await readInventory(machine, { connectors: false });
      builtin = [...inv.bundledSkills, ...inv.syncedSkills];
      if (inv.personalSkills.includes(item)) {
        throw new UserError(
          `${item} is a personal skill. Put it in the registry first: skillset import --move ~/.claude/skills/<its folder>`,
        );
      }
    }
    if (builtin.includes(item)) {
      out.push({ kind: "builtinSkill", name: item });
      continue;
    }
    throw new UserError(
      `don't know "${item}": not a plugin id (name@marketplace), a connector ("claude.ai …"), a skill in the registry or a built-in skill. ` +
        "`skillset available` lists what you can add.",
    );
  }
  return out;
}

function mcpAddition(mcp: NonNullable<AddOptions["mcp"]>): Addition {
  if ((mcp.url === undefined) === (mcp.command === undefined || mcp.command.length === 0)) {
    throw new UserError("--mcp needs either --url <url> or -- <command> [args…]");
  }
  const spec: Omit<McpServerSpec, "requiredEnv"> & { requiredEnv?: string[] } =
    mcp.url !== undefined
      ? { type: "http", url: mcp.url }
      : { command: mcp.command![0]!, ...(mcp.command!.length > 1 ? { args: mcp.command!.slice(1) } : {}) };
  // ${VAR} references become required variables, so the manifest stays valid.
  const refs = requiredEnvRefs({ ...spec, requiredEnv: [] });
  if (refs.length > 0) spec.requiredEnv = refs;
  return { kind: "mcpServer", name: mcp.name, spec };
}

function describe(a: Addition): string {
  switch (a.kind) {
    case "skill":
      return `skill ${a.name} (${a.version})`;
    case "builtinSkill":
      return `built-in skill ${a.name}`;
    case "plugin":
    case "builtinPlugin":
      return `plugin ${a.id}`;
    case "connector":
      return `connector ${a.name}`;
    case "mcpServer":
      return `MCP server ${a.name}`;
  }
}

async function readRaw(projectDir: string): Promise<RawManifest> {
  const raw = await readJsonObject(join(projectDir, MANIFEST_FILE));
  if (raw === undefined) throw new UserError(`no ${MANIFEST_FILE} here: run \`skillset init\` first`);
  return raw;
}

async function writeValidated(projectDir: string, raw: RawManifest): Promise<void> {
  const parsed = parseManifest(raw);
  if (!parsed.ok) throw new UserError(`that would make ${MANIFEST_FILE} invalid:\n  - ${parsed.errors.join("\n  - ")}`);
  await writeJson(join(projectDir, MANIFEST_FILE), raw);
}

// --- init -----------------------------------------------------------------------

export interface InitOptions {
  /** Stop offering init in this project at session start. */
  dismiss?: boolean;
}

/** Drafts skillset.json from what the project already declares. Enforces nothing until install. */
export async function init(projectDir: string, machine: MachineEnv, options: InitOptions = {}): Promise<CommandResult> {
  if (options.dismiss) {
    await updateUserConfig(machine.configDir, (c) => ({
      ...c,
      initDismissed: [...new Set([...(c.initDismissed ?? []), projectDir])],
    }));
    return { exitCode: 0, lines: [`OK: skillset won't offer init in ${projectDir} again.`] };
  }
  if (await hasManifest(projectDir)) throw new UserError(`${MANIFEST_FILE} already exists here`);

  const config = await readUserConfig(machine.configDir);
  const draft: RawManifest = {};
  if (config.registry !== undefined) draft["registry"] = config.registry;
  draft["skills"] = {};
  draft["builtinSkills"] = [];

  // Plugins the project already turns on in its committed settings.
  const shared = await readJsonObject(join(projectDir, ".claude", "settings.json")).catch(() => undefined);
  const enabled = (shared?.["enabledPlugins"] ?? {}) as Record<string, unknown>;
  draft["plugins"] = Object.keys(enabled).filter((id) => enabled[id] === true && pluginName(id) !== SELF_PLUGIN);

  // MCP servers from the project's .mcp.json, with ${VAR}s declared as required.
  const mcp = await readJsonObject(join(projectDir, ".mcp.json")).catch(() => undefined);
  const servers: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries((mcp?.["mcpServers"] ?? {}) as Record<string, McpServerSpec>)) {
    const refs = requiredEnvRefs({ ...entry, requiredEnv: [] });
    servers[name] = refs.length > 0 ? { ...entry, requiredEnv: refs } : entry;
  }
  draft["mcpServers"] = servers;
  draft["connectors"] = [];
  await writeValidated(projectDir, draft);

  const own = await readProjectSkills(projectDir);
  const lines = [`wrote ${MANIFEST_FILE}:`, ...JSON.stringify(draft, null, 2).split("\n").map((l) => `  ${l}`), ""];
  if (own.length > 0) lines.push(`The project's own skills in .claude/skills stay available: ${own.join(", ")}`);
  if (config.registry === undefined) lines.push("No registry set: run `skillset setup` to use registry skills.");
  lines.push(
    "Nothing is enforced yet. Next: add what this project needs (`skillset available` lists it), then `skillset install`.",
  );
  return { exitCode: 0, lines };
}

