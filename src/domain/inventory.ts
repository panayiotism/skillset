// What is on this machine: everything a session could load if nothing hid it.
// Pure types; the readers that fill them live in src/inventory/.

export interface PluginMcpServer {
  name: string;
  /** Remote servers. */
  url?: string;
  /** Local servers: the full argv, as written in the plugin (unexpanded). */
  command?: string[];
}

export interface InstalledPlugin {
  /** `name@marketplace`, `name@synced` or `name@builtin`. */
  id: string;
  /** Claude Code's scope: user, project, local, synced. */
  scope: string;
  builtin: boolean;
  version?: string;
  mcpServers: PluginMcpServer[];
}

export interface Connector {
  /** As Claude Code shows it, e.g. "claude.ai Mail". */
  name: string;
  url: string;
}

export interface Inventory {
  claudeVersion: string;
  /** Skills in ~/.claude/skills. */
  personalSkills: string[];
  /** Skills synced from claude.ai, with their prefix, e.g. "anthropic-skills:pdf". */
  syncedSkills: string[];
  /** Skills built into Claude Code itself (e.g. simplify, loop). */
  bundledSkills: string[];
  /** Unprefixed skills that come from Claude Code's built-in plugins (e.g. doctor). */
  builtinPluginSkills: string[];
  plugins: InstalledPlugin[];
  /** Known marketplaces: name → the `source` object Claude Code stores. */
  marketplaces: Record<string, unknown>;
  connectors: Connector[];
}

/** Plugin name from an id: "gpu-cloud@gpu-cloud" → "gpu-cloud". */
export function pluginName(id: string): string {
  const at = id.lastIndexOf("@");
  return at === -1 ? id : id.slice(0, at);
}

/** Marketplace from an id: "gpu-cloud@gpu-cloud" → "gpu-cloud". */
export function pluginMarketplace(id: string): string {
  const at = id.lastIndexOf("@");
  return at === -1 ? "" : id.slice(at + 1);
}
