# 旧历史进度改用 raw persisted 行 — real readings

- task: `gap-older-history-progress-raw-row-units`
- date: 2026-12-15
- tree: worktree of branch `task/gap-older-history-progress-raw-row-units`, cut from
  `develop` @ `8b85e7fbf`
- real browser: real Chromium via Playwright, viewport 1200×620, against a Vite dev server
  serving **this worktree's source** on `127.0.0.1:5199`, proxying `/api` + `/ws` to the live
  server on `127.0.0.1:3001` (JWT minted locally for user `yale`, read-only; no server restart,
  no writes)
- session: `100e62c1-d362-4501-a6ea-95f2b5ea7932` (Claude, persisted total `319`, first tail
  page `20`, older pages `50`)

## The defect, in one line

The bar rendered `{shown} / {total}` with `shown = chatMessages.length`, the **folded** rows
(`computeMerged` → `groupThinkingBursts`). A 319-row session folded to 222 drawn rows, so the
count stalled at `222 / 319` and could never reach its total. The progress reading now counts
**raw persisted rows held** (`slot.serverMessages.length`) as `loaded`, and keeps the folded
drawn count on a separate attribute (`data-older-history-shown`).

## AC commands and readings

| AC | command | result |
| --- | --- | --- |
| Unit: raw 20 / folded 4 / total 319 | `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` | 11 passed; case `(d2)` reads `loaded=20`, `shown=4`, total `319`, chip `20 / 319`, `data-older-history-loaded="20"` |
| Unit: realtime-over-total stays clamped | same file | `(d)` `shown=loaded=314` against total 314; never renders `355 of 314` |
| Unit: local vs exhausted vocabulary | same file | `(f)`/`(g)`/`(i)`/`(j)` green; `(g)` chip `319`-style raw progress, `data-older-history-shown=100` |
| Locales | `grep -n loadedOf src/modules/i18n/locales/*/chat.json` | 12/12 files carry `loadedOf` with `{{loaded}}`/`{{total}}` |
| i18n parity | `npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts src/modules/i18n/tests/localeInterpolationTokens.test.ts` | 7 passed |
| Typecheck | `npm run typecheck` | exit 0 (client, server, scripts) |
| Lint | `npx oxlint <changed files>` | warnings only (pre-existing), no errors |
| Architecture ratchet | `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` | 9/9 pass; `ChatInterface.tsx` stays 1834, `ChatMessagesPane.tsx` stays 859 (added comments/deps compressed to offset the wiring) |
| E2E parses | `npx playwright test --list e2e/transcript-prefetch.spec.ts` | 5 tests; the reading now queries `[data-older-history-loaded]` |

## Real-browser ledger — explicit `Load earlier` presses

Each press increments `loaded` by the page's **raw** length; the chip never reads the folded
count as progress.

| press | loaded before → after | delta | bar state | shown (folded) | chip |
| --- | --- | --- | --- | --- | --- |
| open | — | — | `page` | 4 | `20 / 319` |
| 1 | 20 → 70 | **50** | `page` | 18 | `70 / 319` |
| 2 | 70 → 120 | **50** | `page` | 55 | `120 / 319` |
| 3 | 120 → 170 | **50** | `page` | 87 | `170 / 319` |
| 4 | 170 → 220 | **50** | `page` | 126 | `220 / 319` |
| 5 | 220 → 270 | **50** | `page` | 174 | `270 / 319` |
| 6 | 270 → 319 | **49** | `exhausted` | 222 | marker only |

Final reading: `data-older-history-loaded="319"`, `data-older-history-total="319"`,
`data-older-history-shown="222"`. The visible progress chip tracked `loaded` exactly
(`20,70,…,319`); it never read `222 / 319`.

Requests issued: `offset=0 limit=20`, then `offset=20,70,120,170,220,270 limit=50` — six
raw pages, the last `49` rows (`319 = 20 + 50×5 + 49`).

## Real-browser ledger — `Load all` then local `Show earlier`

| reading | state | loaded | shown | total | chip |
| --- | --- | --- | --- | --- | --- |
| after `Load all messages` | `local` | 319 | 100 | 319 | `319 / 319` + green `All messages loaded` |
| after `Show earlier messages` | `local` | 319 | **200** | 319 | `319 / 319` |
| after `Show all messages` | `exhausted` | 319 | 222 | 319 | `319 / 319` |

`Load all` reads every raw row (`319 / 319`) and shows `All messages loaded`; `Show earlier`
changes **only** the drawn count (`shown 100 → 200`) while `loaded` stays `319`; `Show all`
settles at `exhausted` with `319 / 319`.

## Evidence files

- `readings.json` — full ledger (opened/press geometry, deltas, states, requests).
- `load-earlier-opened-page.png` — opened `page` state, `20 / 319`.
- `load-earlier-exhausted.png` — after six `Load earlier` presses, `exhausted`.
- `load-all-local.png` — after `Load all messages`, `local` with the `All messages loaded` chip.
- `load-all-exhausted.png` — after `Show all messages`, `exhausted`.

## ADR-007 dark axis

该轴仍暗,理由:本任务只把 older-history 进度读数从折叠行改到 raw persisted 行并补选择器/文案/测试，不新增模块目录、不新增跨包导入边，目录级 SCC 读数不变。
