// Everything that runs the `claude` CLI goes through this interface, so tests can
// swap in fakes and the rest of the inventory layer stays plain logic.

import { execFile, spawn } from "node:child_process";

/** Set in sessions skillset starts itself, so its own hook stays out of them. */
export const PROBE_ENV = "SKILLSET_PROBE";
import { createInterface } from "node:readline";

/** What a session loaded, from the init message of `--output-format stream-json`. */
export interface SessionInit {
  version: string;
  skills: string[];
  /** Plugin ids, e.g. "gpu-cloud@gpu-cloud", "cc-plugin-verbs@builtin". */
  plugins: string[];
  mcpServers: { name: string; status: string }[];
}

export interface ClaudeCli {
  version(): Promise<string>;
  pluginListJson(): Promise<unknown>;
  mcpList(): Promise<string>;
  /** Starts a session in `cwd`, reads its init message and stops it. */
  probe(cwd: string, extraSettings?: object): Promise<SessionInit>;
}

export function realClaudeCli(bin = "claude"): ClaudeCli {
  return {
    async version() {
      const out = await run(bin, ["--version"]);
      return out.trim().split(/\s+/)[0] ?? "unknown";
    },
    async pluginListJson() {
      return JSON.parse(await run(bin, ["plugin", "list", "--json"]));
    },
    async mcpList() {
      return run(bin, ["mcp", "list"], 120_000);
    },
    probe(cwd, extraSettings) {
      return probeSession(bin, cwd, extraSettings);
    },
  };
}

function run(bin: string, args: string[], timeout = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error(`\`${bin} ${args.join(" ")}\` failed: ${err.message}`));
      else resolve(stdout);
    });
  });
}

/**
 * The init message is the first thing a stream-json session prints, so the
 * session is stopped as soon as it arrives.
 */
function probeSession(bin: string, cwd: string, extraSettings?: object): Promise<SessionInit> {
  const args = ["-p", "say ok", "--output-format", "stream-json", "--verbose", "--max-turns", "1"];
  if (extraSettings !== undefined) args.push("--settings", JSON.stringify(extraSettings));
  return new Promise((resolve, reject) => {
    // SKILLSET_PROBE stops skillset's own session hook from running in its probe sessions.
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, [PROBE_ENV]: "1" } });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("no init message from claude within 120s"));
    }, 120_000);
    let done = false;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (done) return;
      const init = parseInitLine(line);
      if (init === undefined) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve(init);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (!done) reject(new Error("claude exited without an init message"));
    });
  });
}

/** Parses one stream-json line; returns the init payload if it is one. */
export function parseInitLine(line: string): SessionInit | undefined {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof msg !== "object" || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m["type"] !== "system" || m["subtype"] !== "init") return undefined;
  const plugins = Array.isArray(m["plugins"]) ? m["plugins"] : [];
  const servers = Array.isArray(m["mcp_servers"]) ? m["mcp_servers"] : [];
  return {
    version: typeof m["claude_code_version"] === "string" ? m["claude_code_version"] : "unknown",
    skills: Array.isArray(m["skills"]) ? m["skills"].filter((s): s is string => typeof s === "string") : [],
    plugins: plugins
      .map((p) => (p as Record<string, unknown>)["source"])
      .filter((s): s is string => typeof s === "string"),
    mcpServers: servers.map((s) => {
      const r = s as Record<string, unknown>;
      return { name: String(r["name"]), status: String(r["status"]) };
    }),
  };
}
