---
name: my-pr-review-component-reuse
description: The component-reuse pass of a rancher/dashboard PR review - for every component the PR introduces, look for an existing one that already does the job, or one that could with a small, general change, and suggest using it instead. One of my-pr-review's passes; stops in one line when the PR introduces no component. Use on its own when asked whether a new component duplicates an existing one.
---

Every near-copy of a component is a second place to fix the next bug, a second accessibility audit, and a second thing to restyle when the design system moves. This pass catches the copy in the PR, where not adding it is still free.

## 0. Does the PR introduce a component?

```bash
PR=<number>
gh pr diff $PR -R rancher/dashboard --name-only | grep '\.vue$'
gh pr view $PR -R rancher/dashboard --json files --jq '.files[] | select(.deletions == 0 and (.path | endswith(".vue"))) | .path'
```

A component here is a new `.vue` file, or a block inside a changed template that is a component in all but name (its own inputs, its own state, repeated). If there is none, say so in one line and stop.

## 1. Find what already exists

For each new component, write what it is in one line ("a dropdown button with a split primary action") and list its parts: inputs, events, slots, states, markup. Then search by what it does, not what it is called, because the existing one rarely shares a name:

- **`pkg/rancher-components/src/components/`**, the design system: `RcButton`, `RcButtonSplit`, `RcDropdown`, `RcIcon`, `RcIconTooltip`, `RcItemCard`, `RcSection`, `RcSeparator`, `Banner`, `Card`, `Pill`, `BadgeState`, `LabeledTooltip`, `Accordion`, `StringList` and the `Form` inputs. New UI is built from these first. Their stories under `storybook/src/stories/` show what each can already do.
- **`shell/components/`** and **`shell/components/form/`**, the dashboard's own: `ArrayList`, `KeyValue`, `LabeledSelect`, `SortableTable`, `ResourceTable`, `Tabbed`, `CruResource` and the rest.
- **The same markup elsewhere**: grep for the classes, roles and distinctive child components the new one uses.

```bash
cd /workspace/dashboard
ls pkg/rancher-components/src/components shell/components shell/components/form
grep -rln "<distinctive class, role or child component>" shell pkg --include=*.vue | head -20
```

## 2. Decide

For each new component, one of:

- **Use X as it is.** X covers every part from step 1, perhaps through a prop, slot or mode the author missed.
- **Make X slightly more general, then use it.** X covers most of it, and the rest is a small, general addition: a prop, a slot, an event. Name the addition, check X's current callers are unchanged by it (`grep -rn "<X>"`, then read them), and say why it belongs in X rather than in a wrapper.
- **The new component is justified.** Nothing fits without contorting an existing one. File nothing.

The bar is that the result is simpler for the codebase, not only for this PR. A generalisation that adds a mode flag with two branches through X's template is worse than a second component; so is one that changes X's behaviour for its existing callers.

## 3. File it

A pending comment, filed the way `my-pr-review` describes, anchored on the new component's first template line or where it is registered. Name the existing component with a permalink, say which of its features cover which part, and for the generalisation case the exact addition:

> `LabelsTable.vue` re-implements `KeyValue` read-only, which `KeyValue` already does with `mode="view"`; using it keeps the add/remove keyboard handling and paste parsing in one place.

Read `localComments` and `reviewComments` first and do not repeat a point already made.

## Finish

Report each new component, what you compared it with, and the decision with its reason. One line if the PR introduces none.
