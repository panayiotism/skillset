// Edits to a manifest's raw JSON, keeping its other fields and their order.
// Pure: `add` and `remove` return a new object; the caller validates and writes it.

import type { McpServerSpec } from "./manifest.ts";

export type RawManifest = Record<string, unknown>;

export type Addition =
  | { kind: "skill"; name: string; version: string }
  | { kind: "builtinSkill"; name: string }
  | { kind: "plugin"; id: string }
  | { kind: "builtinPlugin"; id: string }
  | { kind: "connector"; name: string }
  | { kind: "mcpServer"; name: string; spec: Omit<McpServerSpec, "requiredEnv"> & { requiredEnv?: string[] } };

const LIST_FIELD = {
  builtinSkill: "builtinSkills",
  plugin: "plugins",
  builtinPlugin: "builtinPlugins",
  connector: "connectors",
} as const;

export function add(raw: RawManifest, item: Addition): RawManifest {
  const next = structuredClone(raw);
  switch (item.kind) {
    case "skill":
      next["skills"] = { ...asMap(next["skills"]), [item.name]: item.version };
      break;
    case "mcpServer":
      next["mcpServers"] = { ...asMap(next["mcpServers"]), [item.name]: item.spec };
      break;
    default: {
      const field = LIST_FIELD[item.kind];
      const value = "id" in item ? item.id : item.name;
      const list = asList(next[field]);
      if (!list.includes(value)) next[field] = [...list, value];
    }
  }
  return next;
}

/** Removes a name from every field that has it. Returns the fields it was removed from. */
export function remove(raw: RawManifest, name: string): { manifest: RawManifest; removedFrom: string[] } {
  const next = structuredClone(raw);
  const removedFrom: string[] = [];
  for (const field of ["skills", "mcpServers"]) {
    const map = asMap(next[field]);
    if (name in map) {
      delete map[name];
      next[field] = map;
      removedFrom.push(field);
    }
  }
  for (const field of Object.values(LIST_FIELD)) {
    const list = asList(next[field]);
    if (list.includes(name)) {
      next[field] = list.filter((v) => v !== name);
      removedFrom.push(field);
    }
  }
  return { manifest: next, removedFrom };
}

function asMap(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...(value as object) } : {};
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}
