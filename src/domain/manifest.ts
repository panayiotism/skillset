// The project manifest (skillset.json): what a project's agent may use.
// Pure: parsing and validation only, no I/O.

import { DEFAULT_REGISTRY, parseRegistrySource, SKILL_NAME } from "./registry-source.ts";

export const MANIFEST_FILE = "skillset.json";

/** An MCP server entry: the same shape as a `.mcp.json` entry, plus `requiredEnv`. */
export interface McpServerSpec {
  type?: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** Environment variables each machine must provide. Values are never committed. */
  requiredEnv: string[];
}

export interface Manifest {
  /** Where registry skills come from (see registry-source.ts). Absent: `local`. */
  registry?: string;
  /** Registry skill name → `latest`, a commit or a tag. */
  skills: Record<string, string>;
  /** Skills that ship with Claude Code or the claude.ai account to keep. */
  builtinSkills: string[];
  /** Claude Code's built-in plugins (`cc-plugin-*@builtin`) to keep. Absent: leave them all alone. */
  builtinPlugins?: string[];
  /** Whole plugins to keep, as `name@marketplace`. */
  plugins: string[];
  mcpServers: Record<string, McpServerSpec>;
  /** claude.ai connectors to keep, by display name (e.g. "claude.ai Mail"). */
  connectors: string[];
  /** MCP servers Claude Code adds by itself (e.g. claude-artifacts) to keep. */
  builtinMcpServers: string[];
}

export type ParseResult =
  | { ok: true; manifest: Manifest }
  | { ok: false; errors: string[] };

const TOP_LEVEL_KEYS = new Set([
  "$schema",
  "registry",
  "skills",
  "builtinSkills",
  "builtinPlugins",
  "plugins",
  "mcpServers",
  "connectors",
  "builtinMcpServers",
]);

const SERVER_KEYS = new Set(["type", "command", "args", "env", "url", "headers", "requiredEnv"]);
const PLUGIN_ID = /^[^@\s]+@[^@\s]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// ${NAME} or ${NAME:-default}; only the first form makes NAME required.
const ENV_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;

export function parseManifest(input: unknown): ParseResult {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ["the manifest must be a JSON object"] };
  }

  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.has(key)) errors.push(`unknown field "${key}"`);
  }

  const registry = optionalString(input, "registry", errors);
  const skills = stringMap(input, "skills", errors);
  const builtinSkills = stringList(input, "builtinSkills", errors) ?? [];
  const builtinPlugins = stringList(input, "builtinPlugins", errors);
  const plugins = stringList(input, "plugins", errors) ?? [];
  const connectors = stringList(input, "connectors", errors) ?? [];
  const builtinMcpServers = stringList(input, "builtinMcpServers", errors) ?? [];
  const mcpServers = parseServers(input["mcpServers"], errors);

  for (const id of plugins) {
    if (!PLUGIN_ID.test(id)) errors.push(`plugins: "${id}" must look like name@marketplace`);
  }
  for (const id of builtinPlugins ?? []) {
    if (!id.endsWith("@builtin")) errors.push(`builtinPlugins: "${id}" must end with @builtin`);
  }
  if (registry !== undefined) {
    const source = parseRegistrySource(registry);
    if ("error" in source) errors.push(source.error);
  }
  for (const name of Object.keys(skills)) {
    if (!SKILL_NAME.test(name)) errors.push(`skills: "${name}" isn't a valid skill folder name`);
  }

  if (errors.length > 0) return { ok: false, errors };

  const manifest: Manifest = {
    skills,
    builtinSkills,
    plugins,
    mcpServers,
    connectors,
    builtinMcpServers,
  };
  if (registry !== undefined) manifest.registry = registry;
  if (builtinPlugins !== undefined) manifest.builtinPlugins = builtinPlugins;
  return { ok: true, manifest };
}

