// A skills registry: a git repo with one folder per skill under skills/.
// Remote registries are kept as a bare mirror in the cache; local ones are read in place.
// Only committed content counts: a pin is always a commit plus a tree hash.

import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRegistrySource, type RegistrySource } from "../domain/registry-source.ts";
import { git, gitMaybe } from "./git.ts";

export const SKILLS_DIR = "skills";

export interface Registry {
  readonly spec: string;
  /** Pulls the latest from the remote. Does nothing for a local repo, or the second time. */
  refresh(): Promise<void>;
  /** The commit at the tip of the registry's default branch. */
  head(): Promise<string>;
  /** A commit, tag or branch → its commit, or undefined if the registry doesn't have it. */
  resolveRef(ref: string): Promise<string | undefined>;
  /** The tree hash of skills/<name>/ at a commit, or undefined if it isn't there. */
  skillTree(commit: string, name: string): Promise<string | undefined>;
  /** Writes a tree's files into `dest`. */
  exportTree(tree: string, dest: string): Promise<void>;
  /** The skills at a commit, with the description from each SKILL.md. */
  listSkills(commit: string): Promise<SkillInfo[]>;
}

export interface SkillInfo {
  name: string;
  description: string;
}

export interface RegistryEnv {
  /** Mirrors of remote registries live here. */
  cacheDir: string;
  /** The `local` registry lives here. */
  dataDir: string;
}

export class RegistryError extends Error {}

export function localRegistryPath(env: RegistryEnv): string {
  return join(env.dataDir, "registry");
}

export async function openRegistry(spec: string, env: RegistryEnv): Promise<Registry> {
  const source = parseRegistrySource(spec);
  if ("error" in source) throw new RegistryError(source.error);
  switch (source.kind) {
    case "local":
      return openLocal(source.spec, localRegistryPath(env), "run `skillset registry init` to create it");
    case "git-path":
      return openLocal(source.spec, source.path, "check the path in skillset.json");
    case "github":
    case "git-url":
      return openMirror(source, env);
  }
}

async function openLocal(spec: string, path: string, hint: string): Promise<Registry> {
  if (!(await exists(path))) throw new RegistryError(`registry ${spec}: ${path} doesn't exist (${hint})`);
  const gitDir = await gitMaybe(["rev-parse", "--absolute-git-dir"], { cwd: path });
  if (gitDir === undefined) throw new RegistryError(`registry ${spec}: ${path} isn't a git repo`);
  return new GitRegistry(spec, gitDir, async () => {});
}

async function openMirror(source: Extract<RegistrySource, { url: string }>, env: RegistryEnv): Promise<Registry> {
  const dir = join(env.cacheDir, "registries", mirrorName(source.spec));
  const fetch = async () => {
    try {
      await git(["remote", "update", "--prune"], { gitDir: dir });
    } catch (err) {
      throw new RegistryError(`registry ${source.spec}: couldn't fetch ${source.url}: ${(err as Error).message}`);
    }
  };
  let fresh = false;
  if (!(await exists(dir))) {
    await mkdir(join(env.cacheDir, "registries"), { recursive: true });
    try {
      // Partial clone: history and folder listings now, file contents only for the skills installed.
      await git(["clone", "--mirror", "--filter=blob:none", "--quiet", source.url, dir]);
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      const hint = source.kind === "github" ? " (for a private repo, `gh auth setup-git` lets git use your GitHub login)" : "";
      throw new RegistryError(`registry ${source.spec}: couldn't clone ${source.url}${hint}: ${(err as Error).message}`);
    }
    fresh = true;
  }
  const registry = new GitRegistry(source.spec, dir, fetch);
  if (fresh) registry.markRefreshed();
  return registry;
}

class GitRegistry implements Registry {
  readonly spec: string;
  private readonly gitDir: string;
  private readonly fetch: () => Promise<void>;
  private refreshed = false;

  constructor(spec: string, gitDir: string, fetch: () => Promise<void>) {
    this.spec = spec;
    this.gitDir = gitDir;
    this.fetch = fetch;
  }

  markRefreshed(): void {
    this.refreshed = true;
  }

  async refresh(): Promise<void> {
    if (this.refreshed) return;
    this.refreshed = true;
    await this.fetch();
  }

