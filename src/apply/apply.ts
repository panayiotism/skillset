// Writes a compile result into a project: the two settings files, .mcp.json,
// the pinned registry skills and the .gitignore block. Only keys this tool owns are touched, and values someone
// changed by hand since the last run are not overwritten without `force`.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LOCAL_KEYS, SHARED_KEYS, type CompileOutput, type SettingsPatch } from "../compile/compile.ts";
import type { SkillPin } from "../domain/lockfile.ts";
import { hashOf, readJsonObject, writeJson, type JsonObject } from "./json-file.ts";
import { applySkills, planSkills, SKILLS_PATH, type SkillAction, type TreeExporter } from "./skills.ts";

export const PATHS = {
  shared: ".claude/settings.json",
  local: ".claude/settings.local.json",
  mcp: ".mcp.json",
  state: ".claude/skillset.state.json",
  /** The last install's outcome and fingerprint, read by the session hook. */
  sync: ".claude/skillset.sync.json",
  syncLock: ".claude/skillset.sync.lock",
  gitignore: ".gitignore",
} as const;

/** Per-machine record of what this tool last wrote (git-ignored). */
interface State {
  stateVersion: 1;
  written: Partial<Record<"shared" | "local" | "mcp", string>>;
  /** Registry skills installed in .claude/skills: name → tree hash. */
  skills?: Record<string, string>;
}

export interface ApplyOptions {
  force?: boolean;
  /** The registry skills to install. Absent: leave .claude/skills alone. */
  skills?: { pins: Record<string, SkillPin>; registry: TreeExporter };
}

export interface FileReport {
  path: string;
  changed: boolean;
}

export type ApplyResult =
  | { ok: true; files: FileReport[]; skills: SkillAction[]; notes: string[] }
  | { ok: false; conflicts: string[] };

export async function applyToProject(
  projectDir: string,
  output: CompileOutput,
  options: ApplyOptions = {},
): Promise<ApplyResult> {
  const at = (p: string) => join(projectDir, p);
  const state = (await readJsonObject(at(PATHS.state))) as State | undefined;
  const written = state?.written ?? {};

  const shared = (await readJsonObject(at(PATHS.shared))) ?? {};
  const local = (await readJsonObject(at(PATHS.local))) ?? {};
  const mcp = await readJsonObject(at(PATHS.mcp));

  // 1. Refuse to clobber hand edits, unless forced.
  const conflicts: string[] = [];
  const notes: string[] = [];
  checkEdited(PATHS.shared, owned(shared, SHARED_KEYS), written.shared, conflicts);
  checkEdited(PATHS.local, owned(local, LOCAL_KEYS), written.local, conflicts);
  if (mcp !== undefined) {
    if (written.mcp !== undefined) {
      checkEdited(PATHS.mcp, mcp, written.mcp, conflicts);
    } else {
      // First run: servers already in .mcp.json that the manifest doesn't list would be lost.
      const existing = Object.keys((mcp["mcpServers"] as JsonObject | undefined) ?? {});
      const lost = existing.filter((name) => !(name in output.mcpJson.mcpServers));
      if (lost.length > 0) {
        conflicts.push(
          `${PATHS.mcp} has servers skillset.json doesn't list: ${lost.join(", ")}. ` +
            `Add them to "mcpServers" in skillset.json, or pass --force to drop them.`,
        );
      }
    }
  }
  const skillPlan = options.skills
    ? await planSkills(projectDir, options.skills.pins, state?.skills ?? {})
    : undefined;
  conflicts.push(...(skillPlan?.conflicts ?? []));
  if (conflicts.length > 0 && !options.force) return { ok: false, conflicts };
  if (conflicts.length > 0) notes.push(...conflicts.map((c) => `overwritten (--force): ${c}`));

  // 2. Write.
  const newShared = mergeOwned(shared, output.shared, SHARED_KEYS);
  const newLocal = mergeOwned(local, output.local, LOCAL_KEYS);
  const files: FileReport[] = [
    await writeIfChanged(at(PATHS.shared), PATHS.shared, shared, newShared),
    await writeIfChanged(at(PATHS.local), PATHS.local, local, newLocal),
    await writeIfChanged(at(PATHS.mcp), PATHS.mcp, mcp ?? {}, output.mcpJson),
  ];
  let installedSkills = state?.skills ?? {};
  if (skillPlan !== undefined && options.skills !== undefined) {
    installedSkills = await applySkills(projectDir, skillPlan, options.skills.registry);
  }
  const gitignoreChanged = await ensureGitignoreBlock(at(PATHS.gitignore), Object.keys(installedSkills));
  files.push({ path: PATHS.gitignore, changed: gitignoreChanged });

  const newState: State = {
    stateVersion: 1,
    written: {
      shared: hashOf(owned(newShared, SHARED_KEYS)),
      local: hashOf(owned(newLocal, LOCAL_KEYS)),
      mcp: hashOf(output.mcpJson),
    },
    skills: installedSkills,
  };
  await writeJson(at(PATHS.state), newState);
  return { ok: true, files, skills: skillPlan?.actions ?? [], notes };
}

/** Replaces the owned keys of a settings object; `undefined` removes a key. */
export function mergeOwned(
  existing: JsonObject,
  patch: SettingsPatch,
  ownedKeys: readonly string[],
): JsonObject {
  const result: JsonObject = { ...existing };
  for (const key of ownedKeys) {
    const value = patch[key];
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

function owned(obj: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
}

function checkEdited(
  path: string,
  current: unknown,
  lastWritten: string | undefined,
  conflicts: string[],
): void {
  if (lastWritten === undefined) return;
  if (hashOf(current) !== lastWritten) {
    conflicts.push(`${path} was edited by hand since skillset last wrote it (keys skillset owns)`);
  }
}

async function writeIfChanged(
  absPath: string,
  path: string,
  before: unknown,
  after: unknown,
): Promise<FileReport> {
  // Key order counts: rewriting a file only to reorder it would be noise, but
  // mergeOwned keeps existing keys in place, so equal content means equal text.
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  if (changed) await writeJson(absPath, after);
  return { path, changed };
}

const BLOCK_START = "# >>> skillset (managed) >>>";
const BLOCK_END = "# <<< skillset <<<";
const IGNORED = [PATHS.local, PATHS.state, PATHS.sync, PATHS.syncLock];

/** Reads the names of the registry skills skillset last installed in a project. */
export async function installedSkills(projectDir: string): Promise<Record<string, string>> {
  const state = (await readJsonObject(join(projectDir, PATHS.state))) as State | undefined;
  return state?.skills ?? {};
}

/** Keeps one marked block in .gitignore for the files that are per machine. */
export async function ensureGitignoreBlock(absPath: string, skills: string[] = []): Promise<boolean> {
  let text = "";
  try {
    text = await readFile(absPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const skillDirs = [...skills].sort().map((name) => `${SKILLS_PATH}/${name}/`);
  const block = [BLOCK_START, ...IGNORED, ...skillDirs, BLOCK_END].join("\n");
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  let next: string;
  if (start !== -1 && end > start) {
    next = text.slice(0, start) + block + text.slice(end + BLOCK_END.length);
  } else {
    next = text + (text === "" || text.endsWith("\n") ? "" : "\n") + block + "\n";
  }
  if (next === text) return false;
  await writeFile(absPath, next, "utf8");
  return true;
}
