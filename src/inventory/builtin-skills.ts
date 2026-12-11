// Claude Code's own skills exist only inside its binary, so the way to list them
// is to start a session and read what it loaded. Two probes in an empty folder:
//   plain:        bundled skills + skills of built-in plugins + personal skills
//   bundled off:  skills of built-in plugins + personal skills   (case 01)
// Unprefixed names in the first but not the second are the bundled skills.
// Cached per Claude Code version, since only an update changes them.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeCli, SessionInit } from "./claude-cli.ts";
import { readJsonObject, writeJson } from "../apply/json-file.ts";

export interface BuiltinSkills {
  version: string;
  bundled: string[];
  fromBuiltinPlugins: string[];
}

export function splitBuiltinSkills(
  plain: SessionInit,
  bundledOff: SessionInit,
  personal: string[],
): Omit<BuiltinSkills, "version"> {
  const unprefixed = (init: SessionInit) =>
    new Set(init.skills.filter((s) => !s.includes(":") && !personal.includes(s)));
  const all = unprefixed(plain);
  const fromBuiltinPlugins = unprefixed(bundledOff);
  return {
    bundled: [...all].filter((s) => !fromBuiltinPlugins.has(s)).sort(),
    fromBuiltinPlugins: [...fromBuiltinPlugins].sort(),
  };
}

export async function readBuiltinSkills(
  cli: ClaudeCli,
  cacheDir: string,
  version: string,
  personal: string[],
): Promise<BuiltinSkills> {
  const cacheFile = join(cacheDir, `builtin-skills-${version}.json`);
  const cached = (await readJsonObject(cacheFile).catch(() => undefined)) as BuiltinSkills | undefined;
  if (cached?.version === version) return cached;

  const dir = await mkdtemp(join(tmpdir(), "skillset-probe-"));
  try {
    const plain = await cli.probe(dir);
    const bundledOff = await cli.probe(dir, { disableBundledSkills: true });
    const result: BuiltinSkills = { version, ...splitBuiltinSkills(plain, bundledOff, personal) };
    await writeJson(cacheFile, result);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
