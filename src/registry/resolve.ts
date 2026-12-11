// Turns the manifest's skills into exact pins, like npm turning ranges into a
// lockfile. A pin is reused until the manifest changes it or `update` moves it,
// so `latest` means "whatever was current when added", not "whatever is current".

import type { Lockfile, SkillPin } from "../domain/lockfile.ts";
import { registryOf, type Manifest } from "../domain/manifest.ts";
import { LATEST } from "../domain/registry-source.ts";
import type { Registry } from "./registry.ts";

export interface ResolveOptions {
  /** Fail instead of resolving anything new: the lockfile must already cover the manifest (CI). */
  frozen?: boolean;
  /** Skills to re-resolve from the registry even though they are pinned. */
  update?: readonly string[];
}

export interface Resolution {
  registry: string;
  pins: Record<string, SkillPin>;
  /** Human-readable changes against the previous lockfile. */
  changes: string[];
  errors: string[];
}

/** The lockfile pin for a skill, if it still matches the manifest (same registry, same version). */
export function reusablePin(manifest: Manifest, lock: Lockfile | undefined, name: string): SkillPin | undefined {
  const pin = lock?.skills[name];
  if (pin === undefined || lock?.registry !== registryOf(manifest)) return undefined;
  return pin.spec === manifest.skills[name] ? pin : undefined;
}

export async function resolveSkills(
  manifest: Manifest,
  previous: Lockfile | undefined,
  openRegistry: () => Promise<Registry>,
  options: ResolveOptions = {},
): Promise<Resolution> {
  const spec = registryOf(manifest);
  const result: Resolution = { registry: spec, pins: {}, changes: [], errors: [] };
  const names = Object.keys(manifest.skills).sort();
  if (names.length === 0) return result;

  let registry: Registry | undefined;
  const reg = async () => (registry ??= await openRegistry());

  for (const name of names) {
    const want = manifest.skills[name] ?? LATEST;
    const old = reusablePin(manifest, previous, name);
    const updating = options.update?.includes(name) ?? false;

    if (old !== undefined && !updating) {
      // Reuse the pin; just make sure this machine can fetch it.
      const r = await reg();
      if ((await r.skillTree(old.commit, name)) === undefined) await r.refresh();
      if ((await r.skillTree(old.commit, name)) === undefined) {
        result.errors.push(`${name}: pinned commit ${short(old.commit)} isn't in registry ${spec}`);
        continue;
      }
      result.pins[name] = old;
      continue;
    }
    if (options.frozen) {
      result.errors.push(`${name}: not pinned in the lockfile for ${want} from ${spec} (run \`skillset install\` and commit the lockfile)`);
      continue;
    }

    const r = await reg();
    if (updating) await r.refresh();
    const commit = await resolveVersion(r, want);
    if (commit === undefined) {
      result.errors.push(`${name}: registry ${spec} has no version "${want}"`);
      continue;
    }
    const tree = await r.skillTree(commit, name);
    if (tree === undefined) {
      result.errors.push(`${name}: registry ${spec} has no skills/${name}/ at ${short(commit)}`);
      continue;
    }
    const before = previous?.skills[name];
    if (before !== undefined && before.tree === tree && before.spec === want) {
      // Other skills moved on, this one didn't: keep the old pin, so the lockfile doesn't churn.
      result.pins[name] = before;
      continue;
    }
    result.pins[name] = { spec: want, commit, tree };
    if (before === undefined) result.changes.push(`added ${name} (${short(commit)})`);
    else result.changes.push(`updated ${name} ${short(before.commit)} → ${short(commit)}`);
  }
  for (const name of Object.keys(previous?.skills ?? {})) {
    if (!(name in manifest.skills)) result.changes.push(`removed ${name}`);
  }
  return result;
}

async function resolveVersion(registry: Registry, want: string): Promise<string | undefined> {
  if (want === LATEST) {
    await registry.refresh();
    return registry.head();
  }
  // A tag or branch may have moved, and a commit may be newer than the copy we have.
  return (await registry.resolveRef(want)) ?? (await registry.refresh(), await registry.resolveRef(want));
}

export function short(commit: string): string {
  return commit.slice(0, 7);
}
