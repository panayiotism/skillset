// Each test names the case that showed Claude Code honours the rule.

import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../src/compile/compile.ts";
import { inventory, manifest } from "./fixtures.ts";

const run = (raw: object, inv = inventory(), projectSkills: string[] = []) =>
  compile({ manifest: manifest(raw), inventory: inv, projectSkills });

test("an empty manifest hides everything (cases 01, 05; T3, T3b)", () => {
  const out = run({});
  assert.deepEqual(out.shared, {
    enabledPlugins: undefined,
    extraKnownMarketplaces: undefined,
    disableBundledSkills: true,
    disableClaudeAiConnectors: true,
    allowedMcpServers: [],
    deniedMcpServers: [{ serverName: "claude-artifacts" }],
    enabledMcpjsonServers: undefined,
  });
  assert.deepEqual(out.local, {
    skillOverrides: {
      "anthropic-skills:docx": "off",
      "anthropic-skills:pdf": "off",
      "my-checklist": "off",
      "my-style-guide": "off",
    },
    // built-in plugins are left alone unless builtinPlugins says otherwise; skillset stays on
    enabledPlugins: {
      "team-tools@synced": false,
      "ui-kit@ui-kit": false,
      "gpu-cloud@gpu-cloud": false,
    },
  });
  assert.deepEqual(out.mcpJson, { mcpServers: {} });
  assert.deepEqual(out.warnings, []);
});

test("listed plugins go on in shared settings, with their marketplace (cases 01, 04; T5)", () => {
  const out = run({ plugins: ["ui-kit@ui-kit"] });
  assert.deepEqual(out.shared["enabledPlugins"], { "ui-kit@ui-kit": true });
  assert.deepEqual(out.shared["extraKnownMarketplaces"], {
    "ui-kit": { source: { source: "github", repo: "example/ui-kit" } },
  });
  assert.equal((out.local["enabledPlugins"] as Record<string, boolean>)["ui-kit@ui-kit"], undefined);
});

test("a listed plugin's remote MCP server is allowed by URL (case 10)", () => {
  const out = run({ plugins: ["gpu-cloud@gpu-cloud"] });
  assert.deepEqual(out.shared["allowedMcpServers"], [{ serverUrl: "https://mcp.gpu-cloud.example/" }]);
});

test("built-in plugins not in builtinPlugins are turned off when the field is present (case 04)", () => {
  const out = run({ builtinPlugins: ["cc-plugin-privacy@builtin"] });
  const local = out.local["enabledPlugins"] as Record<string, boolean>;
  assert.equal(local["cc-plugin-verbs@builtin"], false);
  assert.equal(local["cc-plugin-privacy@builtin"], undefined);
});

test("keeping one bundled skill turns the others off by name instead (cases 07, 12)", () => {
  const out = run({ builtinSkills: ["simplify"] });
  assert.equal(out.shared["disableBundledSkills"], undefined);
  const overrides = out.local["skillOverrides"] as Record<string, string>;
  assert.equal(overrides["loop"], "off");
  assert.equal(overrides["code-review"], "off");
  assert.equal(overrides["simplify"], undefined);
});

test("synced claude.ai skills can be kept through builtinSkills (case 04)", () => {
  const out = run({ builtinSkills: ["anthropic-skills:pdf"] });
  const overrides = out.local["skillOverrides"] as Record<string, string>;
  assert.equal(overrides["anthropic-skills:pdf"], undefined);
  assert.equal(overrides["anthropic-skills:docx"], "off");
  // keeping only a synced skill still turns all bundled skills off at once
  assert.equal(out.shared["disableBundledSkills"], true);
});

test("a personal skill named like a registry skill is warned about, not turned off (cases 08, 09)", () => {
  const out = run({ skills: { "my-style-guide": "latest" } });
  const overrides = out.local["skillOverrides"] as Record<string, string>;
  assert.equal(overrides["my-style-guide"], undefined);
  assert.match(out.warnings.join("\n"), /personal skill "my-style-guide"/);
});

