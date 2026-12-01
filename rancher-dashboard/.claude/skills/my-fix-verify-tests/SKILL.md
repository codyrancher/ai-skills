---
name: my-fix-verify-tests
description: Adversarially mutation-test a rancher/dashboard fix's unit and Cypress E2E tests before committing. Proves every added condition, boundary, binding, CSS/theme rule, caller shape, error path, and E2E intercept fails a test when mutated or reverted, audits mocks/async flushes/test isolation, and runs the Cypress TypeScript build check. Run inside my-fix-verify Pass 2, or on its own whenever you want to prove a fix's tests cannot pass vacuously.
---

A green test suite proves only that the tests do not crash. It does not prove they catch the bug returning. This skill adversarially mutates the fix piece by piece and audits mocks, async timing, boundaries, and Cypress specs so no test can pass vacuously. Skip style and naming nits; hunt only for gaps where broken behavior would still stay green.

## 1. Whole-fix revert check (unit and E2E)

Revert only the production source files (keep all new and modified test files), then run every unit spec and Cypress spec that covers the change:

```bash
cd /workspace/dashboard
git stash push -- <changed source files>
npx jest --ci <unit specs>    # must FAIL for the right reason
```

For Cypress E2E specs, wait for the dev server to finish rebuilding after the revert (`Build finished`), then run the spec against the reverted build. It must fail on the actual regression assertion, not on an unrelated timeout or missing selector. Restore the source files (`git stash pop`) and confirm every spec goes green again.

If any test still passes with the fix reverted, it does not test the fix. Tighten its assertions or fix its setup before moving on.

## 2. Single-clause, boundary, binding, and caller-shape mutations

Whole-file reverts miss entangled tests where one test exercises two branches at once, or where a boundary, binding, style, guard, or non-default key has no assertion of its own. Walk every changed production hunk and mutate each piece on its own:

- **Compound conditions (`&&`, `||`, ternaries):** Remove or invert one operand at a time. If all unit tests still pass, another condition in the same test masked it. Add a focused case for that operand alone.
- **Boundary comparisons:** Flip off-by-one boundaries (`>` vs `>=`, `=== 0` vs `<= 0`, `length > 1` vs `length > 0`, `index !== -1`) and confirm a test fails.
- **Real runtime caller shapes, not just omitted defaults:** Check what arguments, identifiers, or options real callers pass at runtime. A unit test that omits an optional parameter only tests the default/fallback key, leaving bugs on explicit caller keys completely untested.
- **Template bindings, props, and attributes:** Temporarily remove each new binding (tooltip text, disabled state, ARIA attribute, class or color forwarding, event modifier) and re-run the component spec. Checking that an element exists is not the same as asserting its bound value or behavior.
- **CSS and theme-token assertions:** Confirm pixel, alignment, or contrast assertions are tighter than the actual bug on `master` and fail when the new CSS rule or theme token is deleted.
- **Error paths and behavioral nuances:** Revert each guard on its own (in-place vs copied updates, error-swallowing `try/catch` blocks, cache guards, cleanup hooks). For error-path tests (4xx/5xx rejections, malformed input, `localStorage` throwing), assert what happened *after* the error (error surfaced, state rolled back, no unhandled rejection), not merely that it did not throw.

Restore every temporary mutation immediately after observing the failure (leave the working tree clean of mutation edits when done).

## 3. Mock fidelity, async flushes, and test isolation

- **Assertion precision:** Prefer `toStrictEqual` over `toEqual` (catches stray `undefined` keys on payloads) and `toHaveBeenCalledWith(expectedArgs)` over bare `toHaveBeenCalled()` (proves the right payload and arguments were sent, not just that a call happened).
- **Mock-vs-real contract drift:** Check that mocked Vuex actions, getters, store models, `$route`, and API payloads match the real runtime shape (Steve vs Norman fields, `id` format, schema flags, pagination query params). If a unit test mocks away the very child component (`shallowMount`/stubs) or store action (`dispatch`) where the bug lives, mount the real child or invoke the real store action.
- **Async and timer flush traps:** Verify every async action and assertion is properly `await`ed and that negative assertions (`not.toHaveBeenCalled()`, `checkNotExists()`) run *after* `flushPromises()` / `nextTick()` or the triggering network request, not before async work has had a chance to fire.
- **State leakage and isolation:** Confirm new unit and E2E tests reset shared state (`localStorage`, `sessionStorage`, Vuex store, module-level caches/sets, created Kubernetes resources in `afterEach`) so test execution order cannot mask a failure or flake another spec.

## 4. E2E intercept, timing, and assertion audit

Read every new or modified Cypress spec with suspicion:

- **Specific intercept matchers:** Confirm each `cy.intercept` matches only the intended request (method, path, query params, or payload). Broad patterns can be satisfied by unrelated background requests (such as count requests), letting a race-condition test finish without ever triggering the race.
- **Code-path reachability:** Confirm the test waits for the triggering request or state transition before navigating or asserting, so the fixed code path is guaranteed to execute.
- **Non-vacuous assertions:** Watch out for helpers that pass on empty or unmounted state: `checkVisible()` can pass on a table with zero rows, and `checkNotExists()` can pass immediately before an async modal chunk finishes loading. Assert on a concrete row, value, or post-request state instead.

## 5. Cypress TypeScript build check and PR claims

- **Build check:** Whenever the diff touches anything under `cypress/`, run the same build verification CI runs in `check-cypress-build`:

  ```bash
  cd /workspace/dashboard/cypress && yarn build-pkg --verify
  ```

  Do not skip this because the spec ran in Cypress locally. A TypeScript error in a new spec breaks `check-cypress-build` for every PR once merged.
- **PR description accuracy:** Whenever a PR description claims a behavior is tested or pinned, verify that a mutation-tested spec actually covers it, and update the description after follow-up commits so claims never go stale.

## Report

Close with a mutation log listing:
- Each revert and single-clause/boundary/binding/caller-shape mutation you tried, the spec run, and the failure observed.
- Any mock, async, isolation, or E2E gap you caught and tightened.
- The `yarn build-pkg --verify` result (or "no cypress/ changes").
