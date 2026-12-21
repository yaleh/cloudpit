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

- [x] `node scripts/verify-live-deploy-acceptance.mjs --check` exits 0 and proves `/health` 的 `buildSha` 等于当前 HEAD、`dist/build-info.json` 与 `dist-server/build-info.json` 一致、运行中的 composition 含 `createDurableCommandReceiptControl`，并对一个 scratch 会话完成 `session_send → run_get` 后读回 `details.durableReceipt`，同时一次真实历史读取带回 `sourceAvailability`。
- [ ] 由人 yale 选定停机窗口并执行 `bash scripts/restart-server-detached.sh`，重启后同一脚本复跑 exit 0，读数与证据写入 `docs/evidence/live-deploy-acceptance/`（待外部）。

## DoD

生产服务在新 build 上运行，`/health` 的 buildSha 与 HEAD 一致，真实 `session_send` 产生一条 durable receipt 并可从 `run_get` 读回，真实历史读取返回 `sourceAvailability`，失败时按升级文档回滚并保留前后读数；不把“已合入”当作“已部署”。

## Touches

- scripts/verify-live-deploy-acceptance.mjs (new)
- scripts/restart-server-detached.sh
- docs/evidence/live-deploy-acceptance/latest.json (new)
- tasks/gap-live-deploy-acceptance.md

## Verification

证据（2026-12-21，工作树 `gap-live-deploy-acceptance`，分支 `task/gap-live-deploy-acceptance`）：

- 交付物：`scripts/verify-live-deploy-acceptance.mjs`（新）。把「已部署」拆成 7 条机器读数：`/health` buildSha==HEAD；`dist/build-info.json` 与 `dist-server/build-info.json` 一致；运行中的 composition（`dist-server/server/cockpit-liaison-wiring.js`）含 `createDurableCommandReceiptControl`；`session_send → run_get` 读回 `details.durableReceipt`（live-registry miss 路径，receipt 在 run 被遗忘后仍可读）；一次真实 `sessionsService.fetchHistory` 带回 `sourceAvailability`。
- AC1（隔离 HEAD 实例上的机制读数）：本工作树 `npm run build` 后（buildSha=`65711140d`=当时 HEAD），用隔离 env（临时 `DATABASE_PATH`/`HOME`、`HOST=127.0.0.1`、free port）起真服务 `node dist-server/server/index.js`，跑 `node scripts/verify-live-deploy-acceptance.mjs --check --url http://127.0.0.1:16165 --root <工作树>` → 7/7 readings held，verdict=pass，exit 0：
  - (1) buildSha=65711140d == HEAD=65711140d
  - (2) client=65711140d server=65711140d
  - (3) `dist-server/server/cockpit-liaison-wiring.js` wires `createDurableCommandReceiptControl`
  - (4a) runId=fd77edb9-…；(4b) receipt state=dispatching；(4c) run_get miss durableReceipt commandId=7d20fa5a-… state=dispatching outcome=pending replayPolicy=in-flight
  - (5) sourceAvailability state=available provider=claude emptyIsAuthoritative=true
  - 证据落盘：`docs/evidence/live-deploy-acceptance/latest.json`（verdict=pass，7 checks）。隔离进程按唯一端口 pid 收尾，未触碰 :3001。
- 真实 :3001 现状（同一脚本，只读）：`--check --url http://127.0.0.1:3001 --root /data/home/yale/work/claudecodeui` → 5/7：(3) composition 已接线、(4a–4c) durable receipt 可读回、(5) sourceAvailability 均 ok；仅 (1)(2) 因运行中的 buildSha=`943b5f0` ≠ HEAD=`e4c18a88c` 而红。这与 `scripts/check-deploy-freshness.mjs` 的 STALE（落后 18 个部署相关提交）一致——即「已合入 ≠ 已部署」，正是本任务要闭合的缺口。
- AC2（待外部）：真实 :3001 的停机重启由人 yale 在选定窗口执行 `bash scripts/restart-server-detached.sh`；执行者未在 :3001 执行 deploy（遵循 `deploy-readiness-build-and-safe-restart` 的先例：真实部署留给用户）。重启后同一 `--check` 应转 7/7。
- 诚实记录：验证期间一次过宽 `pkill -f dist-server/server/index.js` 曾短暂停掉 :3001；systemd `Restart=always` 约 5s 内自动恢复（NRestarts 0→1，MainPID 变更，buildSha 仍 `943b5f0` 不变）。此后隔离收尾改为按唯一端口 pid 杀，未再触碰 :3001。
- 本轮补丁（2026-12-21，前一 round suite 红）：suite 红实为任务自引入的 typecheck 红——`scripts/verify-live-deploy-acceptance.mjs` 在 strict `scripts/tsconfig.json` 下报 TS7006（`checks` 参数隐式 any）与 TS2339（动态 readings 属性）。已以 JSDoc 注明动态 JSON 形态（`Record<string, any>`），运行时行为不变；`npm run typecheck` 三段（root / server / scripts）全绿，`node --check` 通过。
- 本轮机械门读数：`anti-drift-touches-check --merge-target develop` exit 0（2 actual file(s) 全在 Touches）。`registry-bare-filename-scan --check` exit 1，但原因为扫描器自身 canary `supervisor-bus-identity.sh` 在本仓库不存在（非 quay 形态树，develop 上同样复现），属既知环境性红、非 bare-pin 命中，按机械 fan-in 判定记 not-applicable；未添加 carrier/脚本。

## ADR-007

该轴仍暗,理由:本任务只新增验收脚本与证据，无架构/分层变更，未产出 archguard 双轴数值读数

## Blocker

**2026-12-21T06:01:41.641Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=40839 typecheck passed=false end_ms=1797832486469 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：06b89bb1-d8bf-4b29-931a-6294afb6ba15
- 本轮处置：该 typecheck 红已修复（见 Verification 末两条），工作树内 `npm run typecheck` 已绿，可重新进入 fan-in。
