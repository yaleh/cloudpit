# Screenshots

Every image on this page was captured from a running **isolated demo instance** — a private HOME,
database and port produced by `scripts/acceptance-instance.mjs` and filled by
`scripts/docs-demo-seed.mjs`. No live project, conversation, path or credential appears in any
capture, and the images are not retouched or composed from live screenshots.

The machine-readable source of truth is [`manifest.json`](../screenshots/manifest.json),
read by `node scripts/docs-check.mjs --scope screenshots`. Each entry records the route, the state
the page was in, the viewport, the theme, the seed version, the source commit, the browser readings
taken on the captured page, and the forbidden-text scan result.

- Desktop captures are **1440×900**; phone captures are **390×844**.
- Locale `en-US`, timezone `UTC`, reduced motion, device scale factor 1.
- The demo projects are invented (`northwind-console`, `northwind-api`, `northwind-notes`).

## Home overview

The landing page: every project, what is running, what just ended and the fleet's task readings.

![Home overview](../screenshots/home-overview.png)

## A conversation

A demo conversation with thinking rows, tool rows and the composer, in the light theme.

![Conversation, light theme](../screenshots/chat-hero.png)

## The same conversation, dark theme

![Conversation, dark theme](../screenshots/chat-dark.png)

## New session

Starting a conversation in a project: provider, model and the resident switch.

![New session](../screenshots/new-session.png)

## Agent settings

The settings dialog's Agents section, on the built-in model library every model picker reads.

![Agent settings](../screenshots/agents-settings.png)

## A resident session

The resident lifecycle is visible on the session row. The isolated instance has no provider
process, so the row reports its real state — resident, not running — rather than claiming a live
resident. The manifest records this substitution and its reason.

![Resident session](../screenshots/resident-running.png)

## Cockpit

The cockpit's decision queue (its Cards view) over the demo fleet. Captured with the fixture card
provider switched on in the instance's own server settings file; the cards' subjects are invented
for the demo.

![Cockpit](../screenshots/cockpit-stage.png)

## Quay panel

The Quay side panel reading the demo board (`API-014` ready, `API-015` needs human) through the
project's quay CLI.

![Quay panel](../screenshots/quay-panel.png)

## Architecture

The standalone architecture page for a demo session, showing the entities the conversation
mentions and their neighbours.

![Architecture](../screenshots/architecture.png)

## Workspace tabs

The workspace's side views on the Files tab: the tab strip and the demo project tree.

![Workspace tabs](../screenshots/workspace-tabs.png)

## Inference profiles

The shared inference document: the single provider and the two fixed profiles every LLM-backed
feature reads.

![Inference profiles](../screenshots/inference-profiles.png)

## Diagnostics

Feature health and recent failures.

![Diagnostics](../screenshots/diagnostics.png)

## Onboarding

The first-run setup wizard, captured with the isolated user's `has_completed_onboarding` flag off.

![Onboarding](../screenshots/onboarding.png)

## Phone: a conversation

The same demo conversation at 390×844.

![Phone conversation](../screenshots/mobile-chat.png)

## Phone: workspace tabs

The Files view on a phone, with the active workspace in the header and the bottom view picker.

![Phone workspace tabs](../screenshots/mobile-tabs.png)

## Phone: cockpit remote

The input half of the cockpit hub, opened by scanning the stage's code.

![Cockpit remote](../screenshots/cockpit-remote.png)

## Reproducing a capture

The capture plan is `scripts/docs/capture-plan.mjs`; it names each route, viewport, theme and the
clicks that reach the captured state.

The state directory and the worktree it lives under must not contain `/home/`, the operator's
login name or a live project name, and must not sit under `/tmp` or `/var/tmp`:
`classifyEphemeralProjectPath` (`server/shared/utils/workspace.ts`) files a `/tmp`-rooted project
under the **Temporary** group, which drops the `home-overview` sidebar marker, and a home path
leaks the operator identity. Use a demo-shaped root such as `/run/user/<uid>/docs-demo/state` or
`/work/docs-demo/state`; `capture-screenshots.mjs` redacts the state dir and worktree root to
`/work/state` before the forbidden scan and records the replacements under
`forbiddenScan.redactions` in the manifest.

In outline:

```bash
# 1. Build the demo state and prepare it (renames the demo frontend, rewrites transcript paths).
node scripts/docs-demo-seed.mjs --state-dir "$PWD/tmp/docs-demo/state" --json
node scripts/docs/capture-state.mjs --state-dir "$PWD/tmp/docs-demo/state" --prepare --json

# 2. Start the isolated instance on that state. Pass the settings the captured pages need at
#    boot: the cockpit captures need cockpit.enabled/fixtureCards, the quay panel needs
#    quay.entrypoints. The file must be absolute and mode 0600.
chmod 600 /tmp/docs-demo-server-settings.json
node scripts/acceptance-instance.mjs start --worktree "$PWD" \
  --state-dir "$PWD/tmp/docs-demo/state" --candidate "$(git rev-parse HEAD)" \
  --settings-extra /tmp/docs-demo-server-settings.json --json

# 3. Capture (the driver prunes the acceptance instance's own fixture project first).
node scripts/docs/capture-screenshots.mjs --base-url "http://127.0.0.1:<port>" \
  --state-dir "$PWD/tmp/docs-demo/state" --source-sha "$(git rev-parse HEAD)" --json

# 4. Validate.
node scripts/docs-check.mjs --scope screenshots
```

### Capturing at a pinned SHA

A capture built against a checkout whose HEAD is still moving races its own `candidate == HEAD`
check. `scripts/release/capture-screenshots-pinned.mjs` removes the race instead of the driver: it
creates a detached `git worktree` at one commit in a clean path
(`/run/user/<uid>/cloudpit-capture-<sha>`), symlinks `node_modules`, asserts the resolved HEAD equals
`--candidate` (both SHAs are printed on a mismatch), runs the seed → prepare → start → capture chain
from inside that worktree, copies `docs/screenshots` (with `manifest.json`) back to `--dest`, and
removes the worktree on both the success and the failure path.

```bash
node scripts/release/capture-screenshots-pinned.mjs --sha "$(git rev-parse HEAD)" \
  --quay-cli <absolute path to the quay CLI> --json
# pinning-chain smoke test only (no browser/build):
node scripts/release/capture-screenshots-pinned.mjs --sha "$(git rev-parse HEAD)" --dry-run --json
```

`--dry-run` replaces the browser pipeline with a marker capture, so create → symlink → copy-back →
cleanup can be exercised in a temporary repository. The alternative is to **pause the quay driver**
for the duration of a manual capture and resume it afterwards (see
[`../development/docs.md`](../development/docs.md)); the pinned worktree is preferred because it
needs no coordination with a running driver and cannot drift.

The cockpit and cockpit-remote captures require the instance's server settings to carry
`"cockpit": {"enabled": true, "fixtureCards": true}` and the quay panel requires
`"quay": {"entrypoints": {"<project root>": "<absolute path to the quay CLI>"}}`. Put both blocks
in the `--settings-extra` file named at start; the launcher merges them into the private settings
file before boot, so no hand edit or restart is needed. The file must be an absolute JSON object
of settings blocks with mode `0600`, and `residentRestore.enabled` stays forced off. The manifest
records the source URL each capture came from.

If you do restart the transient unit by hand afterwards, `stop --state-dir` still stops it: a
same-unit restart is recognised by the unit name (which carries the state root's nonce), while a
foreign unit name or a manifest from another state directory is refused before any signal.
