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
