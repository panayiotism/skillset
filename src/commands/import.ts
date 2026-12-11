// `skillset import <source>…`: copy skills into the registry and commit them.
// A source is a skill folder on this machine, or a folder in a GitHub repo
// (https://github.com/o/r/tree/<ref>/<path>, or github:o/r/<path>[@ref]).
// Skills from GitHub get an UPSTREAM.json recording where they came from.

import { cp, lstat, mkdtemp, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { SKILL_NAME } from "../domain/registry-source.ts";
import type { MachineEnv } from "../inventory/inventory.ts";
import { frontmatterName } from "../inventory/skills.ts";
import { commitToRegistry, fetchGithubFolder, SKILLS_DIR } from "../registry/registry.ts";
import type { CommandResult } from "./install.ts";
import { registryFor, UserError } from "./project.ts";

export interface ImportOptions {
  /** Delete local source folders once they're in the registry (symlinks: only the link). */
  move?: boolean;
  /** Replace a skill the registry already has. */
  force?: boolean;
  /** Name for the skill, when importing one source. */
  name?: string;
}

interface Staged {
  name: string;
  dir: string;
  label: string;
  localPath?: string;
  upstream?: { source: string; path: string; ref: string | null; commit: string; importedAt: string };
}

export type GithubRef = { owner: string; repo: string; path: string; ref?: string };

/** Parses the GitHub forms of a source; undefined for anything else. */
export function parseGithubSource(source: string): GithubRef | undefined {
  const url = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:tree|blob)\/([^/]+)\/(.+?)(?:\/SKILL\.md)?\/?$/.exec(source);
  if (url) return { owner: url[1]!, repo: url[2]!, ref: url[3]!, path: url[4]! };
  const short = /^github:([^/]+)\/([^/]+)\/([^@]+?)(?:@(.+))?$/.exec(source);
  if (short) {
    const ref: GithubRef = { owner: short[1]!, repo: short[2]!, path: short[3]! };
    if (short[4] !== undefined) ref.ref = short[4];
    return ref;
  }
  return undefined;
}

export async function importSkills(
  projectDir: string,
  machine: MachineEnv,
  sources: string[],
  options: ImportOptions = {},
): Promise<CommandResult> {
  if (sources.length === 0) throw new UserError("give one or more skill folders or GitHub URLs to import");
  if (options.name !== undefined && sources.length > 1) throw new UserError("--name works with one source only");
  const registry = await registryFor(projectDir, machine.configDir);
  const scratch = await mkdtemp(join(tmpdir(), "skillset-import-"));
  try {
    const staged: Staged[] = [];
    for (const [i, source] of sources.entries()) staged.push(await stage(source, join(scratch, String(i)), options.name));
    const names = staged.map((s) => s.name);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    if (dupes.length > 0) throw new UserError(`two sources are both named ${dupes[0]}`);

    const message = staged.length === 1 ? `Import ${staged[0]!.name}` : `Import ${staged.length} skills`;
    const commit = await commitToRegistry(registry, machine, message, async (workTree) => {
      const paths: string[] = [];
      for (const skill of staged) {
        const rel = `${SKILLS_DIR}/${skill.name}`;
        const dest = join(workTree, rel);
        if (!options.force && (await exists(dest))) {
          throw new UserError(`the registry already has ${skill.name} (pass --force to replace it)`);
        }
        await rm(dest, { recursive: true, force: true });
        await cp(skill.dir, dest, { recursive: true, verbatimSymlinks: true, filter: (src) => basename(src) !== ".git" });
        if (skill.upstream) await writeFile(join(dest, "UPSTREAM.json"), JSON.stringify(skill.upstream, null, 2) + "\n");
        paths.push(rel);
      }
      return paths;
    });

    const lines = staged.map((s) => `imported ${s.name} from ${s.label}`);
    lines.push(`Registry ${registry} is at ${commit.slice(0, 7)}.`);
    if (options.move) {
      for (const skill of staged) {
        if (skill.localPath === undefined) continue;
        const info = await lstat(skill.localPath);
        if (info.isSymbolicLink()) await unlink(skill.localPath);
        else await rm(skill.localPath, { recursive: true });
        lines.push(`removed ${skill.localPath}${info.isSymbolicLink() ? " (a link; its target is untouched)" : ""}`);
      }
    }
    lines.push("", "Use one in a project: skillset add <name>");
    return { exitCode: 0, lines };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function stage(source: string, scratch: string, name?: string): Promise<Staged> {
  const gh = parseGithubSource(source);
  if (gh !== undefined) {
    const dir = join(scratch, "skill");
    const url = `https://github.com/${gh.owner}/${gh.repo}.git`;
    const commit = await fetchGithubFolder(url, gh.path, gh.ref, dir, join(scratch, "clone"));
    const skillName = name ?? (await nameOf(dir)) ?? basename(gh.path);
    checkName(skillName, source);
    return {
      name: skillName,
      dir,
      label: `github:${gh.owner}/${gh.repo}/${gh.path}@${commit.slice(0, 7)}`,
      upstream: {
        source: `github:${gh.owner}/${gh.repo}`,
        path: gh.path,
        ref: gh.ref ?? null,
        commit,
        importedAt: new Date().toISOString(),
      },
    };
  }
  const localPath = resolve(source.replace(/^~(?=\/|$)/, process.env["HOME"] ?? "~"));
  if (!(await exists(localPath))) throw new UserError(`${source} doesn't exist`);
  const dir = await realpath(localPath);
  if (!(await exists(join(dir, "SKILL.md")))) throw new UserError(`${source} has no SKILL.md`);
  const skillName = name ?? (await nameOf(dir)) ?? basename(localPath);
  checkName(skillName, source);
  return { name: skillName, dir, label: localPath, localPath };
}

async function nameOf(dir: string): Promise<string | undefined> {
  return frontmatterName(await readFile(join(dir, "SKILL.md"), "utf8").catch(() => ""));
}

function checkName(name: string, source: string): void {
  if (!SKILL_NAME.test(name)) throw new UserError(`${source}: "${name}" can't be a skill folder name (pass --name)`);
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false);
}
