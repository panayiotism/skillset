// Real git repos for registry tests, independent of the user's git config.

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

export function runGit(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
}

export const tempDir = (prefix = "skillset-test-") => mkdtemp(join(tmpdir(), prefix));

/** A registry repo: write files (path → content, null deletes) and commit them. */
export class TestRegistry {
  readonly path: string;
  private constructor(path: string) {
    this.path = path;
  }

  static async create(skills: Record<string, string> = {}): Promise<TestRegistry> {
    const reg = new TestRegistry(await tempDir("skillset-registry-"));
    runGit(reg.path, "init", "--quiet", "--initial-branch", "main");
    await reg.commit({ "README.md": "registry\n" });
    for (const [name, body] of Object.entries(skills)) await reg.commit({ [`skills/${name}/SKILL.md`]: body });
    return reg;
  }

  async commit(files: Record<string, string | null>, message = "change"): Promise<string> {
    for (const [path, content] of Object.entries(files)) {
      const abs = join(this.path, path);
      if (content === null) await rm(abs, { recursive: true, force: true });
      else {
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content);
      }
    }
    runGit(this.path, "add", "-A");
    runGit(this.path, "commit", "--quiet", "--allow-empty", "-m", message);
    return this.head();
  }

  head(): string {
    return runGit(this.path, "rev-parse", "HEAD");
  }

  tree(name: string, ref = "HEAD"): string {
    return runGit(this.path, "rev-parse", `${ref}:skills/${name}`);
  }

  tag(name: string): void {
    runGit(this.path, "tag", name);
  }
}

export function skillMd(name: string, body = "Does things."): string {
  return `---\nname: ${name}\ndescription: ${body}\n---\n\n${body}\n`;
}
