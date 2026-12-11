// The only place that runs the `git` binary.

import { execFile } from "node:child_process";

export class GitError extends Error {
  readonly stderr: string;
  constructor(message: string, stderr: string) {
    super(message);
    this.stderr = stderr;
  }
}

export interface GitOptions {
  /** Run against this repository (a .git folder or a bare repo). */
  gitDir?: string;
  /** Working directory for commands that need one (clone, init). */
  cwd?: string;
  env?: Record<string, string>;
}

export async function git(args: string[], options: GitOptions = {}): Promise<string> {
  const fullArgs = options.gitDir === undefined ? args : ["--git-dir", options.gitDir, ...args];
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      fullArgs,
      {
        cwd: options.cwd,
        // Never prompt for credentials: a registry needing a login should fail, not hang.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
        maxBuffer: 64 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr.trim().split("\n").slice(-3).join(" ");
          reject(new GitError(`git ${args[0]} failed: ${detail || err.message}`, stderr));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

/** Like `git`, but a failure means "no", e.g. a ref or path that doesn't exist. */
export async function gitMaybe(args: string[], options: GitOptions = {}): Promise<string | undefined> {
  try {
    return (await git(args, options)).trim();
  } catch (err) {
    if (err instanceof GitError) return undefined;
    throw err;
  }
}
