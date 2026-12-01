---
name: my-skill-upsert
description: Turn the tweaks the user asked for in this conversation into lasting changes to the workspace skills, rules or CLAUDE.md - updating the skill that governs the behaviour, or creating one when none does - then publish them to the cluster's skills repository and every workspace with skill-upsert.mjs. Use when asked to update a skill, remember a correction for next time, bake a preference into the skills, or /my-skill-upsert.
---

The user has told you how they want something done, and wants every future conversation, in every workspace, to do it that way without being told again. Your part is the judgment: what exactly the tweak is, and which file should carry it. The script does the rest: clone, check, commit, push, and lay the result out in every workspace.

The source of every workspace's skills, rules and `CLAUDE.md` is **the skills repository this cluster uses** (Dev's `skillsRepo` setting; `curl -s $CLAUDE_HARNESS_API/skills | jq -r .repo` names it), under `rancher-dashboard/`. Nowhere else; not the Dev extension, not a workspace's `.claude/`. Publishing pushes to its `main`, so it needs a GitHub token with write access to that repository: when the cluster uses the public default, which you cannot push to, say so and suggest pointing `skillsRepo` at a copy of the person's own first. Antigravity (`agy`) reads the same skills directly from `.claude/skills` via `.agents/skills.json` (and `~/.gemini/config/skills.json` in the agent pod), with its exclusions and section filters controlled by `rancher-dashboard/seed/agy-config.json`.

```bash
UPSERT=/workspace/.claude/skills/my-skill-upsert/skill-upsert.mjs
[ -f "$UPSERT" ] || UPSERT="$HOME/.claude/skills/my-skill-upsert/skill-upsert.mjs"
```

## 1. Pin down the tweaks

Read back through this conversation, and whatever the user pointed you at, for every instruction that should change future behaviour: corrections ("don't add labels"), preferences ("screenshots over videos for static states"), and procedures they walked you through. Write each one down as the rule it implies, one line each, **with the user's own words beside it**.

Generalise, but no further than they did. "Don't assign that reviewer on this PR" is a one-off; "stop assigning reviewers, that is my call" is a rule. If you cannot tell which, ask. Leave out anything that is only about this task (a branch name, an issue number, a file path).

## 2. Find the one place each belongs

```bash
node $UPSERT prepare
```

It prints the clone to edit. Search it before you write anything:

```bash
grep -rn "<the behaviour, in a few words>" <clone>/rancher-dashboard
```

- **The skill that was running when the user corrected you** is usually the right place. Change the step that led you wrong, not a new note at the bottom.
- **A rule for every task** (writing style, attribution, how the environment works) goes in `CLAUDE.md` or `.claude/rules/`, not repeated in each skill that touches it.
- **Ignoring skills, rules or sections in Antigravity (`agy`):** `seed/agy-config.json` lists skills (`skills.exclude`), rule files (`rules.exclude`), and markdown headings (`ignoreSections`, plus `<!-- agy:ignore-start -->...<!-- agy:ignore-end -->` blocks) that `layout.mjs` and `sync-agent-skills.mjs` omit when laying out `.agents/` and `~/.gemini/config/` for `agy`. Edit `seed/agy-config.json` when the user wants `agy` to skip or include something that Claude still uses.
- **A procedure no skill covers** is a new skill: `.claude/skills/<name>/SKILL.md`, the name in lowercase with dashes and matching the frontmatter `name`. Add it to the skills list in `CLAUDE.md` and in `README.md`.
- **Already there but ignored:** make the existing wording harder to miss rather than adding a second copy. Two copies drift apart.
- **Conflicts with what a skill already says:** stop and ask which wins. A published change reaches every workspace at once.

## 3. Make the edit

Edit files **in the clone only.** A workspace's own `.claude/` copy has its paths rewritten to that one workspace and is overwritten on the next refresh; `check` refuses a change that carries one of those paths.

- Keep the file's voice and structure. Say what to do and why, as the surrounding text does; a rule with no reason is the first one to be argued away.
- Smallest change that makes the behaviour stick: one sentence in the right step beats a new section.
- When a skill's scope changes, change its `description` too. It is how an agent decides to use the skill at all.
- Paths are `/workspace/...` and values are `$PROJECT_NAME`, `$RANCHER_HOST_NAME`: layout rewrites them per workspace. No `{{...}}`, which nothing renders.
- A script beside a skill ships with it, and `check` makes sure it parses.

## 4. Show, check, publish

```bash
node $UPSERT diff
node $UPSERT check
```

Tell the user in a few lines what you are about to publish: each file, and the tweak it carries. Then publish. The title says what changed, and the body quotes the user's tweak so the history shows why:

```bash
node $UPSERT publish -m "my-pr-create: never request reviewers" --body-file /tmp/why.md
```

It commits as the person this workspace belongs to, with no AI attribution (it refuses a message that carries any), and rebases onto `main` if someone published meanwhile. It waits until dev-api serves the new commit, then lays it out in every workspace on this node, the one you are in included. Workspaces created later get it from dev-api too. `--dry-run` shows what would be committed; `--no-workspaces` leaves the workspaces to pick it up on their own, within minutes.

If it stops on a conflict with a newer commit, the change is still in the clone. Rebase there, check, and publish again. Never force-push.

## Finish

Report the commit link, each tweak and where it went, and the workspaces updated (and any that failed, with the reason). A conversation reads its skills when it starts, so a new skill or a changed description shows up in a new conversation, or after `/exit` resumes this one.