function parseServers(value: unknown, errors: string[]): Record<string, McpServerSpec> {
  if (value === undefined) return {};
  if (!isObject(value)) {
    errors.push(`"mcpServers" must be an object`);
    return {};
  }
  const servers: Record<string, McpServerSpec> = {};
  for (const [name, raw] of Object.entries(value)) {
    const where = `mcpServers.${name}`;
    if (!isObject(raw)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    for (const key of Object.keys(raw)) {
      if (!SERVER_KEYS.has(key)) errors.push(`${where}: unknown field "${key}"`);
    }
    const spec: McpServerSpec = { requiredEnv: [] };
    const type = raw["type"];
    if (type !== undefined) {
      if (type === "stdio" || type === "http" || type === "sse") spec.type = type;
      else errors.push(`${where}.type must be "stdio", "http" or "sse"`);
    }
    const command = optionalString(raw, "command", errors, where);
    const url = optionalString(raw, "url", errors, where);
    const args = stringList(raw, "args", errors, where);
    const env = stringMapOrUndefined(raw, "env", errors, where);
    const headers = stringMapOrUndefined(raw, "headers", errors, where);
    const requiredEnv = stringList(raw, "requiredEnv", errors, where) ?? [];

    if (command !== undefined) spec.command = command;
    if (url !== undefined) spec.url = url;
    if (args !== undefined) spec.args = args;
    if (env !== undefined) spec.env = env;
    if (headers !== undefined) spec.headers = headers;
    spec.requiredEnv = requiredEnv;

    if ((command === undefined) === (url === undefined)) {
      errors.push(`${where} needs exactly one of "command" or "url"`);
    }
    for (const name of requiredEnv) {
      if (!ENV_NAME.test(name)) errors.push(`${where}.requiredEnv: "${name}" is not a valid variable name`);
    }
    for (const ref of requiredEnvRefs(spec)) {
      if (!requiredEnv.includes(ref)) {
        errors.push(`${where} uses \${${ref}} but doesn't list it in "requiredEnv"`);
      }
    }
    servers[name] = spec;
  }
  return servers;
}

/** Variables a server references without a default, so every machine must set them. */
export function requiredEnvRefs(spec: McpServerSpec): string[] {
  const texts = [
    spec.command,
    spec.url,
    ...(spec.args ?? []),
    ...Object.values(spec.env ?? {}),
    ...Object.values(spec.headers ?? {}),
  ].filter((t): t is string => t !== undefined);
  const found = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(ENV_REF)) {
      if (match[2] === undefined && match[1] !== undefined) found.add(match[1]);
    }
  }
  return [...found];
}

/** Whether a server runs as a local process (stdio) rather than at a URL. */
export function isLocalServer(spec: McpServerSpec): boolean {
  return spec.command !== undefined;
}

// --- small validators -------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(
  obj: Record<string, unknown>,
  key: string,
  errors: string[],
  where?: string,
): string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.length > 0) return value;
  errors.push(`${label(where, key)} must be a non-empty string`);
  return undefined;
}

function stringList(
  obj: Record<string, unknown>,
  key: string,
  errors: string[],
  where?: string,
): string[] | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0)) {
    const list = value as string[];
    const dupes = list.filter((v, i) => list.indexOf(v) !== i);
    if (dupes.length > 0) errors.push(`${label(where, key)} lists "${dupes[0]}" twice`);
    return list;
  }
  errors.push(`${label(where, key)} must be a list of non-empty strings`);
  return undefined;
}

function stringMap(obj: Record<string, unknown>, key: string, errors: string[]): Record<string, string> {
  return stringMapOrUndefined(obj, key, errors) ?? {};
}

function stringMapOrUndefined(
  obj: Record<string, unknown>,
  key: string,
  errors: string[],
  where?: string,
): Record<string, string> | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (isObject(value) && Object.values(value).every((v) => typeof v === "string" && v.length > 0)) {
    return value as Record<string, string>;
  }
  errors.push(`${label(where, key)} must be an object of non-empty strings`);
  return undefined;
}

function label(where: string | undefined, key: string): string {
  return where === undefined ? `"${key}"` : `${where}.${key}`;
}

/** The registry a manifest resolves against. */
export function registryOf(manifest: Manifest): string {
  return manifest.registry ?? DEFAULT_REGISTRY;
}
