// `skillset setup`: choose this machine's skills registry, creating it if asked.
// With no options it reports where setup stands, for the /skillset:setup skill.

import { join } from "node:path";
import { readUserConfig, updateUserConfig } from "../apply/user-config.ts";
import { parseRegistrySource } from "../domain/registry-source.ts";
import type { MachineEnv } from "../inventory/inventory.ts";
import { readPersonalSkills } from "../inventory/skills.ts";
import { ghAvailable, ghCreatePrivateRepo } from "../registry/gh.ts";
import {
  createRegistry,
  localRegistryPath,
  openRegistry,
  remoteExists,
  seedRemote,
} from "../registry/registry.ts";
import { gitMaybe } from "../registry/git.ts";
import type { CommandResult } from "./install.ts";
import { UserError } from "./project.ts";
import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

export interface SetupOptions {
  registry?: string;
  /** Create the GitHub repo (private) if it doesn't exist. */
  create?: boolean;
  /** Stop offering setup at session start. */
  dismiss?: boolean;
}

export async function setup(machine: MachineEnv, options: SetupOptions): Promise<CommandResult> {
  if (options.dismiss) {
    await updateUserConfig(machine.configDir, (c) => ({ ...c, setupDismissed: true }));
    return { exitCode: 0, lines: ["OK: skillset won't offer setup again. Run `skillset setup` any time."] };
  }
  if (options.registry === undefined) return status(machine);

  const source = parseRegistrySource(options.registry);
  if ("error" in source) throw new UserError(source.error);
  const lines: string[] = [];

  switch (source.kind) {
    case "local": {
      const path = localRegistryPath(machine);
      if (await exists(path)) lines.push(`Using the local registry at ${path}`);
      else {
        await createRegistry(path);
        lines.push(`Created the local registry at ${path}`);
      }
      break;
    }
    case "git-path":
      if (!(await exists(source.path))) throw new UserError(`${source.path} doesn't exist`);
      break;
    case "github":
    case "git-url": {
      if (!(await remoteExists(source.url))) {
        if (source.kind !== "github" || !options.create) {
          throw new UserError(
            `can't read ${source.url}: it doesn't exist or this machine has no access.` +
              (source.kind === "github" ? " Pass --create to create it as a private repo with gh." : ""),
          );
        }
        if (!(await ghAvailable())) {
          throw new UserError("creating the repo needs the GitHub CLI, signed in: install gh, then run `gh auth login`");
        }
        await ghCreatePrivateRepo(`${source.owner}/${source.repo}`, "Claude Code skills, pinned per project with skillset");
        lines.push(`Created the private GitHub repo ${source.owner}/${source.repo}`);
      }
      // A new or empty repo gets the registry layout and a first commit.
      if ((await gitMaybe(["ls-remote", "--heads", source.url])) === "") {
        await seedRemote(source.url, join(await mkdtemp(join(tmpdir(), "skillset-seed-")), "registry"));
        lines.push(`Added the registry layout (skills/, README.md) to ${source.spec}`);
      }
      break;
    }
  }
  const registry = await openRegistry(source.spec, machine);
  await registry.refresh();
  const head = await registry.head();
  const skills = await registry.listSkills(head);
  await updateUserConfig(machine.configDir, (c) => {
    const { setupDismissed: _dismissed, ...rest } = c;
    return { ...rest, registry: source.spec };
  });
  lines.push(`Registry set to ${source.spec} (${skills.length} skill(s)).`);
  lines.push(...(await personalSkillsHint(machine)));
  return { exitCode: 0, lines };
}

async function status(machine: MachineEnv): Promise<CommandResult> {
  const config = await readUserConfig(machine.configDir);
  const lines = [`Registry: ${config.registry ?? "not set"}`];
  const local = localRegistryPath(machine);
  lines.push(`Local registry (${local}): ${(await exists(local)) ? "exists" : "not created"}`);
  lines.push(`GitHub CLI: ${(await ghAvailable()) ? "signed in" : "not available or not signed in"}`);
  const login = await gitMaybe(["config", "--get", "user.name"]);
  lines.push(`git user: ${login ?? "not set (needed to commit to the registry)"}`);
  lines.push(...(await personalSkillsHint(machine)));
  return { exitCode: 0, lines };
}

async function personalSkillsHint(machine: MachineEnv): Promise<string[]> {
  const personal = await readPersonalSkills(machine.claudeDir);
  if (personal.length === 0) return ["Personal skills in ~/.claude/skills: none"];
  return [
    `Personal skills in ~/.claude/skills (${personal.length}): ${personal.join(", ")}`,
    "  Move them into the registry with: skillset import --move <folder>…",
  ];
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

