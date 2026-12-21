# Screenshots

This gallery deliberately mixes two kinds of evidence. `isolated-demo` images use the private
HOME, database and invented projects created by `scripts/acceptance-instance.mjs` and
`scripts/docs-demo-seed.mjs`. `running-instance` images show the actual local Cloudpit service,
including real project names, tasks and provider sessions. The screenshots are direct browser
captures; their pixels are not composited or retouched.

The machine-readable source of truth is [`manifest.json`](../screenshots/manifest.json),
read by `node scripts/docs-check.mjs --scope screenshots`. Every entry records its origin, route,
state, viewport, theme, source build/commit, capture time, capture method, visible markers and
credential-material scan.
Live captures may show local project identities, but bearer tokens, API keys and secret material
remain forbidden. The `chat-dark` image is an unsent draft with the **Polish** action visible; no
rewrite request or chat message was sent for that screenshot.

- Standard desktop captures are **1440×900**; the live Home and light composer captures are **1440×1000**; phone captures are **390×844**.
- Demo captures use locale `en-US`, timezone `UTC`, reduced motion and device scale factor 1.
- Demo project names are invented; live captures are labelled individually and may show local names.

## Home overview

A live fleet overview with current running sessions and project-level task readings. The captured
service build is recorded per entry in the manifest.

![Live Home overview with active sessions and task counts](../screenshots/home-overview.png)

## A conversation

A real CodeBuddy conversation in the `claudecodeui` project. The composer shows frequent-input
chips from that browser's local input history; selecting one fills the draft without sending it.

![CodeBuddy conversation with frequent input chips](../screenshots/chat-hero.png)

## Draft polish

The same CodeBuddy session in dark theme with an unsent draft and the **Polish** action visible.
This capture demonstrates where polish starts; it does not show a model-generated candidate.

![Unsent draft with the Polish action available](../screenshots/chat-dark.png)

## Input history

The **Your inputs** outline for a real CodeBuddy session, loaded from its conversation history.
This is transcript navigation, not a separate copy of the assistant conversation.

Capture pending: the previous attempt produced a blank frame, so no image is committed until a
successful capture exists.

## Multiple coding agents in one project

The conversation list is filtered to real CodeBuddy sessions in `claudecodeui`; the fleet overview
beside it shows current work across Claude, Quay and other projects. These are separate provider
sessions, not a claim that one session switches agents mid-conversation.

Capture pending: the previous attempt produced a blank frame, so no image is committed until a
successful capture exists.

## New session

Starting a conversation in a project: provider, model and the resident switch.

![New session](../screenshots/new-session.png)

## Agent settings

The settings dialog's Agents section, on the built-in model library every model picker reads.

![Agent settings](../screenshots/agents-settings.png)

## A resident session

A real Claude resident session with the **Resident** status in the header and its project
conversation open. This is a live process state, not the isolated demo's substituted not-running
row. The manifest records the source build and capture time.

![Live Resident Claude session](../screenshots/resident-running.png)

## Cockpit

The cockpit's decision queue (its Cards view) over the demo fleet. Captured with the fixture card
provider switched on in the instance's own server settings file; the cards' subjects are invented
for the demo.

![Cockpit](../screenshots/cockpit-stage.png)

## Quay panel

The live Quay project panel with a populated **12h** worker-run Gantt, five packed lanes, suite
history, task ledger and stage goals. The screenshot preserves the service's actual readings,
including its fan-in status, rather than substituting a clean demo board.

![Live Quay task Gantt, suite history and task board](../screenshots/quay-panel.png)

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
