// Manifest + machine inventory → the Claude Code settings that enforce it.
// Pure. Each rule notes the test case that showed Claude Code honours it
// (tested against Claude Code 2.1.345).

import { isLocalServer, type Manifest, type McpServerSpec } from "../domain/manifest.ts";
import { pluginMarketplace, pluginName, type Inventory } from "../domain/inventory.ts";

/** MCP servers Claude Code adds by itself. The allowlist doesn't catch them (T3). */
export const HOST_MCP_SERVERS = ["claude-artifacts"];

/** This tool's own plugin always stays on. */
export const SELF_PLUGIN = "skillset";

/** Keys this tool owns in the committed `.claude/settings.json`. */
export const SHARED_KEYS = [
  "enabledPlugins",
  "extraKnownMarketplaces",
  "disableBundledSkills",
  "disableClaudeAiConnectors",
  "allowedMcpServers",
  "deniedMcpServers",
  "enabledMcpjsonServers",
] as const;

/** Keys this tool owns in the git-ignored `.claude/settings.local.json`. */
export const LOCAL_KEYS = ["skillOverrides", "enabledPlugins"] as const;

/** Owned key → value. `undefined` means "remove the key". */
export type SettingsPatch = Record<string, unknown>;

export type McpServerEntry = Omit<McpServerSpec, "requiredEnv">;

export interface CompileInput {
  manifest: Manifest;
  inventory: Inventory;
  /** Skills the project itself keeps in .claude/skills (not from the registry). */
  projectSkills: string[];
}

export interface CompileOutput {
  /** Same on every machine: committed. */
  shared: SettingsPatch;
  /** Names things only this machine has: git-ignored. */
  local: SettingsPatch;
  /** The whole `.mcp.json`. */
  mcpJson: { mcpServers: Record<string, McpServerEntry> };
  /** Connector name → URL, for the lockfile. */
  connectorUrls: Record<string, string>;
  warnings: string[];
}

type AllowEntry = { serverName: string } | { serverUrl: string } | { serverCommand: string[] };

