// Assembles the machine inventory from the individual readers.

import { homedir } from "node:os";
import { join } from "node:path";
import type { Inventory } from "../domain/inventory.ts";
import { realClaudeCli, type ClaudeCli } from "./claude-cli.ts";
import { readBuiltinSkills } from "./builtin-skills.ts";
import { parseConnectors, readMarketplaces, readPlugins } from "./plugins.ts";
import { readPersonalSkills, readSyncedSkills } from "./skills.ts";

/** Where things live on this machine; tests point these at fixtures. */
export interface MachineEnv {
  claudeDir: string;
  /** Probe results and registry mirrors. */
  cacheDir: string;
  /** The `local` registry and registry working copies. */
  dataDir: string;
  /** The user's skillset config (config.json). */
  configDir: string;
  cli: ClaudeCli;
}

export function defaultMachineEnv(): MachineEnv {
  const home = homedir();
  return {
    claudeDir: process.env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude"),
    cacheDir: join(process.env["XDG_CACHE_HOME"] ?? join(home, ".cache"), "skillset"),
    dataDir: join(process.env["XDG_DATA_HOME"] ?? join(home, ".local", "share"), "skillset"),
    configDir: join(process.env["XDG_CONFIG_HOME"] ?? join(home, ".config"), "skillset"),
    cli: realClaudeCli(),
  };
}

export interface InventoryOptions {
  /** `claude mcp list` takes a few seconds (it checks every server), so only when needed. */
  connectors: boolean;
}

export async function readInventory(env: MachineEnv, options: InventoryOptions): Promise<Inventory> {
  const version = await env.cli.version();
  const personalSkills = await readPersonalSkills(env.claudeDir);
  const [syncedSkills, plugins, marketplaces, builtin, connectors] = await Promise.all([
    readSyncedSkills(env.claudeDir),
    env.cli.pluginListJson().then(readPlugins),
    readMarketplaces(env.claudeDir),
    readBuiltinSkills(env.cli, env.cacheDir, version, personalSkills),
    options.connectors ? env.cli.mcpList().then(parseConnectors) : Promise.resolve([]),
  ]);
  return {
    claudeVersion: version,
    personalSkills,
    syncedSkills,
    bundledSkills: builtin.bundled,
    builtinPluginSkills: builtin.fromBuiltinPlugins,
    plugins,
    marketplaces,
    connectors,
  };
}
