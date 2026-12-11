# skillset

A `package.json` for your agent. One file per project, `skillset.json`, lists
the skills, MCP servers and plugins Claude Code may use there. Everything else
is switched off, and skills come pinned from your own registry.

## Install

In Claude Code (needs Node 23.6+ on your PATH):

```
/plugin marketplace add panayiotism/skillset
/plugin install skillset@skillset
```

Then start a new session. Claude offers the rest:

- **`/skillset:setup`** (once per machine): picks your skills registry. It can
  create a private GitHub repo with `gh`, or keep one on this machine. It also
  offers to move your personal skills from `~/.claude/skills` into it.
- **`/skillset:init`** (once per project): looks at the project, proposes the
  skills, plugins, MCP servers and connectors it needs, and switches off the rest.

Say no to either and it stops asking.

## Teammates

Commit what `init` lists: `skillset.json`, `skillset.lock.json`,
`.claude/settings.json`, `.mcp.json`, `.gitignore` and `.claude/skills/.gitkeep`.
A teammate clones, opens Claude Code and trusts the folder. skillset loads for
them, and its session hook installs the pinned skills in the background. Nothing
to run.

## Day to day

Ask Claude ("add the deploy checklist skill here"), or use the CLI. Claude runs
the same commands:

```sh
skillset available          # what this project could use
skillset search <words>     # skills in your registry
skillset add <name>…        # skill, built-in skill, plugin@marketplace, "claude.ai <connector>"
skillset add --mcp docs --url https://example.com/mcp
skillset remove <name>…
skillset import --move ~/.claude/skills/<folder>   # or a GitHub folder URL
skillset outdated           # registry skills that changed since pinned
skillset update [<skill>…]  # take the new versions
skillset check              # start a real session, compare it with skillset.json
```

Skills are edited in the registry, never in `.claude/skills/`: `install`
refuses to overwrite a hand-edited copy. MCP secrets stay out of git: write
`${API_KEY}` in a server's `env`; `add` records it in `requiredEnv`, and each
machine provides the value.

## CI

```sh
claude plugin marketplace add panayiotism/skillset
claude plugin install skillset@skillset
~/.claude/plugins/cache/skillset/skillset/*/bin/skillset install --frozen
claude -p "…" --setting-sources project,local
```

`--frozen` installs exactly what the lockfile pins and fails if `skillset.json`
asks for more. Headless runs don't install marketplace plugins from project
settings by themselves, hence the first two lines.

## License

MIT

## Develop

```sh
npm install
npm run verify                      # typecheck + tests
claude --plugin-dir .               # try the plugin from this checkout
```
