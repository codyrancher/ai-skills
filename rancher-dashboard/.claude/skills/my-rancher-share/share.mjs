#!/usr/bin/env node
// A public link in front of a real Rancher, serving this workspace's shell build and/or
// extension builds over it, or a public link to its Storybook build (the rancher-share App, see
// rancher-share-app.yaml beside this). Used by my-rancher-share and my-storybook-share.
//
//   node share.mjs pack <name> [--dashboard <dir>] [--ext <dist-pkg/name-ver>]... [--ui-extensions-version <range>]
//   node share.mjs pack <name> --storybook <storybook-static>
//   node share.mjs up <name> [--cluster <cluster>] [--rancher-service <svc>[:port]] [--host <public name>]
//
//   SHARE_CLUSTER           default for --cluster
//   SHARE_RANCHER_SERVICE   default for --rancher-service
//   node share.mjs down <name>
//   node share.mjs list
//   node share.mjs app
//
// pack  lays the site out at /workspace/share/<name>: dashboard/ from a `yarn build` made with
//       ROUTER_BASE=/dashboard/ RESOURCE_BASE=/dashboard/, uiplugins/<ext>/<ver>/plugin/ from each
//       `yarn build-pkg` output, and the uiplugins.json that lists exactly those extensions.
// up    installs (or refreshes) the share on <cluster>, the Rancher's own cluster, and prints the
//       link on its last line once it answers. Re-run pack then up to publish a new build. Without
//       --cluster or SHARE_CLUSTER it picks the one cluster with a public node, when there is exactly one. The
//       share is owned by this workspace's AppInstance: deleting the workspace deletes it.
// down  uninstalls it. list shows this workspace's shares. app applies the App definition.
//
// Everything is done as the person, through the Rancher in this workspace's kubeconfig.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const ROOT = '/workspace';
const WS = process.env.PROJECT_NAME || path.basename(path.resolve(ROOT));
const HERE = path.dirname(new URL(import.meta.url).pathname);
const APP = 'rancher-share';
const argv = process.argv.slice(2);
const [command, name] = argv;
const opt = (flag) => {
  const i = argv.indexOf(flag);

  return i < 0 ? undefined : argv[i + 1];
};
const opts = (flag) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []));

function die(message) {
  console.error(`share: ${ message }`);
  process.exit(1);
}
const log = (message) => console.error(message);

// The management Rancher and a token for it, from the kubeconfig the workspace already has. Read
// as text: a workspace pod has no kubectl, and Rancher writes one cluster and one user.
function kubeconfig() {
  const text = fs.readFileSync(process.env.KUBECONFIG || path.join(ROOT, '.kube', 'config'), 'utf8');
  const server = /^\s*server:\s*"?([^"\s]+)/m.exec(text)?.[1];
  const token = /^\s*token:\s*"?([^"\s]+)/m.exec(text)?.[1];

  if (!server || !token) {
    die('no Rancher server and token in the kubeconfig');
  }

  return { rancher: server.replace(/\/k8s\/clusters\/.*$/, ''), token };
}

let kc;

async function api(p, { method = 'GET', body, allow404 = false } = {}) {
  kc ||= kubeconfig();
  const res = await fetch(`${ kc.rancher }${ p }`, {
    method,
    headers: { Authorization: `Bearer ${ kc.token }`, 'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json' },
    body:    body && JSON.stringify(body),
  });

  if (res.status === 404 && allow404) {
    return null;
  }
  if (!res.ok) {
    die(`${ method } ${ p }: ${ res.status } ${ (await res.text()).slice(0, 300) }`);
  }

  return res.status === 204 ? null : res.json();
}

const instanceName = (n) => `share-${ WS }-${ n }`.slice(0, 63).replace(/-+$/, '');
const INSTANCES = '/k8s/clusters/local/apis/appsplus.io/v1alpha1/appinstances';

function checkName(n) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(n || '')) {
    die('give the share a name: lowercase letters, digits and dashes');
  }
}

// The App, as rancher-share-app.yaml says, written only when it differs: Apps Plus does not
// re-render installations on an App edit, share.mjs does on the next `up`.
async function ensureApp() {
  const yaml = createRequire(path.join(ROOT, 'dashboard', 'package.json'))('js-yaml');
  const want = yaml.load(fs.readFileSync(path.join(HERE, 'rancher-share-app.yaml'), 'utf8'));
  const apps = '/k8s/clusters/local/apis/appsplus.io/v1alpha1/apps';
  const have = await api(`${ apps }/${ APP }`, { allow404: true });

  if (!have) {
    await api(apps, { method: 'POST', body: want });
  } else if (JSON.stringify(have.spec) !== JSON.stringify(want.spec)) {
    have.spec = want.spec;
    await api(`${ apps }/${ APP }`, { method: 'PUT', body: have });
  }
}

