import assert from "node:assert/strict";
import { test } from "node:test";
import { parseManifest, requiredEnvRefs } from "../src/domain/manifest.ts";

const errorsOf = (raw: unknown) => {
  const r = parseManifest(raw);
  return r.ok ? [] : r.errors;
};

test("an empty object is a valid manifest that allows nothing", () => {
  const r = parseManifest({});
  assert.ok(r.ok);
  assert.deepEqual(r.manifest, {
    skills: {}, builtinSkills: [], plugins: [], mcpServers: {}, connectors: [], builtinMcpServers: [],
  });
});

test("a full manifest parses", () => {
  const r = parseManifest({
    $schema: "x",
    registry: "github:me/skills",
    skills: { "deploy-checklist": "latest" },
    builtinSkills: ["simplify"],
    builtinPlugins: ["cc-plugin-verbs@builtin"],
    plugins: ["frontend-design@claude-plugins-official"],
    mcpServers: {
      "local-tools": {
        command: "node",
        args: ["${TOOLS_DIR}/index.js"],
        env: { TOOLS_BIN: "${TOOLS_BIN}", MODE: "${MODE:-fast}" },
        requiredEnv: ["TOOLS_DIR", "TOOLS_BIN"],
      },
      docs: { type: "http", url: "https://example.com/mcp" },
    },
    connectors: ["claude.ai Mail"],
    builtinMcpServers: ["claude-artifacts"],
  });
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  assert.equal(r.manifest.mcpServers["docs"]?.url, "https://example.com/mcp");
  assert.deepEqual(r.manifest.mcpServers["docs"]?.requiredEnv, []);
});

test("rejects things that aren't objects", () => {
  assert.deepEqual(errorsOf([]), ["the manifest must be a JSON object"]);
  assert.deepEqual(errorsOf(null), ["the manifest must be a JSON object"]);
});

test("reports unknown fields and wrong types", () => {
  const errors = errorsOf({ skill: {}, plugins: "gpu-cloud", connectors: [1] });
  assert.ok(errors.includes('unknown field "skill"'));
  assert.ok(errors.some((e) => e.startsWith('"plugins" must be a list')));
  assert.ok(errors.some((e) => e.startsWith('"connectors" must be a list')));
});

test("plugin ids need a marketplace, built-in plugins need @builtin", () => {
  const errors = errorsOf({ plugins: ["gpu-cloud"], builtinPlugins: ["cc-plugin-verbs"] });
  assert.ok(errors.some((e) => e.includes('"gpu-cloud" must look like name@marketplace')));
  assert.ok(errors.some((e) => e.includes('"cc-plugin-verbs" must end with @builtin')));
});

test("duplicate list entries are an error", () => {
  assert.ok(errorsOf({ plugins: ["a@b", "a@b"] }).some((e) => e.includes('lists "a@b" twice')));
});

test("an MCP server needs exactly one of command or url", () => {
  assert.ok(errorsOf({ mcpServers: { x: {} } }).some((e) => e.includes("exactly one")));
  assert.ok(
    errorsOf({ mcpServers: { x: { command: "a", url: "b" } } }).some((e) => e.includes("exactly one")),
  );
});

test("every ${VAR} without a default must be declared in requiredEnv", () => {
  const errors = errorsOf({
    mcpServers: { x: { command: "node", args: ["${DIR}/a.js", "${OPT:-1}"] } },
  });
  assert.deepEqual(errors, ['mcpServers.x uses ${DIR} but doesn\'t list it in "requiredEnv"']);
});

test("requiredEnvRefs finds references across command, args, env, url and headers", () => {
  const refs = requiredEnvRefs({
    command: "${BIN}",
    args: ["--key=${KEY}", "${SKIP:-x}"],
    env: { A: "${A}" },
    url: "https://${HOST}/mcp",
    headers: { Authorization: "Bearer ${TOKEN}" },
    requiredEnv: [],
  });
  assert.deepEqual(refs.sort(), ["A", "BIN", "HOST", "KEY", "TOKEN"]);
});

test("registry and skill names are validated", () => {
  assert.deepEqual(errorsOf({ registry: "me/skills", skills: { "a/b": "latest", ".hidden": "latest", ok: "v1" } }), [
    `registry "me/skills" must be "local", "github:owner/repo" or "git:<url or absolute path>"`,
    `skills: "a/b" isn't a valid skill folder name`,
    `skills: ".hidden" isn't a valid skill folder name`,
  ]);
});
