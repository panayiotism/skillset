// A throwaway machine for command tests: temp folders and a fake `claude`.

import { join } from "node:path";
import type { ClaudeCli } from "../src/inventory/claude-cli.ts";
import type { MachineEnv } from "../src/inventory/inventory.ts";
import { tempDir } from "./git-fixtures.ts";

export function fakeCli(): ClaudeCli {
  return {
    version: async () => "2.1.345",
    pluginListJson: async () => [],
    mcpList: async () => "",
    probe: async (_cwd, extra) => ({
      version: "2.1.345",
      skills: (extra as { disableBundledSkills?: boolean } | undefined)?.disableBundledSkills
        ? ["doctor"]
        : ["code-review", "simplify", "doctor"],
      plugins: [],
      mcpServers: [],
    }),
  };
}

export async function fakeMachine(): Promise<MachineEnv> {
  const root = await tempDir("skillset-machine-");
  return {
    claudeDir: join(root, "claude"),
    cacheDir: join(root, "cache"),
    dataDir: join(root, "data"),
    configDir: join(root, "config"),
    cli: fakeCli(),
  };
}
