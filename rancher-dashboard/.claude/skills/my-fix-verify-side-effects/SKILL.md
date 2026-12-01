---
name: my-fix-verify-side-effects
description: Adversarially sweep beyond the happy path of a rancher/dashboard change for real, non-stylistic bugs - lifecycle/concurrency/stale-response/refresh/leak bugs, CSS/theme-contrast/viewport/extension-API leaks, unsafe defaults/no-op submits/pristine-render/dirty-state bugs, sibling-flow/hostile-input/pagination bugs, RBAC/auth/XSS security holes, keyboard/AT/console-warning regressions, and legacy-data/workaround hygiene. Run inside my-fix-verify Pass 3 and my-pr-review-side-effects, or on its own before committing or pushing.
---

A fix that makes the reported symptom disappear can still leave a worse problem one click later, on a hard refresh, under a slower network, on a sibling screen, for a non-admin user, or inside an installed extension. Ignore style and naming preferences; hunt ruthlessly for real correctness, security, accessibility, and regression bugs. Walk every check below that applies to the diff, testing in the running UI wherever possible. For each item, state what you checked and what you observed, or why it does not apply.

## 1. Downstream lifecycle, concurrency, and state integrity

Do not stop the check the moment the page renders or the action succeeds. Keep using the screen and stress its timing and lifecycle:

- **Live updates, follow-up writes, and failed saves:** If the fix touches store actions, caching, routing, or resource loading, modify the resource externally (or from another tab) after hitting the fixed path and confirm the view still live-updates. Perform follow-up actions (scale, edit, save, delete) without `409 Conflict` errors or stale `resourceVersion` state, and confirm a failed save does not leave cached Vuex/Norman models mutated.
- **Throttled networks, out-of-order responses, and lifecycle boundaries:** For async, loading, or race fixes, test under simulated slow network conditions (Fast 4G / delayed requests). Check stale-response races (an older slow response arriving after a newer fast one), paths where work triggers *before* unmount (router navigation guards), and chained/deferred fetches that fire after an intermediate dependency finishes.
- **Competing callers on the same screen:** When guarding, deduplicating, or canceling store requests, check screens where multiple components fetch the same resource type simultaneously (for example, one paginated and one unpaginated) so protecting one caller does not starve another. Never dismiss a CI E2E failure as a flake if it exercises the changed store or fetch path.
- **Hard refresh, deep links, and browser Back/Forward:** Reload directly on the affected URL (cold boot with empty Vuex store), navigate away and press Back, and open the URL in a fresh tab. Fixes that rely on state populated by a previous screen break on hard reload or deep link.
- **Multi-tab, logout, user switch, and cluster switch:** Check what persists in `localStorage`, `sessionStorage`, module-level caches, or Vuex across logout, switching users, switching clusters, or two tabs open at once.
- **Store module, API actions, and scaling types:** Confirm the right store module is used (`cluster` for Steve, `rancher` for Norman, `management` for management), resource types come from `@shell/config/types`, and store actions (`find`, `findPage`, `findAll`, `fetchResourceSummary`) are used instead of raw `<store>/request` where one fits. Never fetch every row of a scaling resource (`clusters`, `nodes`, `pods`, `secrets`, `events`) via `findAll` or `pagesize=100000` - use `findPage`, counts/summaries, or a paged select instead.
- **Vue reactivity, direct DOM, and unwired code:** Watch for missing `:key` on `v-for`, non-reactive mutations or missing `ref`/`reactive` wrappers, direct DOM manipulation bypassing Vue reactivity, and newly defined props or classes that no parent/template actually wires up (often a sign of a half-connected change).
- **Event listener, observer, and timer cleanup:** Confirm any new `window`/`document` listener, `ResizeObserver`/`MutationObserver`, `setInterval`/`setTimeout`, or Vuex watcher/subscription is torn down in `beforeUnmount`/`onUnmounted` and is not duplicated on component reuse or route-param changes.

## 2. Global CSS, themes, layout, and extension blast radius

Whenever the diff changes styles, theme tokens, shared components (`pkg/rancher-components`, `@rancher/shell`), or product/route registration:

- **Scoped vs global styles and style piercing:** Prefer `<style scoped>` (or tightly scoped classes) for dashboard-only rules so lazy-loaded styles do not leak into extension-bundled components depending on navigation order. Avoid `:deep()`, `::v-deep`, and `/deep/` piercing that leaks across component boundaries or breaks child encapsulation.
- **Theme contrast across all interactive states:** Check light, dark, and Prime themes not only at rest, but in **hover, focus, active, selected, disabled, and error** states. Verify contrast meets WCAG AA (4.5:1 for text, 3:1 for non-text UI components and borders).
- **Viewport, overflow, and long-string stress:** Check narrow viewports, long unbroken strings (cluster/namespace/resource names, longer translations), and scrolled/sticky containers (dropdowns, poppers, modals, tooltips clipping or detaching).
- **Extension and `@rancher/shell` API compatibility:** Any changed prop, default, event, slot, composable, store action, or CSS variable in `shell/` or `pkg/rancher-components` can break extensions built against an older shell. Test navigation between dashboard lists and installed extensions, and when touching plugin/product registration or routing, check extensions that both define their own product and extend another extension's product (verifying side-nav highlight and `onLeave` hooks).

## 3. Forms, defaults, validation, and destructive actions

