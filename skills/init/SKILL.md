---
name: init
description: Create this project's skillset.json - work out which skills, MCP servers, plugins and connectors the project needs, pin them, and switch everything else off. Use when the user runs /skillset:init, accepts the offer to set up skillset for a project, or asks which tools this project should be allowed.
---

# Create the project's skillset.json

`skillset.json` is the project's allowlist: only what it lists loads here. Run
commands with the Bash tool; `skillset` is on the PATH.

1. **Draft.** Run `skillset init`. It writes a starting `skillset.json` from
   what the project already declares (`.mcp.json`, plugins in
   `.claude/settings.json`). Nothing is enforced yet. If there's no registry,
   offer `/skillset:setup` first.

2. **Gather the options.** Run `skillset available`: registry skills,
   personal skills, built-in skills, plugins and claude.ai connectors on this
   machine.

3. **Work out what the project needs.** Look at the project itself (README,
   languages, frameworks, deploy and test setup) and match it against step 2.
   Propose a short list, each item with a one-line reason. Prefer fewer: an
   item that "might be useful" stays out. Don't include anything that only
   suits other projects.

4. **Confirm with the user**, then add everything in one command:
   `skillset add <name> <name> …`. Names are skills, built-in skills,
   `plugin@marketplace` ids or `"claude.ai <Connector>"`. An MCP server:
   `skillset add --mcp <name> --url <url>` or
   `skillset add --mcp <name> -- <command> [args…]`. A personal skill must go
   into the registry first: `skillset import --move ~/.claude/skills/<folder>`.
   `add` runs `skillset install`, which writes the settings that enforce the
   list. Settings take effect at once, so tools not on the list disappear from
   this session.

5. **Check.** Run `skillset check`. It starts a real session and compares what
   loads with `skillset.json`. Fix anything it reports.

6. **Commit.** Tell the user which files to commit: `skillset.json`,
   `skillset.lock.json`, `.claude/settings.json`, `.mcp.json`, `.gitignore`
   and `.claude/skills/.gitkeep`. Teammates who open the project in Claude
   Code get the same setup automatically.
