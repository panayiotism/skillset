// Installed plugins (from `claude plugin list --json`), their MCP servers, and
// known marketplaces.

import { join } from "node:path";
import type { Connector, InstalledPlugin, PluginMcpServer } from "../domain/inventory.ts";
import { readJsonObject, type JsonObject } from "../apply/json-file.ts";

export async function readPlugins(listJson: unknown): Promise<InstalledPlugin[]> {
  if (!Array.isArray(listJson)) throw new Error("`claude plugin list --json` didn't return a list");
  const byId = new Map<string, InstalledPlugin>();
  for (const raw of listJson as JsonObject[]) {
    const id = raw["id"];
    if (typeof id !== "string" || byId.has(id)) continue; // a plugin can be installed in several scopes
    const installPath = typeof raw["installPath"] === "string" ? raw["installPath"] : null;
    const plugin: InstalledPlugin = {
      id,
      scope: String(raw["scope"] ?? ""),
      builtin: id.endsWith("@builtin"),
      mcpServers: installPath === null ? [] : await readPluginServers(installPath),
    };
    if (typeof raw["version"] === "string") plugin.version = raw["version"];
    byId.set(id, plugin);
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** MCP servers a plugin declares, in `.mcp.json` or under `mcpServers` in plugin.json. */
export async function readPluginServers(installPath: string): Promise<PluginMcpServer[]> {
  const sources: unknown[] = [];
  const mcpJson = await readJsonObject(join(installPath, ".mcp.json")).catch(() => undefined);
  if (mcpJson !== undefined) sources.push(mcpJson["mcpServers"] ?? mcpJson);
  const manifest = await readJsonObject(join(installPath, ".claude-plugin", "plugin.json")).catch(
    () => undefined,
  );
  const declared = manifest?.["mcpServers"];
  if (typeof declared === "string") {
    const file = await readJsonObject(join(installPath, declared)).catch(() => undefined);
    if (file !== undefined) sources.push(file["mcpServers"] ?? file);
  } else if (declared !== undefined) {
    sources.push(declared);
  }

  const servers = new Map<string, PluginMcpServer>();
  for (const source of sources) {
    if (typeof source !== "object" || source === null) continue;
    for (const [name, raw] of Object.entries(source as JsonObject)) {
      const spec = raw as JsonObject;
      if (typeof spec["url"] === "string") {
        servers.set(name, { name, url: spec["url"] });
      } else if (typeof spec["command"] === "string") {
        const args = Array.isArray(spec["args"]) ? spec["args"].map(String) : [];
        servers.set(name, { name, command: [spec["command"], ...args] });
      }
    }
  }
  return [...servers.values()];
}

/** Marketplace name → its stored `source`, from known_marketplaces.json. */
export async function readMarketplaces(claudeDir: string): Promise<Record<string, unknown>> {
  const known = await readJsonObject(join(claudeDir, "plugins", "known_marketplaces.json"));
  const result: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(known ?? {})) {
    const source = (entry as JsonObject | null)?.["source"];
    if (source !== undefined) result[name] = source;
  }
  return result;
}

/** Connectors from `claude mcp list` lines like "claude.ai Mail: https://… - ✔ Connected". */
export function parseConnectors(mcpListOutput: string): Connector[] {
  const connectors: Connector[] = [];
  for (const line of mcpListOutput.split("\n")) {
    const match = /^(claude\.ai [^:]+): (\S+) - /.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      connectors.push({ name: match[1], url: match[2] });
    }
  }
  return connectors;
}
