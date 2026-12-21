# How these docs are built and checked

Cloudpit's documentation is plain Markdown with relative links — no static-site generator, no
generated HTML. This page is the contributor's contract for keeping it current:

- the 18 product screenshots: 11 repeatable demo captures plus 7 per-entry live captures;
- the screenshot manifest and gallery;
- the provider, locale and version fact pins;
- translation sync for the 11 README translations;
- the CI gate (`npm run docs:check`) and the release checklist hook.

The entry point for the documentation set is [`docs/README.md`](../README.md). Screenshots are
described in [`docs/user/screenshots.md`](../user/screenshots.md), and the isolated demo state in
[`docs/operations/docs-demo-state.md`](../operations/docs-demo-state.md).

## The check: `npm run docs:check`

```bash
npm run docs:check                                  # every scope, exits 0 on a clean tree
node scripts/docs-check.mjs --scope links           # one scope
node scripts/docs-check.mjs --scope images
node scripts/docs-check.mjs --scope facts
node scripts/docs-check.mjs --scope i18n
node scripts/docs-check.mjs --scope screenshots
node scripts/docs-check.mjs --scope readme
node scripts/docs-check.mjs --self-test             # negative controls, real child processes
```

| Scope | What it proves |
| --- | --- |
| `links` | Every relative link in the root README and product `docs/**` resolves. Dated internal records (`proposals/`, `plans/`, `evidence/`, `experiments/`, `analysis/`, `prototypes/`) are excluded — their paths are history. |
| `images` | Every relative image resolves to a non-empty PNG with a readable IHDR header. |
| `facts` | Provider registry keys, locale directories, the package version in the documented `/health` example, the screenshot inventory, and forbidden old-narrative text all match the code. |
| `i18n` | Every `docs/README.<locale>.md` translation matches the English README's heading levels, image references, relative-link set, provider table and sync banner. |
| `screenshots` | `docs/screenshots/manifest.json` has the 16 fixed slugs, every PNG header matches its viewport, hashes are distinct, readings agree, forbidden visible text (including absolute paths outside the demo roots `/work/` and `/run/user/`) is absent, and the gallery references every image. A freshness warning (never a failure) fires when the newest `capturedAt` is more than 60 days older than the latest git tag. |
| `readme` | The root README has the 13-section layout, code-derived provider/settings/workspace lists, relative screenshots only, and no drift-prone counts or raw commit ids. |

Findings name the file, line and target. `--self-test` drives bad-link, missing-image and
fact-drift fixtures through the real CLI and asserts each exits non-zero and names the file on
stderr. No npm dependencies are added for any of this: Markdown links, PNG headers, facts and the
YAML workflow are read with Node built-ins (the workflow test uses the repository's existing
`yaml` dependency).

## Fact pins

Facts are read from the code on every run; no literal count is stored in the checker.

- **Providers** come from `server/modules/providers/provider.registry.ts` (and the `LLMProvider`
  union). The registry currently has 7 keys. The check compares that set with the tables in
  `README.md`, `docs/reference/providers.md` and `docs/user/providers-and-models.md`. **Adding a
  provider** fails with `missing-provider-runtime-id <id>` naming the doc table to update.
- **Locales** come from directory names under `src/modules/i18n/locales` (currently 12). The
  check compares that set with the state table in `docs/README.i18n.md` and with the
  `docs/README.<locale>.md` translation files. **Adding a locale** fails naming the missing
  translation file or state-table row; a translation file without a locale fails naming that file.
- **Version** comes from `package.json`. The JSON example in `docs/admin/diagnostics.md` must show
  the same version. **Bumping the version** fails naming `docs/admin/diagnostics.md` — and
  `package.json`'s `version` lifecycle script runs `node scripts/docs/sync-version.mjs` to rewrite
  that one field into the `chore(release)` commit. The synchronizer fails closed (the release
  aborts before publish) when the document or `package.json` cannot be read; it never relaxes the
  pin. release-it's `before:npm:release` hook runs `npm run docs:check` before anything is
  published.
- **Screenshots** come from `docs/screenshots/*.png` and `manifest.json`. A PNG without a manifest
  entry (or a manifest entry without a file) fails naming that file.
- **Forbidden old narrative** (stale commit/changed-file counts and the retired upstream product
  name) must not return to product Markdown; the finding names the file and line.

## Maintaining the 18 screenshots

The manifest has 11 reproducible demo entries and 7 manually captured entries from the running
instance. Each record's `origin` is authoritative. Demo captures use a private HOME, database and
port from `scripts/acceptance-instance.mjs` and `scripts/docs-demo-seed.mjs`; live captures use the
real project/service and may display local project names. Neither origin may display credentials,
bearer tokens, API keys or secret material.

`scripts/docs/capture-plan.mjs` records the route, viewport, theme and markers for all 18 entries.
`scripts/docs/capture-screenshots.mjs` runs only entries without `manual: true`; a full demo refresh
preserves manual screenshots already in the manifest. `--only` refuses manual slugs so an isolated
fixture cannot overwrite a live image with a blank or substituted state.

