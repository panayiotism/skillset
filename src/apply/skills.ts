// Installs pinned registry skills into .claude/skills/<name>/, like npm filling
// node_modules. Folders are git-ignored, so each one is checked against what
// skillset last wrote there: an edited or foreign folder is never replaced
// without `force` (skills are edited in the registry, not in projects).

import { mkdir, rename, rm, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import type { SkillPin } from "../domain/lockfile.ts";
import { treeHash } from "../inventory/tree-hash.ts";

export const SKILLS_PATH = ".claude/skills";
/** Keeps .claude/skills/ in git even when every skill in it is ignored (cases 17, 21). */
export const PLACEHOLDER = ".claude/skills/.gitkeep";

export interface TreeExporter {
  exportTree(tree: string, dest: string): Promise<void>;
}

export type SkillAction =
  | { kind: "install" | "replace"; name: string; tree: string }
  | { kind: "remove"; name: string }
  | { kind: "keep"; name: string; tree: string };

export interface SkillPlan {
  actions: SkillAction[];
  conflicts: string[];
}

/**
 * Decides what to do with each skill folder. Reads the disk, writes nothing.
 * `installed` is what skillset last installed: name → tree hash.
 */
export async function planSkills(
  projectDir: string,
  pins: Record<string, SkillPin>,
  installed: Record<string, string>,
): Promise<SkillPlan> {
  const actions: SkillAction[] = [];
  const conflicts: string[] = [];
  const dirOf = (name: string) => join(projectDir, SKILLS_PATH, name);

  for (const [name, pin] of Object.entries(pins).sort(([a], [b]) => a.localeCompare(b))) {
    const current = await treeHash(dirOf(name));
    const ours = installed[name];
    if (current === pin.tree) {
      actions.push({ kind: "keep", name, tree: pin.tree });
    } else if (current === undefined) {
      actions.push({ kind: "install", name, tree: pin.tree });
    } else if (ours !== undefined && current === ours) {
      actions.push({ kind: "replace", name, tree: pin.tree });
    } else {
      actions.push({ kind: "replace", name, tree: pin.tree });
      conflicts.push(
        ours !== undefined
          ? `${SKILLS_PATH}/${name}/ was edited since skillset installed it. Make the change in the registry instead, or pass --force to discard it.`
          : `${SKILLS_PATH}/${name}/ already exists and skillset didn't install it. Rename or remove it, or pass --force to replace it with the registry copy.`,
      );
    }
  }
  for (const [name, tree] of Object.entries(installed)) {
    if (name in pins) continue;
    const current = await treeHash(dirOf(name));
    if (current === undefined) continue;
    actions.push({ kind: "remove", name });
    if (current !== tree) {
      conflicts.push(`${SKILLS_PATH}/${name}/ was removed from skillset.json but edited by hand. Pass --force to delete it anyway.`);
    }
  }
  return { actions, conflicts };
}

/** Carries out a plan. Returns name → tree hash of every skill now installed. */
export async function applySkills(
  projectDir: string,
  plan: SkillPlan,
  registry: TreeExporter,
): Promise<Record<string, string>> {
  const root = join(projectDir, SKILLS_PATH);
  await mkdir(root, { recursive: true });
  await ensurePlaceholder(join(projectDir, PLACEHOLDER));
  const installed: Record<string, string> = {};
  for (const action of plan.actions) {
    const dest = join(root, action.name);
    if (action.kind === "remove") {
      await rm(dest, { recursive: true, force: true });
      continue;
    }
    if (action.kind !== "keep") {
      // Export next to the target, check it, then swap it in.
      const staging = join(root, `.skillset-staging-${action.name}`);
      await rm(staging, { recursive: true, force: true });
      await registry.exportTree(action.tree, staging);
      const got = await treeHash(staging);
      if (got !== action.tree) {
        await rm(staging, { recursive: true, force: true });
        throw new Error(`exporting ${action.name} gave tree ${got ?? "(empty)"}, expected ${action.tree}`);
      }
      await rm(dest, { recursive: true, force: true });
      await rename(staging, dest);
    }
    installed[action.name] = action.tree;
  }
  return installed;
}

async function ensurePlaceholder(path: string): Promise<void> {
  try {
    await access(path);
  } catch {
    await writeFile(path, "", "utf8");
  }
}
