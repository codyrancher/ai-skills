---
name: my-pr-review-acceptance-criteria
description: Write the acceptance criteria a pull request is judged against, from its original issue and every comment on it, into /workspace/artifacts/review/acceptance-criteria.md - numbered, testable, each linked to the words in the thread that ask for it. The first pass of my-pr-review and the input to my-pr-review-acceptance-verify; use on its own when asked what a PR or an issue has to do to be done.
---

A review that only reads the diff checks the code against itself. This pass writes down what the change was supposed to do, before anyone looks at what it does, so `my-pr-review-acceptance-verify` has something to measure against that the PR did not write.

It reads and writes a file. It files no comments and never drives the browser.

## 1. Find the issue

```bash
PR=<number>
gh pr view $PR -R rancher/dashboard --json title,body,url,closingIssuesReferences
```

`closingIssuesReferences` is the issue the PR closes. When it is empty, look in the body for `Fixes #N`, `Part of #N` or a link. A PR that is only **part of** an issue is held to the part it claims: mark the other criteria "not in this PR" rather than leaving them for the verify pass to count as gaps.

No issue at all: derive the criteria from the PR description, and say at the top of the file that this is where they came from. It is a weaker standard, and the reader should know.

## 2. Read the whole thread

```bash
gh issue view <N> -R rancher/dashboard --json title,body,url,labels,milestone,comments \
  --jq '{title, url, labels: [.labels[].name], milestone: .milestone.title, body,
         comments: [.comments[] | {who: .author.login, role: .authorAssociation, at: .createdAt, url, body}]}'
```

Every comment, not the opening post. Issues drift, and the comment that settles what "done" means is often the last one. Follow a linked issue or design when the thread defers to it. Images in the thread are part of it: download them (`curl -sL <url> -o <file>`, or a screenshot in a `--new-tab` when that fails) and Read them.

## 3. Decide what goes in

The judgement is yours. These are the rules it follows:

- **What was asked.** The expected behaviour in the issue, and the observation its reproduction steps end on, turned the right way round: "the Name field shows an inline required error", not "no error appears".
- **What the thread changed.** A maintainer or the assignee (`role` of `MEMBER`, `OWNER` or `COLLABORATOR`) narrowing, widening or redefining the ask overrides the opening post. "This also happens in X" goes in when a maintainer accepted it or it is plainly the same defect, and under out of scope otherwise.
- **What a design says.** A Figma link or a mock in the thread becomes one criterion, "matches <link>", with the detail left to `my-pr-review-design-fidelity`.
- **Non-functional asks somebody made.** Roles and permissions, a Rancher version, performance, accessibility, translations.
- **A few implied criteria, only where the change would plainly be judged on them:** the original flow still works, the roles the issue names can do it, a visual change holds in light and dark. No boilerplate ("code is clean", "tests pass"). Every criterion has to be one this PR could fail.
- **Leave out** +1s, workarounds, speculation nobody adopted, and complaints that sit next to the issue rather than in it. List the last of those under out of scope, so leaving them out is not mistaken for missing them.

When the thread disagrees with itself and nobody settled it, write both readings under open questions and pick neither.

## 4. Write the file

`/workspace/artifacts/review/acceptance-criteria.md`:

```markdown
# Acceptance criteria: <issue title>

Issue: <issue url> · PR: <pr url> · <n> comments read · <date>
<one line if the criteria came from the PR description, or the PR is only part of the issue>

## Criteria

**AC1.** Creating a PVC with an empty Name shows an inline "Name is required" error under the field, and Create does nothing.
- Asked for in: [issue body](<issue url>) "no validation error appears and the form silently stays put"
- Kind: stated
- Check by: the issue's steps 1-5 in the PR build; the error text comes from `t()`.

**AC2.** The StorageClass form validates its Name the same way.
- Asked for in: [@maintainer, 2026-09-02](<comment url>) "this should apply to the StorageClass form too"
- Kind: agreed in discussion
- Check by: Storage > StorageClasses > Create, empty Name, Create.

## Not in this PR
- <criteria from the part of the issue this PR does not claim, if any>

## Out of scope
- Bulk-delete confirmation wording, raised in [a comment](<url>); a separate issue.

## Open questions
- [@reporter](<url>) wants the button disabled, [@maintainer](<url>) wants an error on click. Unsettled.
```

Every criterion carries its source: a link to the issue body or to the comment (the `url` in the JSON above is the comment's permalink), and the words that ask for it, quoted. That link is what the verify pass points at when it reports a gap, and a criterion without one is a reviewer's opinion.

One behaviour per criterion, numbered in the order a reviewer would test them. "AC3 is not met" is a gap someone can act on; "AC3 is partly met" usually means AC3 was two criteria.

## Finish

Report the file path, the number of criteria by kind, anything put out of scope or not in this PR, and any open question a human has to settle before the verify pass can call it.