// ── pack ───────────────────────────────────────────────────────────────────────────────────────

function pack() {
  checkName(name);
  const dashboard = opt('--dashboard');
  const exts = opts('--ext');
  const storybook = opt('--storybook');

  if (storybook ? dashboard || exts.length : !dashboard && !exts.length) {
    die('pack needs --dashboard <dir>, --ext <dir>, or both; or --storybook <dir> on its own');
  }
  const out = path.join(ROOT, 'share', name);
  // Source maps are most of a build's size, and every byte crosses Rancher's proxy as ConfigMaps.
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, filter: (f) => !f.endsWith('.map') });

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  if (storybook) {
    if (!fs.existsSync(path.join(storybook, 'iframe.html'))) {
      die(`${ storybook } is not a Storybook build (no iframe.html): run yarn build-storybook and pass storybook/storybook-static`);
    }
    copy(storybook, out);
    log(`storybook: ${ storybook }`);
    console.log(out);

    return;
  }

  if (dashboard) {
    const index = fs.readFileSync(path.join(dashboard, 'index.html'), 'utf8');

    if (!/src="\/dashboard\//.test(index)) {
      die(`${ dashboard }/index.html does not load its scripts from /dashboard/: build it with ROUTER_BASE=/dashboard/ RESOURCE_BASE=/dashboard/`);
    }
    copy(dashboard, path.join(out, 'dashboard'));
    log(`dashboard: ${ dashboard }`);
  }

  const entries = {};

  for (const dir of exts) {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    // The catalog annotations are in the source package, not in build-pkg's output:
    // <repo>/dist-pkg/<name>-<ver> beside <repo>/pkg/<name>.
    const source = path.join(dir, '..', '..', 'pkg', pkg.name, 'package.json');
    const annotations = (fs.existsSync(source) && JSON.parse(fs.readFileSync(source, 'utf8')).rancher?.annotations) || {};
    const range = opt('--ui-extensions-version');

    if (range) {
      annotations['catalog.cattle.io/ui-extensions-version'] = range;
    }
    copy(dir, path.join(out, 'uiplugins', pkg.name, pkg.version, 'plugin'));
    entries[pkg.name] = {
      name:     pkg.name,
      version:  pkg.version,
      endpoint: `/v1/uiplugins/${ pkg.name }/${ pkg.version }/plugin`,
      metadata: { 'catalog.cattle.io/display-name': annotations['catalog.cattle.io/display-name'] || pkg.name, ...annotations },
      Ready:    true,
    };
    log(`extension: ${ pkg.name } ${ pkg.version } (ui-extensions-version ${ annotations['catalog.cattle.io/ui-extensions-version'] || 'unset' })`);
  }
  if (exts.length) {
    fs.writeFileSync(path.join(out, 'uiplugins.json'), JSON.stringify({ Entries: entries }));
  }
  console.log(out);
}

// ── up ─────────────────────────────────────────────────────────────────────────────────────────

async function describeCluster(cluster) {
  const fleet = (await api(`/v1/fleet.cattle.io.clusters?labelSelector=management.cattle.io/cluster-name=${ cluster.id }`)).data[0];
  const nodes = (await api(`/k8s/clusters/${ cluster.id }/api/v1/nodes`, { allow404: true }))?.items || [];
  const addresses = nodes.flatMap((n) => n.status.addresses || []);

  return { id: cluster.id, fleet: fleet?.metadata?.name || cluster.spec?.displayName, ip: addresses.find((a) => a.type === 'ExternalIP')?.address };
}

// The cluster asked for; or, when none is, the one cluster whose node has a public address,
// since a share is only worth having where anybody can open it.
async function resolveCluster(wanted) {
  const clusters = (await api('/v1/management.cattle.io.clusters')).data;

  if (wanted) {
    const cluster = clusters.find((c) => c.id === wanted || c.spec?.displayName === wanted);

    if (!cluster) {
      die(`no cluster ${ wanted }; there are: ${ clusters.map((c) => c.spec?.displayName || c.id).join(', ') }`);
    }

    return describeCluster(cluster);
  }
  const public_ = (await Promise.all(clusters.filter((c) => c.id !== 'local').map(describeCluster))).filter((c) => c.ip);

  if (public_.length !== 1) {
    die(public_.length ? `pick one with --cluster: ${ public_.map((c) => c.fleet).join(', ') }` : 'no cluster with a public node; name one with --cluster');
  }

  return public_[0];
}

