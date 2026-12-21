---
id: gap-live-deploy-acceptance
title: 在真实服务上部署并验收 durable receipt、source availability 与 case 入口
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-engineering-case-production-composition
  - gap-engineering-case-read-surface
  - gap-command-receipt-retention-observability
  - gap-transcript-source-availability-ui
---
## Proposal

当前 systemd 服务仍运行在 `buildSha 710d8178…`，落后于 `develop 456fe78d8`：运行中的 `dist-server` 的 `cockpit-liaison-wiring.js` 仍直接 `createChatControlService(...)`，没有 durable receipt 装饰，`mcp-control-deps.js` 也没有 receipt 读面。因此 GOAL-071 的 accepted receipt、restart unknown 与 `run_get.details.durableReceipt` 在当前服务里不可用。本任务在人工决定的重启窗口内重建两端产物、用 detached 重启脚本切换服务，并用真实服务读数证明三组能力（receipt、transcript source、engineering case 入口）生效；先 build 后 restart，失败按 upgrading 文档回滚。

## AC

- [ ] `node scripts/verify-live-deploy-acceptance.mjs --check` exits 0 and proves `/health` 的 `buildSha` 等于当前 HEAD、`dist/build-info.json` 与 `dist-server/build-info.json` 一致、运行中的 composition 含 `createDurableCommandReceiptControl`，并对一个 scratch 会话完成 `session_send → run_get` 后读回 `details.durableReceipt`，同时一次真实历史读取带回 `sourceAvailability`。
- [ ] （待外部） 由人 yale 选定停机窗口并执行 `bash scripts/restart-server-detached.sh`，重启后同一脚本复跑 exit 0，读数与证据写入 `docs/evidence/live-deploy-acceptance/`。

## DoD

生产服务在新 build 上运行，`/health` 的 buildSha 与 HEAD 一致，真实 `session_send` 产生一条 durable receipt 并可从 `run_get` 读回，真实历史读取返回 `sourceAvailability`，失败时按升级文档回滚并保留前后读数；不把“已合入”当作“已部署”。

## Touches

- scripts/verify-live-deploy-acceptance.mjs (new)
- scripts/restart-server-detached.sh
- docs/evidence/live-deploy-acceptance/latest.json (new)
- tasks/gap-live-deploy-acceptance.md