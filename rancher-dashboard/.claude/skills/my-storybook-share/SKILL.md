---
name: my-storybook-share
description: Publish this workspace's Storybook build on a public sslip link on a sidebar Rancher's cluster (`$SHARE_CLUSTER`), as a rancher-share Apps Plus installation that is removed with the workspace. Use to give a reviewer or a review comment a link to the component stories for a change in pkg/rancher-components or the stories themselves. For a dashboard or extension build in front of a real Rancher, use my-rancher-share.
---

The same `rancher-share` app and `share.mjs` as `my-rancher-share`: a site that is a Storybook build is served as it is, a static site anybody can open, with no Rancher behind it.

## 1. Build it

From the checkout:

```bash
yarn build-storybook        # installs storybook/'s own dependencies, then writes storybook/storybook-static
```

It is a large webpack build. In a workspace whose dev server runs in the same pod, stop the dev server first or the pod can be OOM-killed (exit 137, then every command fails with `container not found`).

## 2. Publish

```bash
SHARE=/workspace/.claude/skills/my-rancher-share/share.mjs
node $SHARE pack storybook --storybook storybook/storybook-static
node $SHARE up storybook
```

`up` prints `https://<workspace>-storybook.dev-extension.<node ip>.sslip.io/` on its last line once that link serves this build. Without `--cluster` it uses `$SHARE_CLUSTER`, then the one cluster with a public node; when there are several it lists them and you name one. Link to a story with `?path=/story/<id>`.

To publish a change, build, `pack` and `up` again: same link, new build. `node $SHARE down storybook` removes it early.

## What to know

- **It is removed with the workspace.** The installation is a dependent of the workspace's AppInstance, so deleting the workspace deletes the share and everything it put on the cluster. A link in a merged PR's body stops working then, which is the point.
- **The certificate is self-signed.** Visitors click through one warning.
- **It is public.** Anyone with the link can open it, so nothing but the stories should be in the build.
