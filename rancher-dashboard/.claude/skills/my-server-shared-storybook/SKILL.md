---
name: my-server-shared-storybook
description: Build this workspace's Storybook as a static site and publish it on its public preview, returning the link (sslip.io where the Rancher has one, otherwise Rancher's service proxy). Mirrors the dev-extension Share tab's "Storybook" build. Use only when the change touches pkg/rancher-components, to give a reviewer the component stories for the change.
---

This shares **Storybook**, which is only meaningful when the change is to the components it documents. **Only run it when the diff touches `pkg/rancher-components`** (`git diff --name-only master...HEAD | grep -q '^pkg/rancher-components/'`). For the dashboard itself, use `my-server-shared-dev`.

## Run it

The bundled script builds Storybook in a worktree, refreshes the preview, and prints the URL on its last line. The build runs in a **builder of its own**, not in the workspace pod: that pod is sized for one webpack, so a build beside its dev server gets the container OOM-killed and takes every running command with it.

```bash
sh ~/.claude/skills/my-server-shared-storybook/share.sh storybook
```

The script is seeded to `~/.claude/skills/my-server-shared-storybook/share.sh` (also `.claude/skills/...` under the checkout). Progress goes to stderr; the URL is the last line of stdout. The build takes a few minutes; the script waits and only then prints the link.

## Memory, and where the build runs

The script builds in a `share-build-<kind>` Job in the workspace's namespace, mounting the same
workspace hostPath so the output lands in `share/<kind>` as before. The extension's Share tab
starts a builder of that same name, so the two never build over each other and the tab shows this
build while it runs. Three knobs, all optional:

| Variable | Default | What it does |
|---|---|---|
| `SHARE_BUILDER_MEM` | `12Gi` | the builder's memory limit |
| `SHARE_BUILDER_CPU` | `4` | its cpu limit |
| `SHARE_HEAP_MB` | `8192` | the build's `--max_old_space_size` |
| `SHARE_BUILDER=no` | unset | build in the workspace pod instead, the old way |

Without `kubectl` or a namespace it falls back to tmux, then to `setsid`, in the workspace pod,
and says on stderr that this can OOM it. If a build dies with exit 137 and every other command
starts failing with `container not found`, that is the OOM, and the fix is the builder rather
than a smaller heap.

## What you get

- **Last line of stdout is the URL**, e.g. `https://preview-<workspace>.dev-extension.<ip>.sslip.io/`. Capture that line; progress goes to stderr.
- The link is public and needs no login. It is a static build, current as of this run.

## When there is no preview yet

Storybook is static, so the script creates the preview itself (namespace, nginx deployment over
the build directory, NodePort service) when none exists and `kubectl` works. A dashboard share
still needs the Share tab, because its nginx proxies the rest of the app to Rancher.

On a Rancher with no `sslip.io` hostname there is no public preview host, so the URL it prints is
Rancher's own service proxy:
`<rancher>/k8s/clusters/local/api/v1/namespaces/dev-preview-<workspace>/services/http:dev-preview-<workspace>:8080/proxy/`.
That one needs the user's Rancher session, so say so instead of calling the link public.

## Keep it fresh

Re-run after any further component change you want reflected. `my-pr-create` re-runs it automatically when it includes the Storybook link in a PR.
