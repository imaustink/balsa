# balsa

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
