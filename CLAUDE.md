# skillset

A Claude Code plugin: a per-project manifest (`skillset.json`, like
`package.json`, with `skillset.lock.json`) that is the single source of truth
for the skills, MCP servers and plugins an agent may use in that project.

## Working rules

- `npm run verify` (typecheck + tests) must pass before calling a change done.
- Claims about what Claude Code enforces must come from a test run against a
  real Claude Code, not from guessing. Compile rules note the case that showed
  each one; keep that link when adding rules.
- Layers: `src/domain` (models, pure) → `src/inventory` (reads the machine) and
  `src/registry` (git registries: resolve, fetch, export) → `src/compile`
  (pure) → `src/apply` (writes files, installs skills) → `src/commands` →
  `src/cli`. Only `src/inventory/claude-cli.ts` runs `claude`, only
  `src/registry/git.ts` runs `git`, and only `src/registry/gh.ts` runs `gh`
  (tests may run git to build fixtures).
- The repo is the plugin and its own marketplace: `.claude-plugin/`,
  `bin/skillset`, `hooks/hooks.json`, `skills/`. Don't add an npm lockfile:
  Claude Code would auto-install dependencies into every user's plugin copy.
- Try changes with `claude --plugin-dir .`, with `XDG_CONFIG_HOME` and
  `XDG_DATA_HOME` pointed at a scratch folder so your real registry and
  config stay untouched.
- The session hook must stay fast and must never fail a session: files only,
  no `claude` or network calls; anything slow goes in the background install.
- Test fixtures use made-up names (`gpu-cloud`, `ui-kit`, `claude.ai Mail`),
  never a real machine's plugins, skills or connectors.