Whenever the diff touches forms, dialogs, editors, or option lists:

- **Safe defaults when restricting options:** Disable the default option and open the form fresh. Confirm what becomes selected and what clicking Create/Save submits without touching the field. Disabling a lower-privilege option must never fall back to a higher-privilege or destructive default.
- **Submit gating and accidental submission:** If clearing a disabled default leaves nothing selected, verify Create/Save is disabled or blocked by validation rather than closing as a silent no-op with zero API calls. Check rapid double-click and pressing `Enter` inside inputs (confirm `Enter` does not accidentally trigger a remove/add row button or double-submit).
- **Pristine initial renders and `_VIEW` mode:** Open every sibling Create, Edit, Clone, and View-only (`_VIEW`) form that shares the component fresh. Confirm no premature validation errors or undismissable error banners appear on load, and no controls remain editable in `_VIEW` mode.
- **Dirty state, cancellation, and Form <-> YAML sync:** Changing a value, canceling/closing, and reopening must not leak stale edits. Switching between Form and Edit as YAML must preserve edits in both directions without dropping fields or injecting `undefined` keys.

## 4. Data integrity, sibling flows, and hostile inputs

- **Flow parity and metadata sanitization:** Compare Create, Edit, Clone, Bulk Actions, Form vs Edit as YAML, and sibling scopes (Cluster / Project / Global / Namespaced). Ensure deleting keys behaves consistently across Edit and Clone, and pasting an existing resource's YAML into Create strips system metadata (`resourceVersion`, `uid`, bootstrapping labels, lifecycle annotations, finalizers) just like Clone does.
- **Empty, wrong-kind, wrong-type, and special-character inputs:** For YAML, JSON, search, or text inputs, test an empty document, a different resource `kind`, omitted required fields, **wrong-type field values** (object or string where an array is expected, `null` entries in arrays), internal `_`-prefixed keys, and special characters (`/`, spaces, unicode, regex metacharacters). Invalid input must fail with a clear error rather than silently coercing to empty and wiping data or throwing a client `TypeError`.
- **Pagination and scale:** Test both server-side pagination (`steve-pagination`) and client-side lists, plus 0 items, 1 item, and large lists (watch for O(N^2) work or per-row store dispatches inside table cell getters).
- **Shared logic:** If the fix duplicates the same guard or helper across sibling editors, consolidate it so they cannot drift apart.

## 5. Security, RBAC, and tenant isolation

- **RBAC scope matrix:** When permissions apply, test beyond generic Admin vs Standard User: include `User Base`, **cross-scope ownership** (a user who owns one cluster/project while only a Member on another), and granular **View vs Manage** roles. Confirm missing schemas or `403 Forbidden` responses degrade cleanly without crashing the screen.
- **Auth and redirect safety:** For login, redirect, or query-param handling, reject open redirects (`//evil.com`, external origins) and ensure tokens or sensitive data never leak into URLs, console logs, or `localStorage` across users.
- **XSS, `v-html`, and dynamic execution:** Never use `v-html` (use `v-clean-html` or plain text interpolation instead) or `eval()`/dynamic code execution. Any rendered Kubernetes field (labels, annotations, descriptions) or rich tooltip must be sanitized or plain text.

## 6. Keyboard, assistive technology, and runtime hygiene

- **Keyboard-only and focus management:** Walk the flow with `Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, and arrow keys. Confirm focus is visible, modals/drawers trap focus and restore it on close, and disabled controls/tooltips expose their reason without a mouse.
- **Accessibility tree (`a11y axtree`):** Inspect with `a11y axtree` (see `.claude/rules/accessibility.md`) to confirm roles, accessible names, `aria-controls`/`aria-describedby` IDREFs resolve, and dynamic state changes (`aria-expanded`, `aria-disabled`, error alerts) appear in Chromium's computed AX tree.
- **i18n and user-facing states:** Check that all user-facing strings (labels, placeholders, tooltips, errors) exist in `shell/assets/translations/en-us.yaml` and use parameterized `t('key', { name })` rather than string concatenation. Confirm empty, no-data, and disabled states explain *why* and what to do next, and that raw internal IDs or UUIDs are not shown where human labels exist.
- **Console, network, and allowlist hygiene:** Watch DevTools console and network tab during the fixed flow. Confirm zero new Vue warnings (invalid prop type, missing key, prop mutation), zero unhandled promise rejections, zero unexpected 400/404 background requests, and no stale server-side pagination/sorting allowlists (`VALID_FIELDS`).

## 7. Backward compatibility, leftover workarounds, and guard comments

- **Legacy persisted data:** If the change reads or writes `localStorage`, user preferences, URL query params, or K8s annotations/CRs, verify it handles data written by older Rancher versions (missing fields, legacy shapes, corrupted JSON) without breaking.
- **Leftover workarounds:** Grep the repo for the issue number and related workarounds in code or Cypress specs that say to remove them once this issue is fixed:

  ```bash
  cd /workspace/dashboard && grep -rn "<issue-number>" shell/ pkg/ cypress/
  ```

  Remove workarounds that are now obsolete, or explicitly note why they must stay.
- **Preserve "why" comments on non-obvious guards:** When editing an existing guard or adding a seemingly redundant override, keep a concise one-line comment explaining what breaks if it is removed.

## Report

List each of the 7 sections with what you actually exercised in the running UI vs what you checked by reading code, plus every real issue you caught and fixed before committing.
