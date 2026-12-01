# ai-skills

The Claude Code skills, rules and `CLAUDE.md` for rancher/dashboard workspaces run by the Dev extension
(Workbench). Dev's in-cluster API pulls a skills repository's `main` and lays it into every workspace it
runs, so a commit there reaches the workspaces within minutes, with no extension release. This repository
is the default one for a new install; point the cluster's `skillsRepo` setting at a copy of your own to
change the skills for your team.

They started as a project template for an agent harness, rendered to plain files, and have been
developed as the Dev extension's workspace seed since.

## Layout

```
rancher-dashboard/
  CLAUDE.md            project context loaded into every workspace
  .claude/
    rules/             the environment: browser control, a11y, commits, links, the workspace itself
    skills/            the workflow playbooks, one directory per skill
    settings.json      the harness's permissions (historical; the Dev extension ships its own)
  seed/                the workspace's own scripts: the layout step, bin/ (browser.mjs and the
                       recorder in it, cdp, axtree, a11y, rancher-login, wait-for-sidecars,
                       git-fix-commit), browser-a11y/, the commit hook and settings.json.hbs.
                       dev-api serves these as the workspace seed.
  automations/         the automations Dev offers (one folder each: automation.json and script.sh).
                       They arrive disabled; turn on the ones you want in Dev.
```

## How the Dev extension uses it

- Its in-cluster API (dev-api) fetches `main` (with the GitHub token of the person the cluster belongs to,
  when there is one), caches it, and serves it as the workspace seed together with the one file the
  extension ships itself.
- A workspace re-lays its `.claude/` and `CLAUDE.md` whenever this repository's commit changes.
- Per-workspace facts are added at layout, not written here: the `# Issue` or `# Pull Request` section of
  `CLAUDE.md`, and `/workspace` paths rewritten to the workspace's own tree.
- The Skills page edits a skill as an override first, and **Commit** writes it to the skills repository's
  `main`, which needs push access to it.
- From a conversation, `/my-skill-upsert` edits and publishes in one go, with the same access.

## Editing

Commit to `main` of the skills repository your cluster uses (your own copy, to change this one's).
Files are plain and already rendered: `$RANCHER_HOST_NAME` and `$PROJECT_NAME` are
environment variables every workspace has, not placeholders. A bad commit reaches every workspace as fast
as a good one, so read a skill change before it lands.

## Skills

Grouped by what they are for. Each is a directory under `rancher-dashboard/.claude/skills/`
containing a `SKILL.md`, plus any scripts it drives.

**Fixing an issue**
`my-issue-fix` (the end-to-end playbook), `my-issue-assess`, `my-issue-reproduce`,
`my-root-cause-analysis`, `my-fix-verify`, `my-fix-verify-tests`, `my-fix-verify-side-effects`,
`my-fix-demonstrate`, `my-code-issue-refinement`.

**Pull requests**
`my-commit-create`, `my-pr-create`, `my-pr-fill-template`, `my-pr-checklist`, `my-pr-review`,
`my-pr-review-new-commits`, `my-pr-review-submit`, `my-pr-full-review`, `my-pr-comment-verify`, `my-pr-comment-refinement`, `my-pr-comment-final-pass`,
`my-pr-comment-remove-suggestions`, `my-pr-comment-condense`,
`my-pr-comment-preexisting` (the last pass of every review), `my-pr-demo-changes`,
`my-pr-demo-issue`, `my-pr-address-feedback`, `my-loop-code-pr`.

**Review passes** (each run as a separate pass by `my-pr-review`)
`my-pr-review-acceptance-criteria`, `my-pr-review-acceptance-verify`, `my-pr-review-simplify`,
`my-pr-review-side-effects`, `my-pr-review-component-reuse`,
`my-pr-review-design-fidelity`, `my-pr-review-a11y`, and `my-pr-review-test-coverage`.

**CI and dependencies**
`my-ci-triage`, `my-ci-fix`, `my-dependabot-review`, `my-dependabot-fix`.

**Jira (SURE project)**
`my-jira-bug-review`, `my-jira-bug-reproduce`, `my-jira-bug-fix`, `my-jira-bug-stuck`.

**Media and evidence**
`my-browser-screenshot`, `my-browser-screenshot-comparison`, `my-browser-record-video`,
`my-a11y-axe-screenshot`, `my-a11y-screenreader-video`, `my-video-censor-ip`.

**Accessibility review and code hygiene**
`my-pr-review-a11y` (the accessibility pass, one of the review passes), `my-code-comment-refinement` (runs
before every commit).

**Sharing a workspace**
`my-server-shared-dev`, `my-server-shared-storybook`, and `my-rancher-share` (your shell and extension
builds in front of a real Rancher, as a `rancher-share` Apps Plus app) and `my-storybook-share` (a Storybook
build through the same app). Both shares are removed with the workspace that made them.

**Changing the skills themselves**
`my-skill-upsert`: turns the tweaks asked for in a conversation into edits here, and `skill-upsert.mjs`
publishes them - checks, commit to `main`, and a refresh of every workspace on the node.

**Writing**
`my-text-unslop`.

Two directories are kept for fidelity with the harness rather than because they are current:
`record-browser-video` is the older copy of `my-browser-record-video`, and `review-pr` is a
deprecated alias that points at `my-pr-review`.
