# tofu-controller

[tofu-controller](https://github.com/flux-iac/tofu-controller) plans and
applies OpenTofu stacks from git on an interval. Use it for settings in
systems with no maintained Kubernetes operator (GitHub, Cloudflare, ...):
written as an OpenTofu stack in your config repo, they're put back when
someone changes them by hand, instead of only showing up in a drift report.
Off by default.

For AWS, prefer the `ack` component: its resources are Kubernetes objects
Argo CD shows directly.

## Apps

| App | Namespace | What |
|---|---|---|
| `flux-source-controller` | `flux-system` | Flux's source-controller, alone: fetches the stacks' git repository. Upstream's own manifests at a pinned release, not the flux2 chart (which binds cluster-admin to controllers that don't run here). |
| `tofu-controller` | `tofu-system` | The controller. Runner pods run only in `tofu-system`, and may only touch Secrets there. |
| `flux-source-watcher` | `flux-system` | Only with `perStackArtifacts` (below): Flux's source-watcher, which cuts each stack's files out of the repository into an artifact of its own. Upstream's manifests at a pinned release, with RBAC of its own instead of upstream's `cluster-admin` binding. |
| `flux-notification-controller` | `flux-system` | Only with `receiver` (below): Flux's notification-controller, which serves the push webhook. Upstream's manifests at a pinned release, with RBAC of its own instead of upstream's `cluster-admin` binding. |
| `tofu-stacks` | `tofu-system` | A balsa chart: the `GitRepository`, one `Terraform` object per stack (and with `perStackArtifacts`, one `ArtifactGenerator`; with `receiver`, the `Receiver`, its token, Ingress and DNS record), and alert rules. |

## How a stack is reconciled

Every `interval` (15 minutes by default), for each stack:

1. a runner pod checks out the stack from the `GitRepository`'s branch
   (only that branch is ever applied);
2. it plans against the live systems;
3. with `approvePlan: auto`, a non-empty plan (a new commit, or someone
   changed something by hand) is applied.

