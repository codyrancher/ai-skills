---
name: my-fix-verify
description: Adversarially verify a rancher/dashboard change before it becomes a commit. Self-review the diff hunting for the reason to reject it, prove the change is covered (100% unit coverage of the changed lines, measured, plus an e2e test of the user-facing behavior, mutation-tested with my-fix-verify-tests), and sweep secondary regressions and edge cases beyond the happy path with my-fix-verify-side-effects. Use after a fix is written and before committing, or on its own when asked to review, sanity check, or find holes in a working-tree change.
---

Read your own diff as if someone else wrote it and you have been asked to find the reason to reject it. Four passes, all required: self-review, test mutation verification (`my-fix-verify-tests`), side-effects sweep (`my-fix-verify-side-effects`), and our PR review passes (`my-pr-review`) run locally against the working tree. The point of doing this before the commit exists is that going back to the plan is still cheap.

A pass that finds nothing is a pass you did not do properly. Each section below ends with something you must be able to state, not just check off.

## Pass 1: self-review the diff

```bash
cd /workspace/dashboard
git diff
git status    # nothing stray: no debug logs, no .orig files, no committed screenshots or videos
```

Answer each of these out loud in your summary, honestly:

- Does this fix the reported issue, or only the one case I happened to test? Name a second case covered by the same change and confirm it.
- What is the most likely way this breaks something else, and have I actually looked at that thing? Not "probably fine".
- Is anything here unrelated to the issue? Remove it. Opportunistic cleanups, reformatted untouched lines, and stray import reordering all cost the reviewer attention and none of them are the fix.
- Would a reviewer who has never seen this issue understand why each hunk exists? If not, the code needs a comment or the PR needs a better description.
- Did I add a special case? A conditional keyed on a specific resource type, route, field value, or role is the thing `my-root-cause-analysis` rejects. If one survived into the diff, justify it in a sentence or take it out.
- Leftover `console.log`, commented-out code, `TODO`s, or debugging state?
- If I were the reviewer, what would I ask about first? Answer it pre-emptively in the PR description.

Repo conventions that fail review on sight:

- **No user-facing strings in code.** Labels go in `assets/translations/en-us.yaml`, referenced as `t('path.to.key')`.
- **Both themes.** Use existing CSS variables, never literal colours, and look at the result in light and dark.
- **Accessibility counts as correctness.** Interactive elements need a real accessible name, keyboard reachability, and correct roles. If you touched one, check the others nearby.
- **Never use em dashes** in code, comments, translations, or anything else you write.

## Pass 2: prove there is a test covering the change

"There are tests in that file" is not coverage. Coverage means **a test that fails without your fix and passes with it**. Prove it, do not assert it.