### State path constraints

The state directory (and the worktree root it is created under) is not free-form: the app paints
the project path in the sidebar and the forbidden scan reads it. Three constraints apply:

- **No `/home/` and no operator login name.** A state path under `/home/<login>/` prints the real
  home directory and the operator's account name, both of which the forbidden scan rejects.
- **No live project name.** A path that contains a live project's name (`claudecodeui`) names a
  real project in a published screenshot.
- **Not under `/tmp` (or `/var/tmp`).** `classifyEphemeralProjectPath` in
  `server/shared/utils/workspace.ts` classifies a `/tmp`-rooted project as ephemeral, so the app
  files it under the **Temporary** group; the `home-overview` sidebar then loses its project
  marker and the capture fails its visible-marker check.

Recommended: put the state under a demo-shaped, sanctioned root such as
`/run/user/<uid>/docs-demo/state` or `/work/docs-demo/state`; both are exempt from the
forbidden-path scan. As a safety net, `scripts/docs/capture-screenshots.mjs` redacts the state
dir and the worktree root to `/work/state` before the forbidden scan and records every
replacement under `forbiddenScan.redactions` in the manifest, so the pipeline does not fail merely
because of where the state lives — but keeping the recommended layout keeps the manifest readings
honest.

1. **Seed the demo state.** From the repository root, with a clean tree:

   ```bash
   node scripts/docs-demo-seed.mjs --state-dir "$PWD/tmp/docs-demo/state" --json
   node scripts/docs-demo-seed.mjs --state-dir "$PWD/tmp/docs-demo/state" --verify --json
   ```

2. **Start the isolated acceptance instance** on that state root. It builds the candidate and
   writes its port and credentials under the state dir; the command prints its JSON summary.

   ```bash
   node scripts/acceptance-instance.mjs start \
     --worktree "$(git rev-parse --show-toplevel)" \
     --state-dir "$PWD/tmp/docs-demo/state" \
     --candidate "$(git rev-parse HEAD)" --json
   ```

3. **Capture the screenshots** with the base URL reported by `start` (or read from the state's
   `credentials.json`), a 40-character source SHA, and the state dir:

   ```bash
   node scripts/docs/capture-screenshots.mjs \
     --base-url http://127.0.0.1:<port> \
     --state-dir "$PWD/tmp/docs-demo/state" \
     --source-sha "$(git rev-parse HEAD)"
   ```

   The driver walks all 16 entries in `scripts/docs/capture-plan.mjs`:
   `home-overview`, `chat-hero`, `chat-dark`, `new-session`, `agents-settings`,
   `resident-running`, `cockpit-stage`, `quay-panel`, `architecture`, `workspace-tabs`,
   `inference-profiles`, `diagnostics`, `onboarding`, `mobile-chat`, `mobile-tabs`,
   `cockpit-remote`. Each capture asserts its visible markers, scans visible text for forbidden
   values (real home path, login name, live project names, absolute filesystem paths, token
   material), reads back the page readings, and rejects unexpected PNG dimensions. A capture does
   not sleep a fixed interval: it waits for the entry's readiness marker — for `diagnostics`, the
   `Reply suggestions` feature row the page loads asynchronously — and abandons the page with
   `ready-timeout` when the marker never appears, so an empty state is never photographed. The
   forbidden scan rejects multi-segment absolute paths except the isolated demo roots (`/work/`,
   `/run/user/`) and paths inside a URL; a slash command such as `/quay:init` is not a path.

4. **Re-shoot one demo page only.** `--only` merges by slug; manual live slugs are refused by this
   driver, so it cannot replace a live screenshot with isolated fixture state:

   ```bash
   node scripts/docs/capture-screenshots.mjs --base-url http://127.0.0.1:<port> \
     --state-dir "$PWD/tmp/docs-demo/state" --source-sha "$(git rev-parse HEAD)" \
     --only architecture
   ```

5. **Refresh a live entry from the running service.** Use an isolated/read-only browser identity,
   set the manifest viewport, open the route and interact only with view/filter controls. Do not send
   a chat message, start/stop a resident process or trigger a paid Polish request for a screenshot.
   Save directly to the listed PNG path, read `/health` for `sourceBuildSha`, record the real route,
   visible markers, theme and `capturedAt`, and set the entry's origin to `running-instance` (or
   `running-instance-with-local-composer-state` for an unsent draft/composer fixture). Keep token and
   secret scans enabled; the live origin only permits project names and paths. Review the resulting
   pixels for text rendered in canvas or images, which `innerText` cannot scan. The checked-in live
   entries are `home-overview`, `chat-hero`, `chat-dark`, `resident-running`, `quay-panel`,
   `input-history` and `provider-sessions`.

6. **Stop the instance** when done:

   ```bash
   node scripts/acceptance-instance.mjs stop --state-dir "$PWD/tmp/docs-demo/state" --json
   ```