A stack also runs as soon as its source has a new revision. With the
whole repository as the source, that's every commit to the branch, whatever
it touched: every stack re-plans after every merge, which costs API calls
against rate-limited providers (GitHub's 5,000 an hour). With
`perStackArtifacts` it's only the commits that change the stack's own files.

Nothing runs between runs but the controllers.

### One artifact per stack

```yaml
components:
  tofu-controller:
    enabled: true
    perStackArtifacts: true
```

installs `flux-source-watcher`, lets tofu-controller read `ExternalArtifact`
sources, and gives each stack an `ArtifactGenerator` that copies the stack's
`path` (at the same path) into an `ExternalArtifact` named `stack-<name>`.
Its revision is a digest of those files (`latest@sha256:...`, with the commit
in the artifact's metadata), so a commit that leaves them alone doesn't
change it and doesn't re-run the stack. A stack that reads files outside its
own directory (a shared module, data files) lists them, so they're in its
artifact and a change to them re-runs it:

```yaml
stacks:
  github-inventory:
    path: terraform/github-inventory
    extraPaths: [terraform/github/repos]
```

Turning it on changes every stack's `sourceRef`, which runs each once.

### Fetching on push

The source is fetched every `source.interval` (5 minutes), so a merge waits
up to that long. With a webhook, it's fetched as soon as GitHub reports the
push, and the stacks it changed run right away:

```yaml
components:
  tofu-controller:
    enabled: true
    receiver: true
```

installs `flux-notification-controller` and adds a GitHub `Receiver` for the
`GitRepository`, served at `https://tofu-hooks.<domain>/hook/<digest>`
(`receiver.host` changes the name) through an Ingress that routes only
`/hook/`, with a `DNSEndpoint` pointing it at `balsa.dns.publicTarget`
(`receiver.dns: false` if you write your records elsewhere). GitHub must
reach it, so it's public; every delivery is signed with the token, and
notification-controller refuses one that isn't.

The token is generated in the cluster, once (External Secrets' Password
generator, into Secret `tofu-receiver`, key `token`), so there's nothing to
store or copy. To bring your own instead: `receiver.token.generate: false`
and `remoteKey` (secret store), or neither (a Secret you make).

On the repository, add a webhook: `https://<host>/hook/<sha256(token +
"stacks" + "tofu-system")>` (also the Receiver's
`.status.webhookPath`), content type JSON, the token as its secret, the
`push` event. Better, if a stack manages the repository: make the webhook one
of its resources, and hand the stack the token through `receiver.token.
extraData`, extra keys for the same Secret (External Secrets template data,
`.token` being the token), read with `spec.varsFrom`:

```yaml
receiver:
  token:
    extraData:
      webhook_secrets: '{{ dict "receiver" .token | toJson }}'
stacks:
  github:
    spec:
      varsFrom:
        - { kind: Secret, name: tofu-receiver, varsKeys: [webhook_secrets], optional: true }
```

The stack can work out the URL itself (`sha256(...)`), and replace the hook
when the token changes. A generated token is kept: deleting the Secret makes
a new one (a new path), and so does changing `extraData`, which only takes
effect for a new Secret.

Then raise `source.interval` (an hour, say): it's only the fallback for a
missed delivery. A stack's own `interval` is separate: that's how often it
looks for drift.

## Settings

The `tofu-stacks` app's values (see its [values.yaml](stacks/values.yaml)):

```yaml
components:
  tofu-controller:
    enabled: true
    apps:
      tofu-stacks:
        values:
          source:
            url: https://github.com/you/homelab
            secretName: tofu-git        # a private repo
            provider: github            # GitHub App credentials
          stacks:
            github:
              path: terraform/github
              ownBackend: true          # keep the stack's own S3 backend
              envFrom:
                - secretRef: { name: tofu-github }
```

- **Credentials** come from Secrets in `tofu-system`. Sync them from the
  secret store with external-secrets-config's `extractSecrets`:
  - one for the repository (`source.secretName`). With `provider: github`,
    its keys are `githubAppID`, `githubAppInstallationID` and
    `githubAppPrivateKey`, the same as Argo CD's repository credentials;
  - one per stack for its providers and backend (`envFrom`); every key
    becomes an environment variable (`GITHUB_TOKEN`, `AWS_ACCESS_KEY_ID`,
    `CLOUDFLARE_API_TOKEN`, ...). **Not `TF_VAR_*`:** tofu-controller
    refuses those in the environment ("manual setting of env var
    TF_VAR_... detected"). Pass OpenTofu variables through `spec.varsFrom`
    instead, with keys named like the variables:

    ```yaml
    spec:
      varsFrom:
        - kind: Secret
          name: tofu-github
          varsKeys: [github_app_id, github_app_installation_id, github_app_pem]
    ```

    A secret-store key that already uses `TF_VAR_` names can keep them: an
    ExternalSecret `rewrite` (`regexp: { source: "^TF_VAR_(.*)", target:
    "$1" }`) drops the prefix.
- **State.** `ownBackend: true` uses the stack's own `backend` block (S3,
  ...), so it can still be run by hand. With locking on, a run by hand and a
  controller run can't collide. Otherwise tofu-controller keeps the state in
  a Secret in `tofu-system`.
- **`approvePlan: ""`** only plans: changes wait for someone to approve the
  plan (`spec.approvePlan: <plan id>` on the object).
- **Watch-only stacks** (`approvePlan: ""` and `spec: { planOnly: true }`)
  are planned but never applied: for what a controller mustn't be able to
  change, such as the identities the controllers run as, or an audit trail.
  Apply those by hand; give the runner a read-only identity (on AWS,
  `SecurityAudit` plus read access to the stack's state and its lock
  object). Drift, or a merged change not yet applied, leaves the object
  `PlannedWithChanges` (Ready `Unknown`), and `TofuStackStuck` fires after an
  hour.
- **`spec`** on a stack is merged into the `Terraform` object as is, for any
  other [tofu-controller setting](https://flux-iac.github.io/tofu-controller/References/terraform/).
- **`enabled: false`** on a stack stops reconciling it.
- **`cacheProviders: true`** (in `stackDefaults` for every stack, or on one)
  keeps OpenTofu's provider cache on the node. Off by default. Every plan
  runs in a new runner pod, so without it `tofu init` downloads and unpacks
  every provider into the pod's scratch space on the node's disk each time:
  hashicorp/aws is ~850 MB, about 80 GiB a day at a 15-minute interval,
  which wears out SD cards. With it, each node keeps a hostPath cache,
  `/var/cache/tofu-plugins/<stack>-tf-runner` (one directory per stack, so
  concurrent runs never share one), and a provider version is downloaded
  once per node. Its env, volume and init container are appended to
  anything a stack's `spec.runnerPodTemplate` already sets. It needs
  `tofu-system` to allow hostPath volumes and a root init container (which
  only `chown`s the directory to the runner's user). `providerCache` in
  [values.yaml](stacks/values.yaml) sets the path, the runner's uid and the
  init image, and explains why the lock file check is relaxed. To clear the
  cache, delete the directory on the nodes.

  ```yaml
  stackDefaults:
    cacheProviders: true
  stacks:
    github:
      path: terraform/github
      cacheProviders: false     # this one downloads every time
  ```

## Safety

It applies without a person looking at the plan, so:

- **Guard what would hurt to lose** with `lifecycle { prevent_destroy =
  true }`. A plan that would destroy or replace it (someone renamed a repo by
  hand, say) then fails instead of applying, and alerts.
- **Removing a stack never destroys anything.** `destroyResourcesOnDeletion`
  is always off and the Application doesn't prune. To retire a stack, set
  `enabled: false`; to drop a resource from a stack, use a `removed` block
  with `destroy = false`.
- **Credentials:** give each stack's credentials only what that stack
  manages.

## Alerts

With the `monitoring` component, the controller's metrics are scraped, and:

- `TofuStackFailing`: a stack's last plan or apply failed, for 30 minutes.
- `TofuStackStuck`: a stack has been in progress for an hour: a plan waiting
  for approval, a held state lock, or a runner pod that can't start.

## Operating

```sh
kubectl -n tofu-system get terraform                 # Ready, and the last plan
kubectl -n tofu-system describe terraform <stack>    # why it isn't
kubectl -n tofu-system annotate terraform <stack> \
  reconcile.fluxcd.io/requestedAt="$(date +%s)" --overwrite   # run now
```

Each run's plan and apply are in the runner pod's log (`<stack>-tf-runner`),
while it runs.
