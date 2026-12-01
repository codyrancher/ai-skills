---
name: my-pr-review-side-effects
description: The unintended-consequences pass of a rancher/dashboard PR review - follow everything the PR changes that other code can see (exports, a shared component's props and events, styles, translation keys, test ids, requests, routes, the @rancher/shell API extensions import) out to every other user of it, and file what the change breaks or alters there that it did not mean to. One of my-pr-review's passes; use on its own when asked what else a PR could break.
---

The base review asks whether the change does what it means to. This pass asks what else it does. The bug here is never in the diff's own lines: it is on a screen, a resource type or an extension the author never opened, which is how it ships.

## 1. List what the PR changes that something else can see

```bash
PR=<number>
gh pr diff $PR -R rancher/dashboard --name-only
gh pr diff $PR -R rancher/dashboard
```

From the diff, write the list. Each entry has users outside the diff:

- **Shared code**: a function, getter, mixin, composable, model method, store action or util.
- **A shared component's contract**: a prop added, removed, renamed or given a new default; an event renamed or no longer emitted; a slot removed; markup that parents style or query.
- **Styles**: an unscoped `<style>`, a global selector, anything under `shell/assets/styles/`, a theme variable.
- **Strings and ids**: a translation key renamed or removed (every locale under `shell/assets/translations/`), a `data-testid` changed or removed.
- **Behaviour on the wire**: a request added, removed, repeated or moved into a loop; polling or a watcher that now fires more often; a store or cache entry written in a new shape.
- **Routing and products**: a route, a nav entry, a product registration, a feature flag or a setting read differently.
- **The extension API.** `shell/` is published as `@rancher/shell`, and extensions import its components, mixins and utils. A changed signature or prop there breaks extensions that are not in this repository.

## 2. Follow each one out

```bash
cd /workspace/dashboard
grep -rn "<symbol, key or test id>" shell pkg cypress --include=*.vue --include=*.ts --include=*.js --include=*.yaml
```

For each user you find, decide what the change does to it. Then go and look at every one that could plausibly break: open it in the PR build (`https://localhost:8005`, in a tab of your own), as the roles that reach it, in light and dark if styling moved. Apply all 7 sections of `my-fix-verify-side-effects` (and `my-fix-verify` Pass 3) to both this PR's code and its callers, focusing strictly on real bugs and regressions (never style or preference nits):

1. **Downstream lifecycle, concurrency, and state integrity:** live updates, follow-up writes/409s, failed-save store mutations, throttled networks (Fast 4G / delayed requests), stale out-of-order responses, pre-unmount router guards and chained fetches, competing same-screen store callers, hard refresh / deep link / Back-Forward, multi-tab / logout / user-switch / cluster-switch state, store module/action correctness and no `findAll`/`pagesize=100000` on scaling types (`clusters`, `nodes`, `pods`, `secrets`, `events`), Vue reactivity / `v-for` `:key` / unwired props, and listener/observer/timer cleanup.
2. **Global CSS, themes, layout, and extension blast radius:** navigation-order extension CSS leaks, avoiding `:deep()`/`::v-deep` piercing, light/dark/Prime contrast across hover/focus/disabled/error states, narrow viewports / long strings / sticky overflow clipping, `@rancher/shell` and `pkg/rancher-components` backward compatibility, and multi-extension product/routing interactions.
3. **Forms, defaults, validation, and destructive actions:** disabled-option fallback escalation, silent no-op submits when nothing is selected, Enter-key / double-submit traps, pristine initial renders and `_VIEW` mode across sibling forms, dirty-state leaks on cancel, and Form <-> YAML sync.
4. **Data integrity, sibling flows, and hostile inputs:** Create/Edit/Clone/Bulk/Scope parity, YAML-paste metadata sanitization, empty / wrong-`kind` / wrong-type field values silently coercing to empty, `_`-prefixed internal keys, special characters, and server-side vs client-side pagination scale.
5. **Security, RBAC, and tenant isolation:** cross-scope ownership and granular View vs Manage roles, missing-schema / 403 degradation, open redirects / token leakage, no `v-html` (use `v-clean-html`) or `eval()`.
6. **Keyboard, AT, i18n, and runtime hygiene:** keyboard-only navigation and focus trap/restore, `a11y axtree` roles/names/IDREFs, parameterized `t('key', { ... })` (no string concatenation) and clear empty/disabled states without raw IDs/UUIDs, and zero new console/Vue warnings, unhandled rejections, or stale server-side pagination allowlists (`VALID_FIELDS`).
7. **Backward compatibility and cleanup:** legacy `localStorage`/preference/URL shapes, obsolete workarounds referencing the fixed issue, and preserved "why" comments on non-obvious guards.

Where these usually hide in this repository:

- The same component on another resource type, list or detail page, or in `pkg/rancher-components`.
- `cypress/e2e/po/` page objects keyed on a `data-testid` or class the PR changed.
- Other locales still carrying a key the PR renamed in `en-us.yaml`.
- A getter or model property list views call once per row: free on one row, slow on a thousand.

## 3. File what is real

A consequence earns a comment when you saw it, or traced it to a concrete user whose behaviour changes. "This might affect other callers" is not a finding; "the Secrets list's `ResourceTable` now sorts by the new key and drops its namespace column" is.

File it the way `my-pr-review` describes, anchored on the line that causes it, with a permalink to the code it affects and the capture that shows it. Say whether it is a bug or a behaviour change the author may have intended; an intended one still belongs in the PR description, so the comment can ask for that.

Read `localComments` and `reviewComments` first and do not repeat a point already made.

## Finish

Report the list from step 1, each user you checked and how (in the UI, by a test, by reading), and the comments filed. Say which were checked by reading only.
