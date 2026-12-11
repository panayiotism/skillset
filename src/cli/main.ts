#!/usr/bin/env node
// The `skillset` command line. The plugin puts it on the PATH of Claude's Bash
// tool (bin/skillset); hooks call bin/skillset directly (case 31).

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { check } from "../commands/check.ts";
import { add, available, init, remove, search } from "../commands/edit.ts";
import { sessionStart, type HookInput } from "../commands/hook.ts";
import { importSkills } from "../commands/import.ts";
import { install, update, type CommandResult } from "../commands/install.ts";
import { outdated } from "../commands/outdated.ts";
import { UserError } from "../commands/project.ts";
import { setup } from "../commands/setup.ts";
import { BACKGROUND_DELAY_MS, withSyncLock } from "../commands/sync.ts";
import { defaultMachineEnv } from "../inventory/inventory.ts";
import { RegistryError } from "../registry/registry.ts";

const HELP = `skillset — the skills, MCP servers and plugins a project's agent may use

Set up (once per machine):
  skillset setup                          show where setup stands
  skillset setup --registry <registry> [--create]
                                          choose the skills registry: github:owner/repo
                                          (--create makes it, private, with gh), local,
                                          or git:<url or path>
  skillset import [--move] <source>…      put skills into the registry: a folder, or a
                                          GitHub folder (https://github.com/o/r/tree/ref/path)

In a project:
  skillset init                           draft skillset.json from what the project uses
  skillset available                      list what can be added
  skillset search <words>                 search the registry's skills
  skillset add <name>…                    add skills, built-in skills, plugins
                                          (name@marketplace) or connectors ("claude.ai …")
  skillset add --mcp <name> --url <url>   add an MCP server (or: -- <command> [args…])
  skillset remove <name>…
  skillset install [--force] [--frozen]   pin, install and enforce skillset.json
  skillset update [<skill>…]              move skills to the registry's current version
  skillset outdated                       skills whose registry copy changed
  skillset check                          start a session and compare it with skillset.json

Options: --project <dir> (default: current folder). add/remove: --no-install.
install: --force overwrites hand edits; --frozen (CI) uses the lockfile as is.
`;

async function main(argv: string[]): Promise<number> {
  // Everything after "--" is an MCP server command, kept verbatim.
  const dashes = argv.indexOf("--");
  const tail = dashes === -1 ? [] : argv.slice(dashes + 1);
  const { values, positionals } = parseArgs({
    args: dashes === -1 ? argv : argv.slice(0, dashes),
    allowPositionals: true,
    options: {
      project: { type: "string" },
      force: { type: "boolean", default: false },
      frozen: { type: "boolean", default: false },
      background: { type: "boolean", default: false },
      registry: { type: "string" },
      create: { type: "boolean", default: false },
      dismiss: { type: "boolean", default: false },
      move: { type: "boolean", default: false },
      name: { type: "string" },
      version: { type: "string" },
      mcp: { type: "string" },
      url: { type: "string" },
      "no-install": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command = "help", ...args] = positionals;
  if (values.help || command === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  const projectDir = resolve(values.project ?? process.cwd());
  const machine = defaultMachineEnv();
  const env = process.env;

  let result: CommandResult;
  switch (command) {
    case "install":
      if (values.background) return backgroundInstall(projectDir);
      result = await install(projectDir, machine, { force: values.force, frozen: values.frozen, env });
      break;
    case "update":
      result = await update(projectDir, machine, args, { force: values.force, env });
      break;
    case "outdated":
      result = await outdated(projectDir, machine);
      break;
    case "check":
      result = await check(projectDir, machine);
      break;
    case "setup": {
      const options: Parameters<typeof setup>[1] = { create: values.create, dismiss: values.dismiss };
      if (values.registry !== undefined) options.registry = values.registry;
      result = await setup(machine, options);
      break;
    }
    case "import": {
      const options: Parameters<typeof importSkills>[3] = { move: values.move, force: values.force };
      if (values.name !== undefined) options.name = values.name;
      result = await importSkills(projectDir, machine, args, options);
      break;
    }
    case "init":
      result = await init(projectDir, machine, { dismiss: values.dismiss });
      break;
    case "available":
      result = await available(projectDir, machine);
      break;
    case "search":
      result = await search(projectDir, machine, args);
      break;
    case "add": {
      const options: Parameters<typeof add>[3] = { noInstall: values["no-install"], env };
      if (values.version !== undefined) options.version = values.version;
      if (values.mcp !== undefined) {
        options.mcp = { name: values.mcp };
        if (values.url !== undefined) options.mcp.url = values.url;
        if (tail.length > 0) options.mcp.command = tail;
      }
      result = await add(projectDir, machine, args, options);
      break;
    }
    case "remove":
      result = await remove(projectDir, machine, args, { noInstall: values["no-install"], env });
      break;
    case "hook":
      if (args[0] !== "session-start") throw new UserError(`unknown hook "${args[0] ?? ""}"`);
      return runHook();
    default:
      process.stderr.write(`unknown command "${command}"\n\n${HELP}`);
      return 2;
  }
  process.stdout.write(result.lines.join("\n") + "\n");
  return result.exitCode;

  /** The SessionStart hook: never fails the session, whatever happens. */
  async function runHook(): Promise<number> {
    try {
      const input = (await readStdinJson()) as HookInput;
      const out = await sessionStart(input, machine);
      if (out !== "") process.stdout.write(out + "\n");
    } catch (err) {
      process.stderr.write(`skillset hook: ${(err as Error).message}\n`);
    }
    return 0;
  }

  /** Started detached by the hook: wait out startup, then install unless another sync is running. */
  async function backgroundInstall(dir: string): Promise<number> {
    await new Promise((r) => setTimeout(r, BACKGROUND_DELAY_MS));
    await withSyncLock(dir, async () => {
      try {
        await install(dir, machine, { env });
      } catch {
        // install recorded the failure for the next session to report
      }
    });
    return 0;
  }
}

async function readStdinJson(): Promise<unknown> {
  if (process.stdin.isTTY) return {};
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text === "" ? {} : JSON.parse(text);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    if (err instanceof UserError || err instanceof RegistryError) {
      process.stderr.write(`skillset: ${err.message}\n`);
      process.exit(1);
    }
    process.stderr.write(`skillset: ${(err as Error).stack ?? String(err)}\n`);
    process.exit(1);
  },
);