  async head(): Promise<string> {
    const commit =
      (await gitMaybe(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { gitDir: this.gitDir })) ??
      // HEAD can name a branch that doesn't exist (a repo whose default branch differs from
      // the one first pushed); then use the branch there is.
      (await fallbackBranch(["--git-dir", this.gitDir], "refs/heads"));
    if (commit === undefined) throw new RegistryError(`registry ${this.spec} has no commits yet`);
    return commit;
  }

  async resolveRef(ref: string): Promise<string | undefined> {
    return gitMaybe(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { gitDir: this.gitDir });
  }

  async skillTree(commit: string, name: string): Promise<string | undefined> {
    const tree = await gitMaybe(["rev-parse", "--verify", "--quiet", `${commit}:${SKILLS_DIR}/${name}`], {
      gitDir: this.gitDir,
    });
    if (tree === undefined) return undefined;
    const type = await gitMaybe(["cat-file", "-t", tree], { gitDir: this.gitDir });
    return type === "tree" ? tree : undefined;
  }

  async listSkills(commit: string): Promise<SkillInfo[]> {
    const listing = await gitMaybe(["ls-tree", "-d", "--name-only", commit, `${SKILLS_DIR}/`], { gitDir: this.gitDir });
    const skills: SkillInfo[] = [];
    for (const path of (listing ?? "").split("\n").filter(Boolean)) {
      const name = path.slice(SKILLS_DIR.length + 1);
      const text = await gitMaybe(["cat-file", "-p", `${commit}:${path}/SKILL.md`], { gitDir: this.gitDir });
      if (text === undefined) continue;
      skills.push({ name, description: frontmatterField(text, "description") ?? "" });
    }
    return skills;
  }

