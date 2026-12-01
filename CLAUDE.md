# balsa

## What belongs here

balsa packages one person's homelab platform so that others can run it on
their own clusters. A cluster's config repo (the homelab is one) only turns
components on and sets values. So:

- **Generic goes here.** If someone else running balsa would want it, it's a
  component, a values option, or an Ansible role in `modules/`, not glue in
  a config repo. When a config repo has built something generic itself, move
  it here with its cluster-specific parts turned into values.
- **Safe by default, opt-in when it isn't.** A new component is off until
  `components.<c>.enabled`. A new option changes nothing until it's set, and
  a default render stays byte-identical (check with `helm template` before
  and after).
- **Escape hatches, not assumptions.** Other people's clusters are weird.
  Before hard-coding a choice, give a way around it:
  - values overrides for every app;
  - `extraObjects`, `extra*` lists (`extraPolicies`, `extraKubernetesRoles`,
    ...), and per-item `labels`/`annotations`;
  - upstream config passed through as-is (`audit`, `purgeUnmanagedConfig`)
    rather than re-modelled;
  - allowlists and overrides that merge with balsa's defaults instead of
    replacing them.
- **Nothing from one cluster:** no domains, hosts, IPs, account IDs or
  personal apps. Config repos check with their `tools/check-balsa`.
- **Reconcile, don't just alert.** Prefer things that keep live state equal
  to git and revert drift: Argo CD, operators, ACK for AWS, tofu-controller
  re-applying OpenTofu stacks for APIs with no maintained operator (GitHub,
  Cloudflare), `host_pull` for hosts. A drift alert is for what can't be
  reconciled.
- **Document the pattern, not just the knob.** A component README says what
  it's for, what's on by default, and how a cluster bends it.

## Releases

Merging a PR to main is the release. `.github/workflows/release.yaml` does the
rest; don't tag, push tags, or create GitHub releases by hand, and don't open a
follow-up PR for release notes.

A PR that ships a change for users carries its own release:

- **A new `## vX.Y.Z` heading at the top of `CHANGELOG.md`**, with that
  release's notes under it. On merge, the workflow tags the merge commit
  `vX.Y.Z` and publishes a GitHub release whose notes are exactly that section,
  so write it for people upgrading: what changed, what's on or off by default,
  and any step an upgrade needs. Follow the style of the entries below it.
- **The version in the PR title**: `vX.Y.Z: <what it does>`.
- **Minor** (`v0.12.0` → `v0.13.0`) for a new component, a new feature, or a
  change that needs action on upgrade. **Patch** (`v0.12.0` → `v0.12.1`) for
  fixes and small additions.

If the PR changes `console/`, it also bumps the console image:

- Set the new version in `charts/bootstrap/catalog/console.yaml`
  (`ghcr.io/imaustink/balsa-console:X.Y.Z`) and say "Console image X.Y.Z." in
  the CHANGELOG entry.
- On merge, the workflow tags `console-vX.Y.Z` and builds and pushes that image.
  Until the build finishes (a few minutes), the new tag isn't pullable yet.

A PR that changes nothing for users (docs, CI, tests) adds no CHANGELOG heading
and no version, and nothing is released when it merges.

Other sessions merge often. Right before marking a PR ready, rebase on main and
check that your version is still the next one. If someone else's release took
your number, bump it again, both in the CHANGELOG heading and in the PR title.

If a release didn't appear after a merge, look at the `release` workflow run on
main. Re-running it is safe: it skips any tag that already exists.
