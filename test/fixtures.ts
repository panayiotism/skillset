// Shared test fixtures.

import type { Inventory } from "../src/domain/inventory.ts";
import { parseManifest, type Manifest } from "../src/domain/manifest.ts";

export function manifest(raw: object = {}): Manifest {
  const parsed = parseManifest(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

/** A typical machine, with made-up plugins, skills and connectors. */
export function inventory(overrides: Partial<Inventory> = {}): Inventory {
  return {
    claudeVersion: "2.1.345",
    personalSkills: ["my-checklist", "my-style-guide"],
    syncedSkills: ["anthropic-skills:pdf", "anthropic-skills:docx"],
    bundledSkills: ["code-review", "loop", "simplify"],
    builtinPluginSkills: ["doctor"],
    plugins: [
      { id: "gpu-cloud@gpu-cloud", scope: "user", builtin: false, version: "2.1.0",
        mcpServers: [{ name: "gpu-cloud", url: "https://mcp.gpu-cloud.example/" }] },
      { id: "ui-kit@ui-kit", scope: "user", builtin: false, version: "4.8.0", mcpServers: [] },
      { id: "team-tools@synced", scope: "synced", builtin: false, mcpServers: [] },
      { id: "cc-plugin-verbs@builtin", scope: "user", builtin: true, mcpServers: [] },
      { id: "cc-plugin-privacy@builtin", scope: "user", builtin: true, mcpServers: [] },
      { id: "skillset@skillset", scope: "user", builtin: false, mcpServers: [] },
    ],
    marketplaces: {
      "gpu-cloud": { source: "github", repo: "example/gpu-cloud" },
      "ui-kit": { source: "github", repo: "example/ui-kit" },
    },
    connectors: [
      { name: "claude.ai Mail", url: "https://mail.example.com/mcp" },
      { name: "claude.ai Media", url: "https://media.example.com/mcp" },
    ],
    ...overrides,
  };
}
