// Skill folders on disk: personal (~/.claude/skills), synced from claude.ai
// (~/.claude/skills/synced/<bucket>/), and the project's own (.claude/skills).

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** Synced claude.ai skills appear under this prefix (cases 01, 04). */
export const SYNCED_PREFIX = "anthropic-skills:";

export async function readPersonalSkills(claudeDir: string): Promise<string[]> {
  return readSkillDir(join(claudeDir, "skills"), new Set(["synced"]));
}

export async function readSyncedSkills(claudeDir: string): Promise<string[]> {
  const root = join(claudeDir, "skills", "synced");
  const names: string[] = [];
  for (const bucket of await listDirs(root)) {
    for (const name of await readSkillDir(join(root, bucket))) names.push(SYNCED_PREFIX + name);
  }
  return [...new Set(names)].sort();
}

export async function readProjectSkills(projectDir: string): Promise<string[]> {
  return readSkillDir(join(projectDir, ".claude", "skills"));
}

/** Folders holding a SKILL.md; the skill's name is its frontmatter `name`, else the folder name. */
async function readSkillDir(dir: string, skip = new Set<string>()): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await listDirs(dir)) {
    if (skip.has(entry) || entry.startsWith(".")) continue;
    let text: string;
    try {
      text = await readFile(join(dir, entry, "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    names.push(frontmatterName(text) ?? entry);
  }
  return names.sort();
}

export function frontmatterName(text: string): string | undefined {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const name = fm?.[1] !== undefined ? /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(fm[1]) : null;
  return name?.[1];
}

/** Subfolders of `dir` (following symlinks); empty if `dir` doesn't exist. */
async function listDirs(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const entry of entries) {
    try {
      if ((await stat(join(dir, entry))).isDirectory()) dirs.push(entry);
    } catch {
      // broken symlink: not a skill
    }
  }
  return dirs;
}