6. **Verify the manifest and gallery.** Every PNG is written into a staging directory beside
   `docs/screenshots`; only a fully green run swaps that directory (and the manifest inside it)
   over the live one, so a page that fails leaves the previous PNGs and manifest byte-for-byte
   unchanged and never publishes a partial set. The driver writes
   `docs/screenshots/manifest.json` (`schema: docs-screenshots/v1`) with one entry per slug: `file`, `route`, `state`, `viewport`,
   `theme`, `seed`, `sourceSha`, `capturedAt`, `readings`, `forbiddenScan` and `sha256` (plus
   `substitutedFor` + `reason` where a surface cannot be produced live). `capture-screenshots.mjs`
   refuses to write the manifest when any check fails. Then:

   ```bash
   npm run docs:check
   node scripts/docs-check.mjs --self-test
   ```

   If a new screenshot is added, update `SCREENSHOT_SLUGS` in `scripts/docs/manifest.mjs`, the
   capture plan, and the gallery in `docs/user/screenshots.md` together; the `screenshots` and
   `facts` scopes name any file that is out of step.

### Pinned-SHA capture (and the pause-the-driver alternative)

A capture run against the live checkout races `acceptance-instance start`'s `candidate == worktree
HEAD` check whenever a driver fast-forwards `develop` mid-run. `scripts/release/capture-screenshots-pinned.mjs`
removes the race by pinning one immutable commit:

- `git worktree add --detach <clean-path> <sha>`, defaulting to
  `$XDG_RUNTIME_DIR/cloudpit-capture-<sha>` (a `/run/user/<uid>/…` path, so the state-path rules
  above hold and the worktree itself is not `/home`, not `/tmp`, and not a live project name);
- symlink the checkout's `node_modules` into the worktree;
- assert the resolved worktree HEAD equals `--candidate` and fail closed, printing both SHAs, when
  it does not;
- run `docs-demo-seed` → `capture-state --prepare` → `acceptance-instance start` →
  `capture-screenshots` **from inside the pinned worktree** (not the live checkout);
- copy `docs/screenshots` (which carries the manifest) back to `--dest`, and
- remove the worktree on every exit path, including a step failure or the SHA mismatch.

```bash
node scripts/release/capture-screenshots-pinned.mjs --sha <40-hex> \
  [--candidate <40-hex>] [--clean-path <abs>] [--dest <abs>] \
  [--quay-cli <abs>] [--settings-extra <abs-0600-json>] [--dry-run]
```

`--dry-run` stubs only the browser step, exercising create → symlink → copy-back → cleanup without a
build or a browser. The alternative is to **pause the quay driver** — `quay driver stop --kind worker`
and, if it is running, `quay driver stop --kind promotion` — capture on a quiescent checkout, then
`quay driver start --kind worker` (and `promotion`) again. The pinned worktree is preferred: it needs
no coordination with a running driver, and the detached HEAD cannot drift even if `develop` advances.

## Translation sync

The root [`README.md`](../../README.md) is the single source of truth. Every translation lives in
`docs/README.<locale>.md` for the non-English locales under `src/modules/i18n/locales` (currently
11 files), and [`docs/README.i18n.md`](../README.i18n.md) is the authoritative status table.

1. Change the English README first.
2. Update each translation's headings, images, relative links, provider table and sync banner
   (`source-commit` and `source-date`) to match the new English structure. The translated words
   are free-form; the structure is not.
3. Update the status table's "last synced commit" column.
4. Run `node scripts/docs-check.mjs --scope i18n` (or `npm run docs:check`), which names the file
   and drifted shape when a translation falls behind.

A new locale added to `src/modules/i18n/locales` must be added to the state table and get a
`docs/README.<locale>.md` translation; `--scope facts` fails naming whatever is missing. The
language switchers are validated to link only existing translation files for known locales.

## CI

`.github/workflows/docs.yml` runs `npm run docs:check` on pull requests and pushes to `main` when
`README.md`, `docs/**` or `package.json` changes. It uses Node 22 and runs the dependency-free
checker without `npm ci`; local and CI invoke the same command.

## Release checklist hook

The release checklist lives in [`docs/operations/releasing.md`](../operations/releasing.md). It
requires:

- `package.json`'s `version` lifecycle script runs `node scripts/docs/sync-version.mjs`, which
  updates the `/health` example in `docs/admin/diagnostics.md` to the newly bumped `package.json`
  version before the release commit, tag and npm publish; release-it's `before:npm:release` hook
  runs `npm run docs:check` before publishing;
- a green `npm run docs:check` — the authoritative gate after the bump — (and fresh screenshots
  where the feature changed a UI surface);
- the post-publish fast-forward tracked by **`release-ff-main-after-publish`**: its completion
  condition is **main 已 ff 到 release tag** — `git rev-parse main` equals `git rev-parse
  v<version>`, never a merge commit and never a force-push. The workflow step in `release.yml`
  performs that fast-forward; the checklist item confirms it from the release run.

Screenshot capture stays a documented manual step rather than a `release.yml` job: it needs a
browser and an isolated demo instance, which would make the release job slow and fragile.
