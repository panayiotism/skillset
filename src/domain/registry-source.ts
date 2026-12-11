// Where registry skills come from: the manifest's `registry` field. Pure.
//
//   github:owner/repo     a GitHub repo, fetched over https into a local mirror
//   local                 this machine's registry (~/.local/share/skillset/registry)
//   git:<url or path>     any git repo: a URL is mirrored, an absolute path is used as is

export const DEFAULT_REGISTRY = "local";

export type RegistrySource =
  | { kind: "github"; spec: string; url: string; owner: string; repo: string }
  | { kind: "local"; spec: string }
  | { kind: "git-url"; spec: string; url: string }
  | { kind: "git-path"; spec: string; path: string };

const GITHUB = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/;

export function parseRegistrySource(spec: string): RegistrySource | { error: string } {
  if (spec === "local") return { kind: "local", spec };
  const gh = GITHUB.exec(spec);
  if (gh?.[1] !== undefined && gh[2] !== undefined) {
    const [owner, repo] = [gh[1], gh[2]];
    return { kind: "github", spec: `github:${owner}/${repo}`, owner, repo, url: `https://github.com/${owner}/${repo}.git` };
  }
  if (spec.startsWith("git:")) {
    const target = spec.slice("git:".length);
    if (target.startsWith("/")) return { kind: "git-path", spec, path: target };
    if (/^(https?|ssh|file|git):\/\//.test(target) || /^[^/\s]+@[^:\s]+:/.test(target)) {
      return { kind: "git-url", spec, url: target };
    }
    return { error: `registry "${spec}": after git: give a URL or an absolute path` };
  }
  return { error: `registry "${spec}" must be "local", "github:owner/repo" or "git:<url or absolute path>"` };
}

/** A registry skill is a folder under skills/ in the registry, so its name is one path segment. */
export const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A skill's version in the manifest: `latest`, or any git ref (commit, tag, branch). */
export const LATEST = "latest";