// The workspace's own AppInstance, which every share it makes is a dependent of. Not blocking:
// the workspace's delete must not wait on its shares, the garbage collector takes them after.
async function workspaceOwner() {
  const owner = await api(`${ INSTANCES }/${ WS }`, { allow404: true });

  if (!owner) {
    log(`no AppInstance ${ WS }: this share will not be removed with the workspace; take it down with \`down\``);

    return [];
  }

  return [{
    apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: WS, uid: owner.metadata.uid, blockOwnerDeletion: false,
  }];
}

async function rancherUpstream(cluster) {
  const given = opt('--rancher-service') || process.env.SHARE_RANCHER_SERVICE;
  const services = (await api(`/k8s/clusters/${ cluster.id }/api/v1/namespaces/cattle-system/services`)).items;
  const svc = given ? services.find((s) => s.metadata.name === given.split(':')[0]) : services.find((s) => /(^|-)rancher$/.test(s.metadata.name));

  if (!svc) {
    die(`no Rancher Service in cattle-system on ${ cluster.fleet }; name it with --rancher-service <svc>[:port] (there are: ${ services.map((s) => s.metadata.name).join(', ') })`);
  }
  const port = (given && given.split(':')[1]) || svc.spec.ports.find((p) => p.port === 80)?.port || svc.spec.ports[0].port;

  return `http://${ svc.metadata.name }.cattle-system.svc.cluster.local:${ port }`;
}

// What Apps Plus does in the browser when an installation is saved there: substitute the
// values into the App's templates and write them as the Fleet Bundle `apps-plus-<install>` in the
// target cluster's Fleet workspace, owned by the installation so deleting it takes the Bundle.
// Nothing renders an installation made outside a browser, so this does.
async function writeBundle(instance, cluster) {
  const app = await api(`/k8s/clusters/local/apis/appsplus.io/v1alpha1/apps/${ APP }`);
  const values = {
    ...app.spec.values, ...instance.spec.values, app: APP, install: instance.metadata.name, instance: instance.metadata.name, cluster: instance.metadata.name, namespace: instance.spec.namespace,
  };
  const substitute = (text) => text.replace(/\$\{([A-Za-z0-9_.-]+)\}/g, (whole, key) => (values[key] === undefined || values[key] === null ? whole : String(values[key])));
  const fleet = (await api(`/v1/fleet.cattle.io.clusters?labelSelector=management.cattle.io/cluster-name=${ cluster.id }`)).data[0];
  const namespace = fleet?.metadata?.namespace || 'fleet-default';
  const bundleName = `apps-plus-${ instance.metadata.name }`;
  const bundles = `/k8s/clusters/local/apis/fleet.cattle.io/v1alpha1/namespaces/${ namespace }/bundles`;
  const spec = {
    resources:        app.spec.templates.map((t) => ({ name: substitute(t.name), content: substitute(t.content) })),
    targets:          instance.spec.targets,
    defaultNamespace: instance.spec.namespace,
  };
  const existing = await api(`${ bundles }/${ bundleName }`, { allow404: true });

  if (existing) {
    existing.spec = spec;
    await api(`${ bundles }/${ bundleName }`, { method: 'PUT', body: existing });
  } else {
    await api(bundles, {
      method: 'POST',
      body:   {
        apiVersion: 'fleet.cattle.io/v1alpha1',
        kind:       'Bundle',
        metadata:   {
          name:            bundleName,
          namespace,
          labels:          { 'appsplus.io/instance': instance.metadata.name },
          ownerReferences: [{
            apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: instance.metadata.name, uid: instance.metadata.uid, blockOwnerDeletion: true,
          }],
        },
        spec,
      },
    });
  }
}

// The site, as ConfigMaps in the share's namespace on its cluster, written through Rancher's
// proxy to that cluster: `site-NN` parts of the tarball, then `site` naming how many and its
// sha256, which the pod waits for (see rancher-share-app.yaml). The namespace is Fleet's to make,
// so this waits for it rather than creating it and leaving Fleet an object it did not make.
const PART = 700_000;

