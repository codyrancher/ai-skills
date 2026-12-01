---
name: my-pr-review-simplify
description: The simplification pass of a rancher/dashboard PR review - look for a meaningfully simpler way to write what the PR adds (less state, fewer layers, an existing util instead of a new one, a general fix instead of a special case) and suggest it only when the simpler version removes a real concept and behaves the same. One of my-pr-review's passes; use on its own when asked whether a PR could be simpler.
---

The question is not "would I have written it differently". It is whether the change carries complexity it does not need, the kind the next person to touch it pays for. Most PRs have nothing worth saying here, and that is a fine answer.

## 1. Read what was added

```bash
PR=<number>
gh pr diff $PR -R rancher/dashboard
```

Read the added code as a whole, not hunk by hunk. Complexity usually lives in the relationship between pieces: a watcher that keeps two values in sync, a prop passed through three components, a flag only one branch reads.

## 2. What counts as meaningful

Each of these has a simpler shape in this codebase:

- **State that could be derived.** `data` plus a watcher that copies or recomputes it, where a `computed` would do. Two sources of truth for one value.
- **A layer with one caller.** A wrapper, mixin, composable or helper used once that adds only indirection; an abstraction built for a second caller that does not exist.
- **Something that already exists.** A new util, formatter or composable that duplicates one in `shell/utils`, `shell/composables`, the store or the resource's model class. Search for the operation, not the name, and find it before you claim it. (Components are `my-pr-review-component-reuse`'s question.)
- **Special cases.** A conditional keyed on one resource type, route, field value or role, where a change one level down covers every case. `my-root-cause-analysis` explains why these cost more than they look.
- **Branches that cannot happen.** A guard for a value the types or the caller rule out, a `try`/`catch` around code that cannot throw, a fallback nothing reaches.
- **Hand-rolled control flow.** Promise chains and flags where `async`/`await` reads straight through; nested ternaries in a template that a named `computed` would explain.
- **Repetition inside the PR.** The same block three times with one value changed.

Never file: naming, formatting, ordering, a rewrite that is shorter but just as complex, a pattern the surrounding file already uses consistently (follow the file, even when you would prefer otherwise), anything the linter catches.

## 3. Prove the simpler version

A suggestion is only worth the author's time when it is right. For each candidate:

1. Write the simpler version in full, for the lines it replaces.
2. Check it behaves the same: every caller (`grep -rn "<symbol>" shell pkg --include=*.vue --include=*.ts --include=*.js`), every branch the original handles, and the specs that cover it. Run them against your version in a worktree, set up as `my-pr-review-test-coverage` describes, never in `/workspace/dashboard`: the dev server and the other passes are reading the PR's code there.
3. Weigh it. File it when it removes a concept (a watcher, a layer, a second source of truth, a special case) or a clear share of the code. Otherwise it is taste.

## 4. File it

A pending comment, filed the way `my-pr-review` describes, anchored on the first line of the code it replaces. One or two sentences on what can go and why that is safe, then the replacement: a GitHub `suggestion` block when it fits the anchored lines, a short snippet when it spans more.

> `filteredRows` and its watcher keep a copy of `rows` in sync by hand; a computed gives the same value with no second source of truth, and all three callers only read it.
> ```suggestion
> filteredRows() { return this.rows.filter((r) => r.matches(this.search)); },
> ```

Read `localComments` and `reviewComments` first and do not repeat a point already made.

## Finish

Report each suggestion filed (file, line, what it removes), the candidates you dropped and why, or one line saying the change is already as simple as it should be.
