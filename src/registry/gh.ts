// The only place that runs the GitHub CLI, `gh`. Used just to create a registry repo.

import { execFile } from "node:child_process";

export async function ghAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("gh", ["auth", "status"], { env: { ...process.env, GH_PROMPT_DISABLED: "1" } }, (err) => resolve(!err));
  });
}

/** Creates an empty private repo on GitHub. */
export async function ghCreatePrivateRepo(fullName: string, description: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      ["repo", "create", fullName, "--private", "--description", description],
      { env: { ...process.env, GH_PROMPT_DISABLED: "1" } },
      (err, _stdout, stderr) => (err ? reject(new Error(`gh repo create failed: ${stderr.trim() || err.message}`)) : resolve()),
    );
  });
}