async function sendSite(cluster, namespace, tarball, sha) {
  const base = `/k8s/clusters/${ cluster.id }/api/v1/namespaces/${ namespace }/configmaps`;
  const deadline = Date.now() + 5 * 60_000;

  while (!await api(`/k8s/clusters/${ cluster.id }/api/v1/namespaces/${ namespace }`, { allow404: true })) {
    if (Date.now() > deadline) {
      die(`Fleet has not made namespace ${ namespace } on ${ cluster.fleet } after 5 minutes; look at the apps-plus-${ namespace } Bundle`);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  const put = async(cmName, body) => {
    const current = await api(`${ base }/${ cmName }`, { allow404: true });
    const cm = {
      apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: cmName, namespace, labels: { 'dev.rancher.io/site': 'true' } }, ...body,
    };

    if (current) {
      cm.metadata.resourceVersion = current.metadata.resourceVersion;
      await api(`${ base }/${ cmName }`, { method: 'PUT', body: cm });
    } else {
      await api(base, { method: 'POST', body: cm });
    }
  };
  const parts = Math.ceil(tarball.length / PART);

  for (let i = 0; i < parts; i++) {
    await put(`site-${ String(i).padStart(2, '0') }`, { binaryData: { part: tarball.subarray(i * PART, (i + 1) * PART).toString('base64') } });
  }
  for (const stale of (await api(`${ base }?labelSelector=dev.rancher.io/site=true`)).items) {
    const n = /^site-(\d+)$/.exec(stale.metadata.name);

    if (n && Number(n[1]) >= parts) {
      await api(`${ base }/${ stale.metadata.name }`, { method: 'DELETE', allow404: true });
    }
  }
  await put('site', { data: { sha256: sha, parts: String(parts) } });
}

async function up() {
  checkName(name);
  if (!fs.existsSync(path.join(ROOT, 'share', name))) {
    die(`nothing packed at ${ ROOT }/share/${ name }; run pack first`);
  }
  await ensureApp();
  const cluster = await resolveCluster(opt('--cluster') || process.env.SHARE_CLUSTER);

  if (!cluster.ip) {
    die(`${ cluster.fleet } has no node address to give the share a public name`);
  }
  const install = instanceName(name);
  const existing = await api(`${ INSTANCES }/${ install }`, { allow404: true });
  const tarball = execFileSync('tar', ['-czf', '-', '-C', path.join(ROOT, 'share', name), '.'], { maxBuffer: 1 << 30 });
  const sha = crypto.createHash('sha256').update(tarball).digest('hex');

  const host = opt('--host') || `${ install.replace(/^share-/, '') }.dev-extension.${ cluster.ip }.sslip.io`;
  const storybook = fs.existsSync(path.join(ROOT, 'share', name, 'iframe.html'));
  const values = {
    host, hostCluster: cluster.id, rancherUpstream: storybook ? 'none' : await rancherUpstream(cluster), build: sha,
  };
  const ownerReferences = await workspaceOwner();
  const labels = { 'dev.rancher.io/app': APP, 'dev.rancher.io/cluster': cluster.id, 'dev.rancher.io/share-of': WS };
  const spec = {
    app: APP, namespace: install, provisionCluster: { enabled: false }, targets: [{ clusterName: cluster.fleet }], values,
  };
  let instance;

  if (existing) {
    existing.spec = spec;
    existing.metadata.ownerReferences = ownerReferences;
    instance = await api(`${ INSTANCES }/${ install }`, { method: 'PUT', body: existing });
  } else {
    instance = await api(INSTANCES, {
      method: 'POST', body: {
        apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', metadata: { name: install, labels, ownerReferences }, spec,
      },
    });
  }
  await writeBundle(instance, cluster);
  log(`${ existing ? 'updated' : 'installed' } ${ install } on ${ cluster.fleet }; sending the site (${ Math.round(tarball.length / 1024) } KiB)`);
  await sendSite(cluster, install, tarball, sha);

  // This build, not merely an answer: an ingress controller answers any host, a Rancher behind
  // it answers /dashboard/ with its own, and the previous build's pod answers until it is replaced.
  const url = `https://${ host }/`;
  const probe = '.rancher-share-build';
  const expected = sha;
  const deadline = Date.now() + 6 * 60_000;

  for (;;) {
    const got = await fetch(url + probe).then((r) => r.text()).catch(() => '');

    if (got === expected) {
      break;
    }
    if (Date.now() > deadline) {
      die(`${ url }${ probe } is not serving this build after 6 minutes; look at the ${ install } pod on ${ cluster.fleet } (its fetch container's log says what it is waiting for)`);
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
  console.log(storybook ? url : `${ url }dashboard/`);
}

async function down() {
  checkName(name);
  const install = instanceName(name);

  await api(`${ INSTANCES }/${ install }`, { method: 'DELETE', allow404: true });
  log(`uninstalled ${ install }`);
}

async function list() {
  const items = (await api(`${ INSTANCES }?labelSelector=dev.rancher.io/share-of=${ WS }`)).items;

  for (const i of items) {
    console.log(`${ i.metadata.name }\thttps://${ i.spec.values.host }/${ i.spec.values.rancherUpstream === 'none' ? '' : 'dashboard/' }\t${ i.spec.targets?.[0]?.clusterName }`);
  }
}

switch (command) {
case 'pack': pack(); break;
case 'up': await up(); break;
case 'down': await down(); break;
case 'list': await list(); break;
case 'app': await ensureApp(); console.error('applied the rancher-share App'); break;
default: die('usage: share.mjs pack|up|down|list|app - see the comment at the top');
}
