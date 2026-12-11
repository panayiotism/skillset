---
name: setup
description: Set up skillset on this machine - choose or create the skills registry (a GitHub repo, or a local one) and move the user's personal skills into it. Use when the user runs /skillset:setup, accepts the offer to set up skillset, or asks to change their skills registry.
---

# Set up skillset

skillset pins, per project, which skills, MCP servers and plugins Claude may use.
Skills come from one **registry**: a git repo with a folder per skill under
`skills/`. Setup chooses it, once per machine. Run every command with the Bash
tool; `skillset` is on the PATH.

## 1. See where things stand

Run `skillset setup`. It shows the current registry, whether the GitHub CLI is
signed in, and the personal skills in `~/.claude/skills`.

## 2. Choose the registry

Ask the user one question: which GitHub repo should hold their skills? Suggest
`<their GitHub user>/claude-skills` (find it with `gh api user --jq .login`
when gh is signed in). Then:

- **Repo exists:** `skillset setup --registry github:<owner>/<repo>`
- **Repo doesn't exist:** confirm, then
  `skillset setup --registry github:<owner>/<repo> --create`. It creates a
  **private** repo with gh and pushes the registry layout.
- **No GitHub** (gh missing, or the user prefers it): `skillset setup --registry local`.
  It keeps the registry on this machine; they can switch later.

If a command fails, show its message and fix the cause (for example `gh auth
login`, which the user must run themselves: suggest they type `! gh auth login`).

## 3. Move personal skills into the registry

Personal skills in `~/.claude/skills` load in every project, and one with the
same name as a project's skill hides it. Moving them into the registry lets
each project pick the ones it needs.

List them from step 1, and explain the trade-off in two sentences: after the
move, a skill is only available in projects that add it (`skillset add
<name>`), and projects without a `skillset.json` won't see it at all. Ask
which to move: all, some or none. Then:

```
skillset import --move ~/.claude/skills/<folder> [~/.claude/skills/<folder> …]
```

`--move` deletes the originals only after they are committed to the registry.
A skill that is a symlink only loses the link; its target is untouched.

## 4. Finish

Summarise in a few lines: the registry, what moved, and the next step. In a
project with no `skillset.json` that's `/skillset:init`.
