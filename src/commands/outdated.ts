// `skillset outdated`: pinned skills vs what the registry has now. Changes nothing.

import { registryOf } from "../domain/manifest.ts";
import { LATEST } from "../domain/registry-source.ts";
import type { MachineEnv } from "../inventory/inventory.ts";
import { openRegistry } from "../registry/registry.ts";
import { reusablePin, short } from "../registry/resolve.ts";
import type { CommandResult } from "./install.ts";
import { loadLockfile, loadManifest } from "./project.ts";

export async function outdated(projectDir: string, machine: MachineEnv): Promise<CommandResult> {
  const manifest = await loadManifest(projectDir);
  const lock = await loadLockfile(projectDir);
  const names = Object.keys(manifest.skills).sort();
  if (names.length === 0) return { exitCode: 0, lines: ["skillset.json lists no registry skills."] };

  const registry = await openRegistry(registryOf(manifest), machine);
  await registry.refresh();
  const rows: string[][] = [["skill", "pinned", "available", ""]];
  let behind = 0;
  for (const name of names) {
    const want = manifest.skills[name] ?? LATEST;
    const pin = reusablePin(manifest, lock, name);
    const commit = want === LATEST ? await registry.head() : await registry.resolveRef(want);
    const tree = commit === undefined ? undefined : await registry.skillTree(commit, name);
    let status: string;
    if (pin === undefined) status = "not pinned: run `skillset install`";
    else if (tree === undefined) status = `no longer in the registry at ${want}`;
    else if (tree === pin.tree) status = "up to date";
    else {
      status = "changed: `skillset update " + name + "`";
      behind++;
    }
    rows.push([name, pin ? short(pin.commit) : "-", commit && tree ? short(commit) : "-", status]);
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  const lines = rows.map((r) => r.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd());
  lines.push("", `Registry: ${registry.spec}. ${behind === 0 ? "Everything is up to date." : `${behind} skill(s) can be updated.`}`);
  return { exitCode: behind === 0 ? 0 : 1, lines };
}