  async exportTree(tree: string, dest: string): Promise<void> {
    // A throwaway index: read the tree into it, then check it out into dest.
    const index = join(tmpdir(), `skillset-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await git(["read-tree", tree], { gitDir: this.gitDir, env });
      await mkdir(dest, { recursive: true });
      // No line-ending conversion: the files must hash back to the pinned tree.
      await git(["-c", "core.autocrlf=false", "--work-tree", dest, "checkout-index", "--all", "--force"], {
        gitDir: this.gitDir,
        env,
      });
    } finally {
      await rm(index, { force: true });
    }
  }
}

const README = `# Skills registry

One folder per skill under \`skills/\`, each with a \`SKILL.md\`. Projects pin
skills from here with skillset (\`"skills": { "<name>": "latest" }\` in
skillset.json). Only committed changes reach projects.
`;

/** Creates an empty registry repo at `path`, with one commit so it has a head. */
export async function createRegistry(path: string): Promise<void> {
  if (await exists(path)) throw new RegistryError(`${path} already exists`);
  await mkdir(join(path, SKILLS_DIR), { recursive: true });
  await writeFile(join(path, "README.md"), README, "utf8");
  await writeFile(join(path, SKILLS_DIR, ".gitkeep"), "", "utf8");
  await git(["init", "--quiet", "--initial-branch", "main"], { cwd: path });
  await git(["add", "-A"], { cwd: path });
  await git(["commit", "--quiet", "-m", "Create the skills registry"], { cwd: path });
}

/** The commit of a branch, preferring main, then master, then any. */
async function fallbackBranch(prefix: string[], refs: string): Promise<string | undefined> {
  for (const name of ["main", "master"]) {
    const commit = await gitMaybe([...prefix, "rev-parse", "--verify", "--quiet", `${refs}/${name}^{commit}`]);
    if (commit !== undefined) return commit;
  }
  const any = await gitMaybe([...prefix, "for-each-ref", "--format=%(objectname)", "--count=1", refs]);
  return any === "" ? undefined : any;
}

/** Whether a remote git repo exists and this machine can read it. */
export async function remoteExists(url: string): Promise<boolean> {
  return (await gitMaybe(["ls-remote", "--heads", url])) !== undefined;
}

/** Pushes a fresh registry's first commit to an empty remote. */
export async function seedRemote(url: string, scratchDir: string): Promise<void> {
  await createRegistry(scratchDir);
  await git(["push", "--quiet", url, "main"], { cwd: scratchDir });
  await rm(scratchDir, { recursive: true, force: true });
}

/**
 * Changes the registry's content: runs `change` in a working copy, commits the
 * paths it returns and, for a remote registry, pushes. Returns the new commit.
 * Remote registries get a working clone under the data folder for this.
 */
export async function commitToRegistry(
  spec: string,
  env: RegistryEnv,
  message: string,
  change: (workTree: string) => Promise<string[]>,
): Promise<string> {
  const source = parseRegistrySource(spec);
  if ("error" in source) throw new RegistryError(source.error);
  let workTree: string;
  let branch: string | undefined;
  if (source.kind === "local" || source.kind === "git-path") {
    const path = source.kind === "local" ? localRegistryPath(env) : source.path;
    const top = await gitMaybe(["rev-parse", "--show-toplevel"], { cwd: path });
    if (top === undefined) throw new RegistryError(`registry ${spec}: ${path} isn't a git working copy`);
    workTree = top;
  } else {
    workTree = join(env.dataDir, "checkouts", mirrorName(source.spec));
    if (!(await exists(workTree))) {
      await mkdir(join(env.dataDir, "checkouts"), { recursive: true });
      await git(["clone", "--quiet", "--filter=blob:none", source.url, workTree]);
    }
    await git(["fetch", "--quiet", "origin"], { cwd: workTree });
    const head = await gitMaybe(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: workTree });
    const remoteBranch =
      head ?? (await gitMaybe(["for-each-ref", "--format=%(refname:short)", "--count=1", "refs/remotes/origin/"], { cwd: workTree }));
    if (remoteBranch === undefined || remoteBranch === "") throw new RegistryError(`registry ${spec} has no commits yet`);
    branch = remoteBranch.replace(/^origin\//, "");
    await git(["checkout", "--quiet", "-B", branch, `origin/${branch}`], { cwd: workTree });
  }
  const paths = await change(workTree);
  if (paths.length === 0) return (await git(["rev-parse", "HEAD"], { cwd: workTree })).trim();
  await git(["add", "-A", "--", ...paths], { cwd: workTree });
  const staged = await gitMaybe(["diff", "--cached", "--quiet", "--", ...paths], { cwd: workTree });
  if (staged !== undefined) return (await git(["rev-parse", "HEAD"], { cwd: workTree })).trim(); // nothing changed
  await git(["commit", "--quiet", "-m", message, "--", ...paths], { cwd: workTree });
  if (branch !== undefined) {
    try {
      await git(["push", "--quiet", "origin", `HEAD:${branch}`], { cwd: workTree });
    } catch (err) {
      throw new RegistryError(`registry ${spec}: committed locally but couldn't push: ${(err as Error).message}`);
    }
  }
  return (await git(["rev-parse", "HEAD"], { cwd: workTree })).trim();
}

/**
 * Downloads one folder of a GitHub repo at a ref (default: its default branch)
 * into `dest`. Returns the commit it came from.
 */
export async function fetchGithubFolder(
  url: string,
  path: string,
  ref: string | undefined,
  dest: string,
  scratchDir: string,
): Promise<string> {
  await git(["clone", "--quiet", "--filter=blob:none", "--no-checkout", url, scratchDir]);
  try {
    const commit = (await git(["rev-parse", `${ref ?? "HEAD"}^{commit}`], { cwd: scratchDir })).trim();
    const tree = await gitMaybe(["rev-parse", "--verify", "--quiet", `${commit}:${path}`], { cwd: scratchDir });
    if (tree === undefined) throw new RegistryError(`${url} has no ${path} at ${ref ?? "its default branch"}`);
    const gitDir = await git(["rev-parse", "--absolute-git-dir"], { cwd: scratchDir });
    await new GitRegistry(url, gitDir.trim(), async () => {}).exportTree(tree, dest);
    return commit;
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** A frontmatter field from a SKILL.md, if present. */
export function frontmatterField(text: string, field: string): string | undefined {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (fm === undefined) return undefined;
  const lines = fm.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`${field}:`));
  if (at === -1) return undefined;
  const first = lines[at]!.slice(field.length + 1).trim();
  if (first !== "" && !/^[>|][+-]?$/.test(first)) return first.replace(/^["']|["']$/g, "");
  // A block scalar: the indented lines that follow.
  const block: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!/^\s/.test(l)) break;
    block.push(l.trim());
  }
  return block.join(" ").trim();
}

/** A folder name for a registry's mirror: readable, and distinct per spec. */
export function mirrorName(spec: string): string {
  const readable = spec.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return `${readable}-${createHash("sha256").update(spec).digest("hex").slice(0, 8)}`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