test("the project's own skills are left on", () => {
  const out = run({}, inventory(), ["my-checklist"]);
  const overrides = out.local["skillOverrides"] as Record<string, string>;
  assert.equal(overrides["my-checklist"], undefined);
});

test("project MCP servers go into .mcp.json and the allowlist by name (case 05)", () => {
  const out = run({
    mcpServers: {
      "local-tools": { command: "node", args: ["${DIR}/a.js"], requiredEnv: ["DIR"] },
      docs: { type: "http", url: "https://docs.example/mcp" },
    },
  });
  assert.deepEqual(out.mcpJson.mcpServers, {
    "local-tools": { command: "node", args: ["${DIR}/a.js"] },
    docs: { type: "http", url: "https://docs.example/mcp" },
  });
  assert.deepEqual(out.shared["allowedMcpServers"], [
    { serverName: "local-tools" },
    { serverUrl: "https://docs.example/mcp" },
  ]);
  assert.deepEqual(out.shared["enabledMcpjsonServers"], ["local-tools", "docs"]);
});

test("a listed plugin with a local server switches every local server to command entries (cases 20, 23, 28)", () => {
  const inv = inventory({
    plugins: [
      { id: "probe@market", scope: "user", builtin: false,
        mcpServers: [{ name: "probe", command: ["node", "/x/server.js"] }] },
    ],
    marketplaces: { market: { source: "directory", path: "/x" } },
  });
  const out = run(
    { plugins: ["probe@market"], mcpServers: { "local-tools": { command: "node", args: ["${DIR}/a.js"], requiredEnv: ["DIR"] } } },
    inv,
  );
  assert.deepEqual(out.shared["allowedMcpServers"], [
    { serverCommand: ["node", "${DIR}/a.js"] },
    { serverCommand: ["node", "/x/server.js"] },
  ]);
});

test("listed connectors are allowed by URL and keep connectors on (cases 11, 13)", () => {
  const out = run({ connectors: ["claude.ai Media"] });
  assert.equal(out.shared["disableClaudeAiConnectors"], undefined);
  assert.deepEqual(out.shared["allowedMcpServers"], [{ serverUrl: "https://media.example.com/mcp" }]);
  assert.deepEqual(out.connectorUrls, { "claude.ai Media": "https://media.example.com/mcp" });
});

test("listing claude-artifacts keeps it (T3b)", () => {
  const out = run({ builtinMcpServers: ["claude-artifacts"] });
  assert.equal(out.shared["deniedMcpServers"], undefined);
});

test("things the machine doesn't have produce warnings", () => {
  const out = run({
    plugins: ["missing@nowhere"],
    connectors: ["claude.ai Nope"],
    builtinSkills: ["not-a-skill"],
  });
  const text = out.warnings.join("\n");
  assert.match(text, /plugin missing@nowhere isn't installed/);
  assert.match(text, /marketplace "nowhere"/);
  assert.match(text, /connector "claude.ai Nope"/);
  assert.match(text, /builtin skill "not-a-skill"/);
});

test("skillset itself is turned on in the shared settings with its marketplace, so teammates get it (T5, T5b)", () => {
  const inv = inventory();
  inv.marketplaces["skillset"] = { source: "github", repo: "me/skillset" };
  const out = compile({ manifest: manifest(), inventory: inv, projectSkills: [] });
  assert.deepEqual(out.shared["enabledPlugins"], { "skillset@skillset": true });
  assert.deepEqual(out.shared["extraKnownMarketplaces"], { skillset: { source: { source: "github", repo: "me/skillset" } } });
  // Loaded with --plugin-dir (no known marketplace): nothing to share.
  const local = compile({ manifest: manifest(), inventory: inventory(), projectSkills: [] });
  assert.equal(local.shared["enabledPlugins"], undefined);
});
