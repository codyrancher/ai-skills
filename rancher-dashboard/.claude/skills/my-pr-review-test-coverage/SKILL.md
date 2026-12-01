---
name: my-pr-review-test-coverage
description: The test-coverage pass of a rancher/dashboard PR review - for every behaviour the PR adds or changes, find the unit (Jest) or e2e (Cypress) test that covers it and prove the unit test fails without the change; file each behaviour with no such test, with a sketch of the test it needs. One of my-pr-review's passes; use on its own when asked whether a PR is tested.
---

Coverage means what it means in `my-fix-verify`: **a test that fails without the change and passes with it.** A spec file next to the code is not coverage, and neither is a test that mounts the component without asserting the new behaviour.

## 1. List what needs a test

```bash
PR=<number>
mkdir -p /workspace/artifacts/review
gh pr diff $PR -R rancher/dashboard --name-only
gh pr diff $PR -R rancher/dashboard > /workspace/artifacts/review/pr.diff
```

Go through the source files the PR changes and list each behaviour it adds or changes: a branch, a computed, a model getter, a util, a handler, a rendered state. Leave out what has nothing to assert: translations alone, types, styles alone, config, comments, code only moved.

Then find the tests the PR adds or touches, and those that already exercise the changed files:

```bash
cd /workspace/dashboard
gh pr diff $PR -R rancher/dashboard --name-only | grep -E '(__tests__/|\.test\.(ts|js)$|cypress/e2e/)'
grep -rln "<component or function name>" shell pkg --include=*.test.ts --include=*.test.js
grep -rln "<data-testid or page object>" cypress/e2e
```

Jest specs sit in `__tests__/` beside the code or as `*.test.ts` next to it. Cypress specs are under `cypress/e2e/tests/`, their page objects under `cypress/e2e/po/`.

## 2. Prove each test actually catches regressions (follow `my-fix-verify-tests`)

1. It passes on the PR: `npx jest --ci <spec>`.
2. It fails without the change. Revert only the source files, keep the tests, and do it in a worktree: `/workspace/dashboard` is what the dev server and the other passes are reading.

   ```bash
   WT=/workspace/worktrees/review-without-change
   git -C /workspace/dashboard worktree add --detach $WT HEAD
   ln -s /workspace/dashboard/node_modules $WT/node_modules
   cd $WT && git apply -R --include='<source file>' /workspace/artifacts/review/pr.diff
   npx jest --ci <spec>                    # must FAIL, on the assertion about this behavior
   ```

   A test that still passes does not cover the behavior, however close it looks.

3. **Single-clause, boundary, binding, caller-shape, and mock/async audits (in the same worktree):** Whole-file reverts miss entangled tests. Temporarily mutate or remove individual added `&&`/`||` operands, boundary comparisons (`>` vs `>=`, `=== 0` vs `<= 0`), template bindings (tooltips, disabled state, ARIA, class/color forwarding), CSS/theme tokens, and error-handling `try/catch` guards. Check that unit tests use real runtime caller shapes/keys rather than only omitted defaults, that mocks do not mask the real Vuex/component contract where the bug lives, that async actions and negative assertions wait for `flushPromises()`/`nextTick()`, and that tests reset shared state (`localStorage`, store, module caches, created resources). Remove the worktree when done (`cd /workspace/dashboard && git worktree remove --force $WT`).

4. To see which added lines never run at all: `npx jest --ci --coverage --collectCoverageFrom='<source file>' <spec>`, compared with the diff's added lines. A line that never runs is certainly uncovered; a line that runs is not necessarily asserted, which is what steps 2 and 3 are for.

5. **Audit E2E specs, Cypress build, and PR claims:** For any Cypress spec added or modified, check that `cy.intercept` matchers are specific (cannot be satisfied by unrelated count/background requests), that the test actually reaches the fixed code path, and that assertions are non-vacuous (tolerances tighter than the bug on `master`; no `checkVisible()` on empty tables or `checkNotExists()` before an async render). Whenever `cypress/` is touched, run `cd /workspace/dashboard/cypress && yarn build-pkg --verify` (or note if blocked by the container). Also verify any test claims made in the PR description match what is actually pinned by tests. Say what e2e coverage was checked by reading vs run.

## 3. File the gaps

A behaviour with no test that fails without it is a gap. File one pending comment per gap, the way `my-pr-review` describes, anchored on the line that introduces the behaviour:

- What is untested, in one sentence, and which kind of test fits: a unit test for logic with a seam (a getter, a util, a computed, a component's output for given props), an e2e test for a flow across pages or a behaviour that needs a real Rancher behind it.
- The test it needs, sketched in a few lines in the style of the neighbouring specs, so the author sees the size of the ask.

> The new `local` branch in `canBulkDelete` has no test; a case in `shell/models/__tests__/` building the cluster with `id: 'local'` and asserting `false` covers it.

A test the PR adds that passes without the change is also a gap: say what it asserts instead.

When there is genuinely no seam (a purely visual change in an area with no component tests), ask for an e2e assertion if one is practical, and for manual test steps in the PR description if not. That is an answer; silence is not.

Read `localComments` and `reviewComments` first and do not repeat a point already made.

## Finish

Report each behaviour with the test that covers it (proven to fail without the change) or the gap filed, and which e2e coverage was checked by reading. Confirm the worktree is removed.
