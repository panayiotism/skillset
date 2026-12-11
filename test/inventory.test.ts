import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { splitBuiltinSkills } from "../src/inventory/builtin-skills.ts";
import { parseInitLine, type SessionInit } from "../src/inventory/claude-cli.ts";
import { parseConnectors, readPlugins } from "../src/inventory/plugins.ts";
import { frontmatterName, readPersonalSkills, readSyncedSkills } from "../src/inventory/skills.ts";

test("parseInitLine reads the init message and ignores other lines", () => {
  const line = JSON.stringify({
    type: "system",
    subtype: "init",
    claude_code_version: "2.1.345",
    skills: ["simplify", "gpu-cloud:gpu-cloud"],
    plugins: [{ name: "gpu-cloud", source: "gpu-cloud@gpu-cloud", path: "/x" }],
    mcp_servers: [{ name: "docs-server", status: "connected" }],
  });
  assert.deepEqual(parseInitLine(line), {
    version: "2.1.345",
    skills: ["simplify", "gpu-cloud:gpu-cloud"],
    plugins: ["gpu-cloud@gpu-cloud"],
    mcpServers: [{ name: "docs-server", status: "connected" }],
  });
  assert.equal(parseInitLine('{"type":"system","subtype":"hook_started"}'), undefined);
  assert.equal(parseInitLine("not json"), undefined);
});

test("parseConnectors picks claude.ai connectors out of `claude mcp list`", () => {
  const out = [
    "Checking MCP server health…",
    "",
    "claude.ai Claude Docs: https://api.anthropic.com/v1/pages/mcp - ✔ Connected",
    "claude.ai Hosting: https://hosting.example.com - ! Needs authentication",
    "docs-server: npx docs-mcp-server - ✔ Connected",
  ].join("\n");
  assert.deepEqual(parseConnectors(out), [
    { name: "claude.ai Claude Docs", url: "https://api.anthropic.com/v1/pages/mcp" },
    { name: "claude.ai Hosting", url: "https://hosting.example.com" },
  ]);
});

test("splitBuiltinSkills separates bundled skills from built-in plugin skills", () => {
  const init = (skills: string[]): SessionInit => ({ version: "1", skills, plugins: [], mcpServers: [] });
  const result = splitBuiltinSkills(
    init(["simplify", "loop", "doctor", "my-skill", "gpu-cloud:gpu-cloud"]),
    init(["doctor", "my-skill", "gpu-cloud:gpu-cloud"]),
    ["my-skill"],
  );
  assert.deepEqual(result, { bundled: ["loop", "simplify"], fromBuiltinPlugins: ["doctor"] });
});

test("frontmatterName reads the name field", () => {
  assert.equal(frontmatterName("---\nname: deploy-checklist\ndescription: x\n---\nbody"), "deploy-checklist");
  assert.equal(frontmatterName('---\nname: "quoted"\n---\n'), "quoted");
  assert.equal(frontmatterName("no frontmatter"), undefined);
});

test("reads personal and synced skills, following symlinks and skipping folders without SKILL.md", async () => {
  const claudeDir = await mkdtemp(join(tmpdir(), "skillset-claude-"));
  const skill = async (dir: string, content = "---\nname: x\n---\n") => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), content);
  };
  await skill(join(claudeDir, "skills", "alpha"), "---\nname: alpha\n---\n");
  const elsewhere = await mkdtemp(join(tmpdir(), "skillset-src-"));
  await skill(join(elsewhere, "beta"), "no frontmatter");
  await symlink(join(elsewhere, "beta"), join(claudeDir, "skills", "beta"));
  await mkdir(join(claudeDir, "skills", "not-a-skill"));
  await skill(join(claudeDir, "skills", "synced", "bucket-1", "pdf"), "---\nname: pdf\n---\n");

  assert.deepEqual(await readPersonalSkills(claudeDir), ["alpha", "beta"]);
  assert.deepEqual(await readSyncedSkills(claudeDir), ["anthropic-skills:pdf"]);
});

test("readPlugins de-duplicates scopes and reads plugin MCP servers", async () => {
  const pluginDir = await mkdtemp(join(tmpdir(), "skillset-plugin-"));
  await writeFile(
    join(pluginDir, ".mcp.json"),
    JSON.stringify({ mcpServers: { remote: { type: "http", url: "https://x/mcp" }, local: { command: "node", args: ["s.js"] } } }),
  );
  const plugins = await readPlugins([
    { id: "a@m", scope: "user", version: "1.0.0", installPath: pluginDir },
    { id: "a@m", scope: "project", version: "1.0.0", installPath: pluginDir },
    { id: "cc-plugin-verbs@builtin", scope: "user", installPath: null },
  ]);
  assert.equal(plugins.length, 2);
  assert.deepEqual(plugins[0], {
    id: "a@m", scope: "user", builtin: false, version: "1.0.0",
    mcpServers: [{ name: "remote", url: "https://x/mcp" }, { name: "local", command: ["node", "s.js"] }],
  });
  assert.equal(plugins[1]?.builtin, true);
});
