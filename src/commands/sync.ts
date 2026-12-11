// Keeping a project in sync without anyone running `install`: the session hook
// starts a background install when the fingerprint changed, and the next
// session reports how it went.

import { spawn } from "node:child_process";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PATHS } from "../apply/apply.ts";
import { readJsonObject, writeJson } from "../apply/json-file.ts";
import { syncFingerprint } from "../inventory/fingerprint.ts";
import type { MachineEnv } from "../inventory/inventory.ts";
import { SKILLSET_VERSION } from "../inventory/self-version.ts";
import type { CommandResult } from "./install.ts";

export interface SyncRecord {
  at: string;
  exitCode: number;
  lines: string[];
  /** The project's fingerprint when the install finished. */
  fingerprint: string;
}

/** Skills written during startup are missed; a few seconds later they're picked up (cases 22, 25, 26, 27). */
export const BACKGROUND_DELAY_MS = 3000;
const STALE_LOCK_MS = 5 * 60 * 1000;

export async function fingerprintOf(projectDir: string, machine: MachineEnv): Promise<string> {
  return syncFingerprint(projectDir, machine.claudeDir, SKILLSET_VERSION);
}

export async function readSyncRecord(projectDir: string): Promise<SyncRecord | undefined> {
  return (await readJsonObject(join(projectDir, PATHS.sync)).catch(() => undefined)) as SyncRecord | undefined;
}

export async function recordSync(projectDir: string, machine: MachineEnv, result: CommandResult): Promise<void> {
  const record: SyncRecord = {
    at: new Date().toISOString(),
    exitCode: result.exitCode,
    lines: result.lines,
    fingerprint: await fingerprintOf(projectDir, machine),
  };
  await writeJson(join(projectDir, PATHS.sync), record);
}

/**
 * What the session hook should do: nothing, start an install (something changed
 * since the last one), or report the last install's failure (nothing changed since).
 */
export async function syncDecision(
  projectDir: string,
  machine: MachineEnv,
): Promise<{ action: "none" | "install" } | { action: "report"; lines: string[] }> {
  const record = await readSyncRecord(projectDir);
  if (record === undefined || record.fingerprint !== (await fingerprintOf(projectDir, machine))) {
    return { action: "install" };
  }
  return record.exitCode === 0 ? { action: "none" } : { action: "report", lines: record.lines };
}

/** Starts `skillset install --background` detached, so the session doesn't wait for it. */
export function startBackgroundInstall(projectDir: string): void {
  const main = fileURLToPath(new URL("../cli/main.ts", import.meta.url));
  const child = spawn(process.execPath, [main, "install", "--background", "--project", projectDir], {
    detached: true,
    stdio: "ignore",
    cwd: projectDir,
  });
  child.unref();
}

/** Runs `run` while holding the project's sync lock; returns undefined if another sync holds it. */
export async function withSyncLock<T>(projectDir: string, run: () => Promise<T>): Promise<T | undefined> {
  const path = join(projectDir, PATHS.syncLock);
  try {
    const age = Date.now() - (await stat(path)).mtimeMs;
    if (age > STALE_LOCK_MS) await rm(path, { force: true });
  } catch {
    // no lock
  }
  await mkdir(join(projectDir, ".claude"), { recursive: true });
  let handle;
  try {
    handle = await open(path, "wx");
  } catch {
    return undefined;
  }
  try {
    await handle.write(String(process.pid));
    return await run();
  } finally {
    await handle.close();
    await rm(path, { force: true });
  }
}
