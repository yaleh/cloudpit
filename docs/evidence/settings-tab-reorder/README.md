# Settings tab reorder, grouping and reachability

Evidence for `gap-settings-tab-reorder-layout` (2026-12-20). The criterion is reachability, not
the array order: at 1366×768, 1600×900 and 390×844 every visible settings section must be
reachable, the desktop sidebar must be its own scroll container with five group headings, and the
phone entry must no longer depend on a hidden horizontal pill scroller.

## How this was captured

One throwaway instance per run: a temp SQLite database provisioned with a single `owner` account
through the shipped account service, the shipped server composition (`server/index.ts`) booted
with `SHARED_INSTANCE=1`, and one Vite client pointed at it. The spec signs in through the real
login form and drives the real settings dialog. Nothing is stubbed, and the instance is destroyed
after the run.

| Step | When (local) | Tree | Command |
| --- | --- | --- | --- |
| Baseline | 2026-12-20 10:43 | `fecc1ecb5` (pre-change `develop`) | `SETTINGS_REORDER_CAPTURE=baseline npx playwright test e2e/settings-sidebar-reachability.spec.ts` |
| After | 2026-12-20 10:58 (captured after the implementation commit, so the recorded `commit` is the one answering) | implementation commit named in each JSON's `commit` | `npx playwright test e2e/settings-sidebar-reachability.spec.ts` |

The baseline run is on the unmodified registry/sidebar: the production order and rendering had not
been edited when `before-*.json` was written. The baseline was captured as JSON only — the geometry
and clipping readings are the evidence the task asks for; the three committed screenshots show the
shipped after-state.

## Desktop readings

`nav.scrollHeight` / `nav.clientHeight` are the settings sidebar's `<nav>`; a real scroll container
has `scrollHeight > clientHeight` and a non-zero `scrollTop` once scrolled. `clipped` counts tabs
that are not fully inside the settings dialog at `scrollTop = 0`.

| Viewport | Before | After |
| --- | --- | --- |
| 1366×768 | nav 768 / 768 — **not** a scroll container; last tab `sharedInstanceUsers`; clipped by the dialog: `about`, `diagnostics`, `sharedInstanceUsers`; after setting `scrollTop` the last tab is still outside the dialog (`lastTabInsideDialog: false`, `scrollTop: 0`) | nav 969 / 624; scrolls to `scrollTop: 345`; last tab `diagnostics` fully inside both the nav and the dialog |
| 1600×900 | nav 768 / 768 — **not** a scroll container; clipped by the dialog: `sharedInstanceUsers`; last tab outside the dialog after scrolling | nav 969 / 743; scrolls to `scrollTop: 226`; last tab `diagnostics` fully inside both |

The baseline is why the fix is needed at both viewports: `Users & Roles` was the last entry and it
was cut off by the dialog's own `overflow-hidden`, with no element to scroll. After the change the
five headings (`Agents & models`, `Personal`, `Identity & access`, `Tools & extensions`, `System`)
add height, so the sidebar has its own `min-h-0 overflow-y-auto` scroll container and
`Diagnostics` stays reachable in both viewports. The criterion also trial-clicks all 17 registered
tabs and clicks `Diagnostics` and `Users & Roles` for real, asserting each becomes
`aria-current="page"`.

## Phone (390×844)

The shipped shape is a trigger + grouped dialog: the trigger names the active section and opens a
dialog listing all 17 visible tabs under the same five headings. `after-390x844.png` is the open
dialog. The run reads: 17 tabs listed, 5 headings, **2 operations** (open, pick Diagnostics) to
reach `Diagnostics`, the trigger then names `Diagnostics`, and both Escape and the backdrop close
the dialog and return focus to the trigger (`document.activeElement` is the trigger). No hidden
horizontal scroll is involved.

## zh-CN

Switched through the shipped Appearance → Language select (`i18n.changeLanguage('zh-CN')`), then
read the real sidebar: `本设备` (This device), `远程访问` (Remote Access) and the group headings
`智能体与模型 / 个人 / 身份与访问 / 工具与扩展 / 系统` — not the English defaults.

## Files

- `before-1366x768.json`, `before-1600x900.json` — baseline geometry (pre-change tree).
- `after-1366x768.json` — after geometry for both viewports (`viewports`), plus the `mobile` and
  `locale` readings. They live in this one JSON so the evidence set stays exactly the four JSON
  files the task declares.
- `after-1600x900.json` — after geometry for 1600×900.
- `after-1366x768.png`, `after-1600x900.png` — shipped grouped desktop sidebar with `Diagnostics`
  active and scrolled into view.
- `after-390x844.png` — the phone trigger + open grouped dialog.

Re-running `npx playwright test e2e/settings-sidebar-reachability.spec.ts` rewrites the `after-*`
files on the current tree; the baseline files must not be regenerated to claim a new baseline.
