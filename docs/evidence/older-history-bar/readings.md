# older-history bar — visual readings

Task: `gap-older-history-bar-visual-refinement`. Tree: this worktree, branch
`task/gap-older-history-bar-visual-refinement` (cut from `develop`). This is a
visual-only refinement of the component `gap-older-history-bar-unification`
landed (`de59d24b2`); its behaviour contract is unchanged.

## What changed, in one line

The centered gray sentence with blue underlined links became a quiet **History
capsule**: a count chip (History icon, tabular `{shown} / {total}`, 3px progress
track with `role="progressbar"`), a divider, an outlined primary pill with an
`ArrowUp`, and a ghost secondary action — all design-token classes, so light and
dark read from the same markup.

## AC commands and readings

| AC | command | result |
| --- | --- | --- |
| Unit structure and states | `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` | 10 passed; red baseline first: 4 failed on the old bar (missing `[data-older-history-count]` / `[data-older-history-progress]`) |
| Progress clamp (355 held / 314 persisted) | same file | `[data-older-history-progress]` `aria-valuenow=314`, `aria-valuemax=314`; root `textContent` never contains `355 of 314`; `data-older-history-shown=314` |
| Visual contract: no underline | `grep -n "underline" src/modules/chat/transcript/OlderHistoryBar.tsx` | 0 hits (exit 1) |
| Visual contract: no gray tokens | `grep -nE "text-gray-\|border-gray-\|bg-gray-" src/modules/chat/transcript/OlderHistoryBar.tsx` | 0 hits (exit 1) |
| Visual contract: capsule structure | `grep -n "data-older-history-count\|data-older-history-progress\|tabular-nums\|History\|ArrowUp" src/modules/chat/transcript/OlderHistoryBar.tsx` | count chip (82), progress (89), tabular reading (85), `History` icon (83), `ArrowUp` (153) |
| Contract preservation | `grep -rn "data-older-history" src/modules/chat src/modules/chat-session` | production render point only in `OlderHistoryBar.tsx`; other hits are that component's own doc/test selectors |
| Contract preservation | `grep -rn "data-has-older-page" src e2e` | 0 hits |
| Contract preservation | `grep -rn "visibleMessageCount\|INITIAL_VISIBLE_MESSAGES\|loadEarlierMessages" src` | 0 hits |
| Contract preservation | `grep -rn "showingLast" src/modules/chat src/modules/i18n/locales` | 0 hits |
| E2E page/local | `npx playwright test e2e/transcript-prefetch.spec.ts -g "one older history control"` | 1 passed; regenerates `page.png` / `local.png` |
| E2E dark/mobile | `npx playwright test e2e/transcript-prefetch.spec.ts -g "capsule dark and mobile"` | 1 passed; writes `capsule-page-dark.png` / `capsule-mobile.png` |
| Gate: typecheck | `npm run typecheck` | exit 0 (client, server, scripts) |
| Gate: lint | `npm run lint` | exit 0 (warnings only, none in the changed files) |
| Gate: ratchet | `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` | 9/9 pass; baseline unchanged |
| Size | `wc -l src/modules/chat/transcript/OlderHistoryBar.tsx` | 165 lines (< 800) |

## Browser evidence (real Chromium against the isolated instance)

- `docs/evidence/older-history-bar/page.png` — `data-older-history="page"`, 837×58:
  count chip `20 / 4800` with the `History` icon and a 3px track, divider,
  `↑ Load earlier messages`, ghost `Load all messages (4800)`.
- `docs/evidence/older-history-bar/local.png` — after `Load all messages`,
  `data-older-history="local"`, 837×58: green `✓ All messages loaded` chip,
  count chip `100 / 4800`, `↑ Show earlier messages`, ghost `Show all messages`.
- `docs/evidence/older-history-bar/capsule-page-dark.png` — same `page` controls
  under `prefers-color-scheme: dark` (the spec also asserts the `<html>` element
  carries the `dark` class), 837×58, token colours invert.
- `docs/evidence/older-history-bar/capsule-mobile.png` — 390×844, `local` state
  (after `Load all`; no server-side page remains, so the short pane cannot arm a
  prefetch mid-shot), 358×93, a two-row `rounded-2xl` card: row 1 = `All messages
  loaded` + `100 / 4800`, row 2 = `Show earlier messages` + `Show all messages`,
  both labels whole (the spec asserts `scrollWidth - clientWidth <= 1`).

The dark/mobile spec also reads the behaviours the shots cannot:

- exactly one `[data-older-history]` marker;
- both button names visible in dark and in the 390px viewport;
- the phone capsule's computed `flex-direction` is `column`, the check/count row
  spans the card, and the two actions share the same baseline (one row);
- the dark colour scheme actually applies (`document.documentElement` has `dark`).

## ADR-007 dark axis

该轴仍暗,理由:本任务只重写 OlderHistoryBar 的视觉层并补测试/截图，不新增模块目录、不新增跨包导入边，目录级 SCC 读数不变。
