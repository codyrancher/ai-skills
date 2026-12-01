---
name: my-rancher-share
description: Put a shell build and/or extension builds in front of a real Rancher on a public link, so a reviewer can test them against that Rancher's own login, API and data without an account here. Packs the builds, installs a rancher-share Apps Plus app on the Rancher's own cluster (`$SHARE_CLUSTER`, or a sidebar Rancher you name), and prints the link. Use to give a PR review or comment "test it here" links, e.g. an extension built on an old shell loaded by this PR's dashboard, or a new extension loaded by a released Rancher's UI.
---

A share is one link, `https://<workspace>-<name>.dev-extension.<node ip>.sslip.io/dashboard/`, in front of a Rancher. nginx serves:

- **your dashboard build** at `/dashboard/`, when you pack one; otherwise the Rancher's own UI, so you can test against a released version as it shipped;
- **your extension builds** as the only extensions the UI loads (`/v1/uiplugins`), when you pack any;
- **everything else from that Rancher**: login, the API, clusters and data.

It is an installation of the `rancher-share` Apps Plus app, owned by the workspace's own AppInstance: it shows up in Apps Plus, and **deleting the workspace deletes it** along with everything it put on the target cluster. For a Storybook link use `my-storybook-share`, which publishes through the same app; for a plain static dashboard against this workspace's Rancher, `my-server-shared-dev`.

## 1. Build what the share serves

- **Dashboard** (only when the change is in the shell): from the checkout,
  `ROUTER_BASE=/dashboard/ RESOURCE_BASE=/dashboard/ OUTPUT_DIR=<dir> NODE_OPTIONS=--max_old_space_size=6144 yarn build`. Without the two bases the page loads its scripts from the wrong path; `pack` refuses such a build. Run `rm -rf node_modules/.cache` first, and again once the build is done: the dev server fills that directory with development-mode loader output, and a production build that reuses it ships every `<script setup lang="ts">` component (`RcButton` among them) without a render function, so buttons silently render as nothing and the login page has no way in. Clearing it afterwards keeps the production entries away from the next dev server.
- **Extensions**: `yarn build-pkg <name>` in the extension's repo, which writes `dist-pkg/<name>-<version>/`. Build it against the shell version the test is about (install that `@rancher/shell` in the extension's repo first), and say which one in whatever you post.

Webpack in the workspace pod beside a running dev server can be OOM-killed; stop the dev server or build in a Job as `my-server-shared-dev` does.

## 2. Pack and publish

```bash
SHARE=/workspace/.claude/skills/my-rancher-share/share.mjs
node $SHARE pack old-ext --dashboard <dir> --ext <repo>/dist-pkg/kubewarden-4.2.1
node $SHARE up old-ext            # --cluster defaults to $SHARE_CLUSTER
```

`pack` lays the site out in `/workspace/share/<name>` (no source maps) and lists the extensions' `ui-extensions-version` ranges. A range that excludes the Rancher's shell makes the UI skip the extension, so when the test is precisely "does it load anyway", override it with `--ui-extensions-version '>= 3.0.0 < 5.0.0'` and say you did.

`up` applies the App, installs or updates the share, sends the site, and prints the link on its last line once that link is serving this build; progress goes to stderr. `--cluster` is the Rancher's own cluster by display name, because the share reaches that Rancher by its in-cluster Service; left out, it is `$SHARE_CLUSTER`, and failing that the one cluster with a public node (`up` asks you to choose when there are several). `--rancher-service <svc>[:port]` picks the Service when it is not `<name>-rancher` in `cattle-system`, and defaults to `$SHARE_RANCHER_SERVICE`; `--host` keeps an existing public name. To publish a new build, run `pack` and `up` again: the link stays the same and the pod restarts on the new site.

`node $SHARE list` shows this workspace's shares, and `node $SHARE down <name>` removes one, with its namespace on the target cluster.

## 3. Before you hand the link to anyone

- **Sign-in is the Rancher's own, and so are the permissions.** A visitor gets whatever role that Rancher gives them. Check what that is before you post the link: if the Rancher grants a broad role to everyone who can sign in, every visitor gets it. Say so next to the link.
- **The certificate is self-signed** (the cluster's traefik default). Visitors click through one warning. It has to stay https: Rancher's session cookie is Secure.
- **Only the packed extensions load.** The share's extension list replaces the Rancher's, so its installed extensions are absent on the share and untouched on the Rancher itself.
- **Open the link yourself first**, signed in, and reproduce what the link is for. Start at `/dashboard/auth/login` signed out and check its login buttons are there: an empty page under "Welcome to Rancher" is the stale-cache build from step 1, not a problem with the Rancher. `up` proves nginx serves your build, not that the page does what you claim.
- **Remove it when the review is done** (`down`), not only when the workspace goes. A share left up is an open door to that Rancher.

## When `up` fails

- **Waiting for the namespace:** nothing rendered the Bundle. `up` writes it itself (Apps Plus only renders in a browser), so read the status of the `apps-plus-<install>` Bundle (Continuous Delivery > Bundles, fleet-default).
- **Not serving this build:** read the share pod's `fetch` container log on the target cluster. `waiting for site <sha>` means the site ConfigMaps did not arrive; a `sha256sum` failure means a part is missing.
- **No Rancher Service:** the cluster has no `*-rancher` Service in `cattle-system`; name it with `--rancher-service`.
