import assert from "node:assert/strict";
import { test } from "node:test";
import { compareSession } from "../src/commands/check.ts";
import type { SessionInit } from "../src/inventory/claude-cli.ts";
import { inventory, manifest } from "./fixtures.ts";

const session = (s: Partial<SessionInit>): SessionInit => ({
  version: "2.1.345", skills: [], plugins: [], mcpServers: [], ...s,
});

test("a session that loads only what's allowed passes", () => {
  const report = compareSession(
    session({
      skills: ["simplify", "ui-kit:ui-kit", "doctor", "own-skill", "skillset:skillset"],
      plugins: ["ui-kit@ui-kit", "cc-plugin-verbs@builtin", "skillset@skillset"],
      mcpServers: [{ name: "probe", status: "failed" }],
    }),
    manifest({
      builtinSkills: ["simplify"],
      plugins: ["ui-kit@ui-kit"],
      mcpServers: { probe: { command: "node" } },
    }),
    inventory(),
    ["own-skill"],
  );
  assert.deepEqual(report, {
    unexpected: { skills: [], plugins: [], mcpServers: [] },
    missing: { skills: [], plugins: [], mcpServers: [] },
  });
});

test("leaks and gaps are both reported", () => {
  const report = compareSession(
    session({
      skills: ["my-checklist", "gpu-cloud:gpu-cloud"],
      plugins: ["gpu-cloud@gpu-cloud"],
      mcpServers: [{ name: "docs-server", status: "connected" }, { name: "plugin:gpu-cloud:gpu-cloud", status: "connected" }],
    }),
    manifest({ skills: { "deploy-checklist": "latest" }, plugins: ["ui-kit@ui-kit"], connectors: ["claude.ai Mail"] }),
    inventory(),
    [],
  );
  assert.deepEqual(report.unexpected, {
    skills: ["gpu-cloud:gpu-cloud", "my-checklist"],
    plugins: ["gpu-cloud@gpu-cloud"],
    mcpServers: ["docs-server", "plugin:gpu-cloud:gpu-cloud"],
  });
  assert.deepEqual(report.missing, {
    skills: ["deploy-checklist"],
    plugins: ["ui-kit@ui-kit"],
    mcpServers: ["claude.ai Mail"],
  });
});

test("built-in plugin skills count as unexpected once built-in plugins are all turned off", () => {
  const report = compareSession(
    session({ skills: ["doctor"] }),
    manifest({ builtinPlugins: [] }),
    inventory(),
    [],
  );
  assert.deepEqual(report.unexpected.skills, ["doctor"]);
});