export function compile({ manifest, inventory, projectSkills }: CompileInput): CompileOutput {
  const warnings: string[] = [];
  const installed = new Map(inventory.plugins.map((p) => [p.id, p]));

  // --- plugins: listed on (shared), everything else off (local). Cases 01, 04.
  const keptBuiltins = manifest.builtinPlugins;
  const sharedPlugins: Record<string, boolean> = {};
  for (const id of manifest.plugins) {
    sharedPlugins[id] = true;
    if (!installed.has(id)) warnings.push(`plugin ${id} isn't installed on this machine`);
  }
  const localPlugins: Record<string, boolean> = {};
  for (const plugin of inventory.plugins) {
    if (manifest.plugins.includes(plugin.id)) continue;
    if (pluginName(plugin.id) === SELF_PLUGIN) continue;
    if (plugin.builtin && (keptBuiltins === undefined || keptBuiltins.includes(plugin.id))) continue;
    localPlugins[plugin.id] = false;
  }

  // skillset itself, so teammates get it on their first interactive session (T5, T5b).
  // Only when installed from a marketplace others can reach (not --plugin-dir).
  const self = inventory.plugins.find(
    (p) => pluginName(p.id) === SELF_PLUGIN && inventory.marketplaces[pluginMarketplace(p.id)] !== undefined,
  );
  const sharedIds = [...manifest.plugins];
  if (self !== undefined) {
    sharedPlugins[self.id] = true;
    sharedIds.push(self.id);
  }

  // Marketplaces of listed plugins, so teammates get them (T5, T5b).
  const marketplaces: Record<string, unknown> = {};
  for (const id of sharedIds) {
    const market = pluginMarketplace(id);
    if (market === "synced" || market === "builtin") continue;
    const source = inventory.marketplaces[market];
    if (source === undefined) warnings.push(`marketplace "${market}" for ${id} isn't known on this machine`);
    else marketplaces[market] = { source };
  }

  // --- skills. Cases 01, 04, 07, 08, 09, 12.
  const registrySkills = Object.keys(manifest.skills);
  const overrides: Record<string, string> = {};
  for (const name of inventory.personalSkills) {
    if (registrySkills.includes(name)) {
      // A personal copy hides the project's copy, and "off" would hide both (08, 09).
      warnings.push(`personal skill "${name}" (~/.claude/skills) hides the registry copy this project pins`);
      continue;
    }
    if (projectSkills.includes(name)) continue;
    overrides[name] = "off";
  }
  for (const name of inventory.syncedSkills) {
    if (!manifest.builtinSkills.includes(name)) overrides[name] = "off";
  }
  const keepAnyBundled = manifest.builtinSkills.some((s) => inventory.bundledSkills.includes(s));
  if (keepAnyBundled) {
    // "on" can't override disableBundledSkills (07), so turn the others off one by one (12).
    for (const name of inventory.bundledSkills) {
      if (!manifest.builtinSkills.includes(name)) overrides[name] = "off";
    }
  }
  const knownBuiltin = new Set([...inventory.bundledSkills, ...inventory.syncedSkills]);
  for (const name of manifest.builtinSkills) {
    if (!knownBuiltin.has(name)) warnings.push(`builtin skill "${name}" isn't available on this machine`);
  }

  // --- MCP servers. Cases 05, 10, 11, 13, 20, 23, 24, 28, 29; T3b.
  const listedPluginServers = manifest.plugins.flatMap((id) => installed.get(id)?.mcpServers ?? []);
  // Once any command entry exists, every local server must be listed by command (20).
  const commandMode = listedPluginServers.some((s) => s.command !== undefined);
  const allow: AllowEntry[] = [];
  for (const [name, spec] of Object.entries(manifest.mcpServers)) {
    allow.push(allowEntryFor(name, spec, commandMode));
  }
  for (const server of listedPluginServers) {
    if (server.url !== undefined) allow.push({ serverUrl: server.url });
    else if (server.command !== undefined) allow.push({ serverCommand: server.command });
  }
  const connectorUrls: Record<string, string> = {};
  for (const name of manifest.connectors) {
    const connector = inventory.connectors.find((c) => c.name === name);
    if (connector === undefined) {
      warnings.push(`connector "${name}" isn't connected on this machine`);
      continue;
    }
    connectorUrls[name] = connector.url;
    allow.push({ serverUrl: connector.url });
  }
  const denied = HOST_MCP_SERVERS.filter((s) => !manifest.builtinMcpServers.includes(s)).map(
    (serverName) => ({ serverName }),
  );

  const shared: SettingsPatch = {
    enabledPlugins: nonEmpty(sharedPlugins),
    extraKnownMarketplaces: nonEmpty(marketplaces),
    disableBundledSkills: keepAnyBundled ? undefined : true,
    disableClaudeAiConnectors: manifest.connectors.length === 0 ? true : undefined,
    // Always present: an empty list allows nothing, an absent one allows everything.
    allowedMcpServers: dedupe(allow),
    deniedMcpServers: denied.length > 0 ? denied : undefined,
    enabledMcpjsonServers: nonEmptyList(Object.keys(manifest.mcpServers)),
  };
  const local: SettingsPatch = {
    skillOverrides: nonEmpty(sortKeys(overrides)),
    enabledPlugins: nonEmpty(sortKeys(localPlugins)),
  };

  const mcpServers: Record<string, McpServerEntry> = {};
  for (const [name, spec] of Object.entries(manifest.mcpServers)) {
    const { requiredEnv: _requiredEnv, ...entry } = spec;
    mcpServers[name] = entry;
  }

  return { shared, local, mcpJson: { mcpServers }, connectorUrls, warnings };
}

function allowEntryFor(name: string, spec: McpServerSpec, commandMode: boolean): AllowEntry {
  if (!isLocalServer(spec)) return { serverUrl: spec.url as string };
  // Unexpanded ${VAR} commands match too (28, 29), so this stays machine-independent.
  if (commandMode) return { serverCommand: [spec.command as string, ...(spec.args ?? [])] };
  return { serverName: name };
}

function nonEmpty<T extends object>(obj: T): T | undefined {
  return Object.keys(obj).length > 0 ? obj : undefined;
}

function nonEmptyList<T>(list: T[]): T[] | undefined {
  return list.length > 0 ? list : undefined;
}

function sortKeys<T>(obj: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

function dedupe(entries: AllowEntry[]): AllowEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const key = JSON.stringify(e);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