1. Write or update the test at the seam named in the plan (a model getter, a formatter, a util, a component's rendered output). Follow the neighbouring specs' structure; do not introduce a new testing style.
2. Confirm it passes:

   ```bash
   npx jest --ci <path to spec>
   ```

3. **Confirm it fails without the fix.** Revert only the source change, keep the test, and re-run:

   ```bash
   git stash push -- <changed source files>
   npx jest --ci <path to spec>      # must FAIL, and fail for the right reason
   git stash pop
   ```

   If it still passes, the test does not test the fix. Rewrite it. This step catches more useless tests than any amount of reading.

4. Assert the behaviour, not the implementation. A test that mirrors the code line for line passes forever and protects nothing.

5. **Measure: 100% unit coverage of the lines you changed.** Not of the whole file, and not "the new tests look thorough": every statement, function and branch on a changed line has to run. The user asked for it on every fix ("Be sure to have 100% unit test coverage for our changes"):

   ```bash
   cd /workspace/dashboard
   node /workspace/.claude/skills/my-fix-verify/changed-coverage.mjs <spec>...   # or no specs: Jest's related tests
   ```

   It exits 0 only at 100%, and otherwise lists the lines that never ran. Add tests until it passes, and put its per-file line (`statements 8/8, functions 3/3, branches 5/5`) in your report. For a `&&`/`||` condition, also check by reading that each operand was the one to short-circuit in some test: v8 can count a chain as one branch.

6. **Add an e2e test for the user-facing behavior** ("add appropriate e2e tests"). A Cypress spec that walks the reproduction path and asserts the fixed outcome, next to its neighbors under `cypress/e2e/tests/` (a component-level behavior that spans screens goes in `tests/components/`), with page object methods in `cypress/e2e/po/` rather than raw selectors in the spec, and `tags` that match an entry in `.github/workflows/test.yaml` so CI actually runs it. Use `cypress-real-events` (`realClick`, `realMouseDown`, `realPress`) when the bug depends on what the browser itself does with input, since `trigger` only dispatches an event. Run the existing specs that cover the same screens as well.

7. **Run `my-fix-verify-tests` to mutation-test both unit and e2e specs.** Do not stop at a whole-file revert: `my-fix-verify-tests` verifies the whole-fix revert on both Jest and Cypress, mutates each individual condition, binding, CSS rule, and tolerance to confirm no test passes vacuously, audits Cypress intercepts/assertions, and runs `cd /workspace/dashboard/cypress && yarn build-pkg --verify` whenever `cypress/` was touched.

**When there is genuinely no seam:** a change with no executable lines (styles or translations alone) has nothing for step 5 to measure, and a fix with no user-visible behavior has no e2e path. Say so explicitly, and write precise manual test instructions in the PR instead, at the same level of detail as the reproduction procedure. That is a real answer; silence is not.

### Running Cypress in a leased workspace

The `e2e` runner (`tools start e2e`, `.claude/rules/tools.md`) needs a Rancher with a local admin, which a workspace Rancher signed into with GitHub does not have. Use a Rancher of your own:

- `tools start rancher`, then `tools target dev-server $(tools url rancher)`. Its bootstrap password is `CATTLE_BOOTSTRAP_PASSWORD` in that tool's pod spec; read it into a `chmod 600` file outside the checkout and `artifacts/`, source it inside the runner, never put it on a command line, and delete it when done.
- Run `cypress/e2e/tests/setup/rancher-setup.spec.ts` once against the fresh instance, then your specs with `TEST_SKIP=setup`, `TEST_BASE_URL=$(tools url dev-server)` and `API` unset, so requests go through the dev server's proxy.
- Check `curl -sk $(tools url rancher)/rancherversion` first. Master's login page needs `/v1-public/authproviders`, which v2.12 lacks: every spec then fails waiting for `login-submit`. The tool keeps its state in an `emptyDir`, so moving its own deployment to the shared Rancher's version gives a fresh instance with the same bootstrap password.
- `e2e-shell` execs with `kubectl` from the agent pod. If it says it "runs from the agent pod" even as a command of its own, the shell is in the workspace pod, which has neither `kubectl` nor rights on the runner's namespace: run the same `kubectl exec` (copy it from `bin/e2e-shell`) with a checksum-verified `kubectl` and a kubeconfig for `$RANCHER_URL/k8s/clusters/local` carrying `RANCHER_TOKEN`, both in the scratchpad, and delete the kubeconfig after.

If Cypress still cannot run, the spec is still written and committed: say in the report that it was not run, and why.

## Pass 3: sweep for edge cases and side effects

Run `my-fix-verify-side-effects` first to check beyond the happy path (downstream live updates and follow-up writes, global CSS leaks into extensions, fallback/default selections when disabling options, sibling-flow parity and invalid/empty inputs, keyboard and accessibility-tree reachability, and leftover issue workarounds).

Then work the rest of the list. For each item, either name what you checked and what you saw, or say why it does not apply.

**The regression surface.** Every other caller of the code you changed, from the plan's blast-radius list. Visit each one in the running UI once. This is where a narrow-looking fix gets caught breaking a sibling screen. If the list has grown since the plan, re-grep:

```bash
cd /workspace/dashboard && grep -rn "<changed symbol>" --include=*.vue --include=*.ts --include=*.js .
```

**What removed code was protecting.** When the change deletes or loosens a guard (a condition, an early return, `?.`, a `|| default`, a try/catch), find out why it was there before you trust that it is safe to go: `bash /workspace/.claude/skills/my-fix-verify/regression-sweep.sh` names the commit that added each removed guard, the issue or PR it cites, and the tests that touch it. Open each cited issue and check its scenario still works with your change. Judge it the way the PR's reviewer will: a regression a reviewer would call out counts even when no test fails. The user asked for exactly this sweep by hand ("We deleted an entire guard... make sure an old issue won't resurface", "I meant regressions that the reviewer may call out even if it doesn't have a test failure").

**Boundaries.** Empty state, exactly one item, many items, very long strings, missing or `null` fields, unicode. Bugs in this codebase cluster at zero and at one.

**States.** Loading, error, and success. Does the fix hold while data is still in flight, and when the request fails?

**Permissions.** If the change touches anything gated by RBAC, check it beyond generic `Admin` vs `Standard User`: include `User Base`, cross-scope ownership (a user who owns one cluster/project while only a Member on another), and granular View vs Manage roles. A fix that assumes admin visibility or global scope is a common failure here.

**Themes and i18n.** Light and dark. Any new string actually resolves and is not a raw key.

**Interactions.** Anything that shares state with what you changed: sorting, filtering, pagination, the resource's own detail and edit views, and the same component used on another resource type.

**Then run the real checks once, unscoped:**

```bash
yarn lint          # full repo, a few minutes, but the pre-push hook runs it anyway
yarn type-check
npx jest --ci <the suites covering your files>
```

The pre-push hook lints the whole repo, so a lint failure skipped here just fails later and slower.

## Pass 4: run our PR review process locally

Before committing, run the applicable passes from `my-pr-review` against the working-tree diff (without filing GitHub comments; fix real findings directly in the checkout instead):

- **Acceptance verification** (`my-pr-review-acceptance-criteria` + `my-pr-review-acceptance-verify` against the issue text and comments)
- **Simplification** (`my-pr-review-simplify`)
- **Component reuse** (`my-pr-review-component-reuse`, when introducing a component)
- **Design fidelity** (`my-pr-review-design-fidelity`, when a mock or Figma link exists)
- **Accessibility** (`my-pr-review-a11y`, when UI is rendered)

(`my-pr-review-test-coverage` and `my-pr-review-side-effects` are already covered by Passes 2 and 3 via `my-fix-verify-tests` and `my-fix-verify-side-effects`.) A pass with nothing in scope stops in one line. If a pass surfaces a real bug, gap, or accessibility regression, fix it and re-run the affected verification checks before moving to Verdict.

## Verdict

Close with one of:

- **Ready.** The diff, the failing-without-the-fix test, the regression surface you walked, and the edge cases you checked, each with what you observed.
- **Not ready.** What the self-review or the sweep turned up, and which phase to go back to. Going back to the plan is the correct outcome when the fix turns out to be at the wrong altitude, and it is much cheaper now than after review.

Never report "verified" for something you reasoned about but did not run or look at. Say which items were checked in the running UI and which were checked by reading the code; they are not the same claim.
