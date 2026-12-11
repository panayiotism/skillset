// `skillset hook session-start`: run by the plugin's SessionStart hook. Must be
// fast and must never break a session: it reads files, maybe starts a
// background install, and tells the agent what it should offer the user.
// Hook output added as additionalContext reaches the agent (case 31).

import { access } from "node:fs/promises";
import { join } from "node:path";
import { readUserConfig } from "../apply/user-config.ts";
import { isSetUp } from "../domain/user-config.ts";
import { PROBE_ENV } from "../inventory/claude-cli.ts";
import type { MachineEnv } from "../inventory/inventory.ts";
import { hasManifest } from "./project.ts";
import { startBackgroundInstall, syncDecision } from "./sync.ts";

export interface HookInput {
  cwd?: string;
  source?: string;
}

export interface HookDeps {
  env: Record<string, string | undefined>;
  startBackgroundInstall: (projectDir: string) => void;
}

export const MANAGED_NOTE =
  "This project's skills, MCP servers and plugins are managed by skillset (skillset.json): only those load here. " +
  "If a task needs one that isn't available, don't work around it. Tell the user, and offer to add it with " +
  "`skillset add <name>` (`skillset available` lists what can be added, `skillset search <words>` searches the skills registry).";

/** Returns the hook's stdout: JSON with additionalContext, or "" for nothing to say. */
export async function sessionStart(
  input: HookInput,
  machine: MachineEnv,
  deps: HookDeps = { env: process.env, startBackgroundInstall },
): Promise<string> {
  if (deps.env[PROBE_ENV]) return ""; // skillset's own probe sessions
  const projectDir = deps.env["CLAUDE_PROJECT_DIR"] ?? input.cwd;
  if (projectDir === undefined) return "";
  const config = await readUserConfig(machine.configDir);
  const notes: string[] = [];

  if (!isSetUp(config) && !config.setupDismissed) {
    notes.push(
      "skillset (the plugin that pins which skills, MCP servers and plugins Claude may use per project) isn't set up on this machine. " +
        "At a natural point early on, offer the user `/skillset:setup` in one sentence. If they decline, run `skillset setup --dismiss`.",
    );
  }

  if (await hasManifest(projectDir)) {
    notes.push(MANAGED_NOTE);
    const decision = await syncDecision(projectDir, machine);
    if (decision.action === "install") deps.startBackgroundInstall(projectDir);
    if (decision.action === "report") {
      notes.push(
        "The last `skillset install` in this project failed. Tell the user and offer to fix it:\n" +
          decision.lines.map((l) => `  ${l}`).join("\n"),
      );
    }
  } else if ((await isGitRepo(projectDir)) && !config.initDismissed?.includes(projectDir)) {
    notes.push(
      "This project has no skillset.json, so every installed skill, MCP server and plugin loads here. " +
        "At a natural point early on, offer the user `/skillset:init` in one sentence (it pins what this project needs and switches off the rest). " +
        "If they decline, run `skillset init --dismiss`.",
    );
  }

  if (notes.length === 0) return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: notes.join("\n\n") },
  });
}

async function isGitRepo(dir: string): Promise<boolean> {
  return access(join(dir, ".git")).then(() => true, () => false);
}
