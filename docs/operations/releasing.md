# Releasing Cloudpit

Cloudpit is released from the fork [`yaleh/cloudpit`](https://github.com/yaleh/cloudpit) by the
manually triggered **Release** workflow (`.github/workflows/release.yml`). This page describes what
that workflow does to the `main` branch, what to do when it fails, and the checklist a release
must satisfy.

## Branches and tags

- `develop` is the release branch. release-it runs on it (`git.requireBranch: develop`), bumps
  `package.json`, updates `CHANGELOG.md`, and creates the `v<version>` tag.
- `main` is GitHub's default branch, so it is the README and `docs/screenshots/` that GitHub's
  landing page renders. It is **only ever fast-forwarded** to a release tag — never merged into,
  never rewritten.
- `origin` points at upstream `siteboon/claudecodeui`; the release workflow pushes to the `yaleh`
  remote only.

## What the Release workflow does

1. `Release` — runs `npx release-it`, which bumps the version, regenerates the changelog, commits
   `chore(release): v<version>`, tags `v<version>`, creates the GitHub Release, publishes
   `@yalehwang/cloudpit` to npm via trusted publishing (OIDC), and pushes the commit and tag to
   `yaleh`. `npm version` (invoked by release-it) runs the `version` lifecycle script
   `node scripts/docs/sync-version.mjs`, which rewrites the `/health` example in
   `docs/admin/diagnostics.md` to the new version before the commit, tag and publish. release-it's
   `before:npm:release` hook then runs `npm run docs:check`; a failure there aborts the release
   before anything is published. The sync deliberately does not depend on a release-it hook:
   `@release-it/conventional-changelog` disables the core version plugin, so
   `after:version:bump` never fires.
2. `Fast-forward main to the release tag` — derives `TAG="v$(node -p "require('./package.json').version")"`,
   fetches `yaleh`'s `main`, checks it out, and runs `git merge --ff-only "$TAG"`, then
   `git push yaleh main`. The step runs under `set -euo pipefail`; any failure fails the job.

Because the step only fast-forwards, the resulting `main` is byte-for-byte the release tag:
`git rev-parse main` equals `git rev-parse v<version>`. No merge commit is created, and no
`--force` / `push -f` / forced refspec is ever used.

## When the fast-forward fails

A non-zero `git merge --ff-only` means `main` contains one or more commits that are not in the
release tag — the two histories diverged.

1. **Do not merge and do not force-push.** The workflow deliberately stops before `git push`, so
   the remote `main` is untouched.
2. Fetch and inspect the divergence:
   ```bash
   git fetch yaleh main
   git log --oneline yaleh/main --not "v<version>"
   ```
3. Decide with the maintainer whether those commits belong on `develop` (then land them there and
   cut a new release) or should be dropped from `main` (then reset `main` **by hand**, with the
   maintainer's explicit approval, and re-run the release job).
4. Re-run the **Release** workflow. The step is idempotent: once `main` is an ancestor of the
   new tag, it fast-forwards and pushes.

## When branch protection blocks the push

`main` may be protected (required pull request, required status checks, or "do not allow
force-push" rules). A rejected `git push yaleh main` fails the job; that is expected and correct.

- Never bypass protection with a force-push, an admin override token, or by deleting the
  protection rule inside the workflow.
- Ask a maintainer to either relax the protection long enough for the fast-forward, or merge the
  tag into `main` through the protected-branch flow, then re-run the job.
- If the push is rejected, the release itself already succeeded (tag, GitHub Release, npm); only
  the `main` fast-forward is pending.

## Preflight before dispatching the workflow

`scripts/release/preflight.mjs` is the mechanical check that used to be done by hand. It is a
reader only: it never pushes, tags, publishes or edits a file. Run it from the repository root
while preparing `v<target>`:

```bash
npm run release:preflight -- --target <target>
```

It asserts, one check at a time (a failure names the reading and the fix):

- `branch` — the checkout is on `develop`, unless an explicit `--branch <name>` override admits a
  release-branch flow. The override only relaxes the branch *name*.
- `head-identity` — `HEAD`, local `develop` and `yaleh/develop` are the same commit. This is the
  check that would have caught `git push yaleh develop` being a silent no-op from a checkout on
  another branch.
- `distribution-version` — `NEW_VERSION` in `scripts/cloudpit-distribution-check.mjs` equals the
  target.
- `workflow-increment` — `on.workflow_dispatch.inputs.increment.default` in
  `.github/workflows/release.yml` equals the target, so a dispatch without editing the field
  cannot re-release an old version.
- `release-notes` — `docs/operations/cloudpit-v<target>-release-notes.md` exists.
- `migration-statement` — when `git diff <previous-tag>..HEAD -- migrations server/modules/database`
  is non-empty, the notes must mention a migration/schema change and must not contain
  "no data migration" (the v3.3.0 statement that shipped alongside a real migration).
- `tag-absent` — the target tag `v<target>` does not exist yet.
- `docs-check` / `sync-version` — `npm run docs:check` and
  `node scripts/docs/sync-version.mjs --check` both exit 0; either non-zero fails the preflight.

When every check passes it prints the exact commands to run:

```bash
git push yaleh HEAD:develop
gh workflow run release.yml --repo yaleh/cloudpit --ref develop -f increment=<target>
```

`--json` prints the same readings machine-readably; `--no-gates` skips the two repository gates
for diagnostics only. Exit codes: `0` all pass, `1` one or more failures, `2` usage error.

## Rehearsing the release in a throwaway clone

The preflight is a reader; the rehearsal is the mechanical dry run of the release itself.
`scripts/release/rehearse-release.test.mjs` archives tracked `HEAD` into a temporary git
repository, copies the real `.release-it.json` / `package.json` / `docs/` / `scripts/`, removes
only the outward effects (`github.release=false`, `git.push=false`, npm publish becomes
`--dry-run --ignore-scripts`), and runs the real `release-it --ci --increment=patch` against it.

```bash
npm run release:rehearse
# or, as part of the script suite:
npm run test:scripts -- --test-name-pattern=rehearse
```

The rehearsal fails unless both mechanisms from the v3.3.1 post-mortem fire:

- the release commit contains the bumped `docs/admin/diagnostics.md` — i.e. the `version`
  lifecycle script ran and the `/health` example followed `package.json`;
- the log proves `npm run docs:check` ran — i.e. the gate is named `before:npm:release`, not one of
  the hook names release-it silently ignores.

Two negative controls keep that verdict honest: deleting `package.json`'s `version` script must
make the release abort at the docs gate, and renaming the hook to `before:npm:publish` must be
caught as "the gate never ran" even though release-it exits 0.

Nothing is pushed, tagged on a remote, or published, and the temporary clone is deleted
afterwards. Two deliberate deviations keep the run focused: the heavy `before:init` build is
replaced with a no-op, and dangling documentation image references are pruned from the copy — the
rehearsal guards release wiring, not the screenshot inventory.

## Release checklist

- [ ] The **Release** workflow run is green end to end.
- [ ] GitHub Release `v<version>` exists and npm has `@yalehwang/cloudpit@<version>`.
- [ ] **`release-ff-main-after-publish`** — **main 已 ff 到 release tag**: `git rev-parse yaleh/main`
      equals `git rev-parse v<version>` (the workflow prints both; never merge, never force-push).
- [ ] Documentation is current per [`docs/development/docs.md`](../development/docs.md):
      `npm run docs:check` exits 0, and screenshots were recaptured if the release changed a UI
      surface. The `/health` example is bumped by `scripts/docs/sync-version.mjs` from the
      `version` lifecycle script, and `before:npm:release` runs `npm run docs:check`; the check,
      not the synchronizer, remains the release gate.
- [ ] `CHANGELOG.md` contains the new version.
- [ ] Desktop assets, if any, are attached by the **Desktop Release** workflow.

## Verifying the fast-forward step without publishing

The workflow step is a plain shell script; its two arms can be exercised against a throwaway bare
remote (never against `yaleh` itself):

```bash
TMP=$(mktemp -d)
git clone --bare . "$TMP/remote.git"
git clone "$TMP/remote.git" "$TMP/repo" && cd "$TMP/repo"
git remote add yaleh "$TMP/remote.git"
TAG="v$(node -p "require('./package.json').version")"

# Positive arm: main is an ancestor of the tag -> main ends up equal to the tag.
git fetch yaleh main && git checkout -B main yaleh/main
git merge --ff-only "$TAG" && git rev-parse main && git rev-parse "$TAG"   # equal

# Negative arm: add a commit to main that is not in the tag -> merge --ff-only exits non-zero
# and the push is never reached.
git checkout -B main yaleh/main && echo divergence >> README.md && git commit -am "diverge main"
git merge --ff-only "$TAG" || echo "refused: non-fast-forward"
```

The negative arm must print a real `fatal: Not possible to fast-forward, aborting.` from git — a
hand-written echo is not evidence.
