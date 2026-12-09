---
id: gap-transcript-closed-surface-unmount-invariant
title: 固化 transcript 全部关闭态折叠面的内容卸载不变式
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`gap-chat-closed-collapsible-body-readable-text` 已让共享 `CollapsibleContent` 在关闭时卸载 children，并验证了消息工具内容与 QuayPanel 消费面。仍需把规则提升为 transcript 的可检查不变式：逐类盘点 transcript 中关闭态 disclosure/collapsible 的实现，识别绕过共享原语、使用 CSS 零高度但继续挂载文本的路径，并为每类保留关闭、打开、再关闭的产品组件契约。此任务不重复修已完成的共享原语根因，而是审计其余关闭面并防止回归。

## AC

- [x] `src/modules/chat/transcript` 与聊天 transcript 组件的 disclosure 清单有逐项实现映射；每个关闭态文本承载面均指向卸载/不渲染逻辑或明确证明不承载文本。静态检索/清单测试能检测新增未登记的关闭面。 — 清单落在 `src/modules/chat/transcript/closedSurfaceInventory.ts`（14 条，含 id / component / files / strategy / `unmountEvidence` / 关闭态可见 header 说明）；`closedSurfaceUnmountInvariant.test.tsx` 扫描 `src/modules/chat/transcript/**`、`src/modules/chat/tools/**`、`src/shared/ui/Collapsible.tsx` 的 disclosure 信号（`aria-expanded`、`<details`、`CollapsibleContent`、`TranscriptDetails`、`grid-rows-[0fr]`/`max-h-0`），信号文件未登记即红；同时逐条断言清单里的源码证据仍在。`ToolErrorDisplay` 的关闭态 header 是一行截断预览（同一句正文），登记为显式可见 header，正文按 `[data-tool-error-body]` 节点判定。
- [x] 产品组件测试逐项断言关闭态 body 不在 `textContent` 中、打开后内容出现、再次关闭后内容消失；运行 `bash scripts/with-memory-cap.sh npx vitest run <精确新增/更新测试文件>` 退出 0。 — `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx` → 22 passed，退出 0。表驱动覆盖 16 个产品面：shared CollapsibleContent、Reasoning、WorkSegmentRecord、ToolGroupContainer、CollapsibleSection、CollapsibleDisplay、PlanDisplay、SubagentPanel、BashCommandDisplay、ToolErrorDisplay（body 节点 0→1→0）、MemoryCitations、ResidentSessionBadge（portal 0→1→0）、TranscriptDetails、MessageComponent 的 compaction / Monitor / error-details 三个 fold（0→1→0）。ToolError 的正文 marker 在关闭态 header 预览里可见，故该条按 body 节点读数，不按 textContent 唯一性。
- [x] 真实页面交互覆盖盘点中所有有用户可达路径的折叠面，记录折叠/展开/再折叠的 DOM 文本读数与截图；不能仅凭 `data-state=closed` 或零高度证明卸载。 — 隔离实例（`scripts/isolated-instance.sh`，5210，residentRestore disabled，数据为 `~/.cloudpit/auth.db` 的副本）+ 任务 worktree 的 Vite dev（5199，`/api` 代理 5210）；fixture JSONL 在 server boot 前写入 scratch HOME。逐面读数（`tmp/closed-surface-evidence/browser-readings.json`）：segment 折叠态 text=`"Work/closed-surface-edit.txt69.0s"`，所有 body marker=0；展开 segment（各 fold 仍关）所有 body marker=0、`[data-tool-error-body]`=0；逐面 关闭 0 → 打开 1 → 再关 0（reasoning/bash output/edit diff/monitor event/compaction summary 均如此，tool-error body 节点 0→1→0）；全开后全为 1、全关后全为 0。截图 `01-segment-closed.png` / `02-segment-expanded-fold-closed.png` / `03-all-open.png` / `04-all-closed-again.png` 均在 `tmp/closed-surface-evidence/`。页面不可达因而只由产品测试覆盖的面：ToolGroupContainer（当前渲染树已无消费者）、SubagentPanel（需 subagent sidecar）、MemoryCitations（Codex provenance）、ResidentSessionBadge（header portal）、error-details（只由 live error 帧产生）。
- [x] 反假臂：测试一个 `overflow-hidden`、高度为零但 children 仍挂载的替代实现，断言契约失败；另测试一个无文本 body 的非 disclosure 行，断言它不会被误报为失败。 — 运行时臂 `BadFold`（`grid-rows-[0fr]` + `overflow-hidden` + `maxHeight:0`，children 仍挂载）被 `assertClosedBodyAbsent` 以 `/closed text still carries/` 拒绝，证明契约非空；静态臂对 bypass 源码命中 `zero-height-hide`，对只用 `overflow-hidden` 的普通可见行返回 `[]`，证明扫描不过度。

## DoD

落地后 transcript 的每一种关闭态折叠文本面都由实际组件级反例测试保护，且一次真实浏览器遍历证明用户关闭后文本不再存在于 DOM、重新打开可见、再次关闭再次消失。新加折叠实现若不遵循此语义会被清单/测试拦下；截图及读数保存在 `tmp/` 并附在任务证据中，存在适用场景时同时运行场景运行器并保存 JSON 报告和检查点截图。

本任务达到：清单 + 静态扫描 + 22 条产品/反假测试 + 真实页面 4 张截图与 JSON 读数；三处 native `<details>` 已改为 `TranscriptDetails`（关闭不挂载，导出强制打开），其余关闭面此前已是条件渲染，现全部纳入清单与门。页面遍历本身即场景：隔离实例 server + Vite worktree client + seeded transcript，读数与截图见 Evidence。

## Evidence

- **AC1 清单与静态门**：`src/modules/chat/transcript/closedSurfaceInventory.ts` 14 条映射；`closedSurfaceUnmountInvariant.test.tsx` 的 inventory 组 4 条通过（信号全覆盖、证据仍在、零高度仅在共享原语允许、id/strategy 合法）。
- **AC2 产品臂**：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx` → `22 passed (22)`，退出 0。连同既有/相邻判据：`monitorEventCollapseRender.test.tsx`、`errorRowDetails.test.tsx`、`collapsibleClosedBody.test.tsx`、`reasoningCollapsedSpacing.test.tsx` → `5 files / 37 passed`，退出 0。`src/modules/chat/tests` + `src/modules/chat/transcript/tests` 全目录 → `142 files / 1201 passed`，退出 0。
- **既有契约调整（同批源码变更的必然后果）**：`monitorEventCollapseRender.test.tsx` 原先断言“关闭的 `<details>` 里仍有全部事件 `<li>`”，正是本任务要移除的旧语义；现改为关闭态 `li=0`、打开后事件全在。`errorRowDetails.test.tsx` 原先在关闭态读 `elapsedMs`/`inFlightToolCalls`；现关闭态只读 summary（`code=`/`mode=`），打开后才断言详情 body 的机器字段。两文件因此进入 Touches。
- **AC3 真实页面**：隔离实例 `5210`（`residentRestore started=0`，scope sweep off），worktree Vite `5199` 代理 `5210`；fixture `closed-surface-fixture` 在 boot 前 seed 到 `<scratch>/.claude/projects/closed-surface-workspace/closed-surface-fixture.jsonl`。读数逐字段见 `tmp/closed-surface-evidence/browser-readings.json`；截图 `01-segment-closed.png`、`02-segment-expanded-fold-closed.png`、`03-all-open.png`、`04-all-closed-again.png`。浏览器读数全部来自 `textContent` / body 节点计数，不是 `data-state` 或几何。
- **AC4 反假臂**：`rejects a zero-height mounted body` 与 `the scanner flags the zero-height bypass and does not flag a plain row` 两条通过。
- **静态门**：`npm run typecheck`（client + server + scripts）退出 0；`npx oxlint --config .oxlintrc.json` 对新增/修改文件退出 0（`MessageComponent.tsx` 仅剩其原有的 `@/modules/chat-session` 重复 import 警告，非本任务引入）。
- **ADR-007 读数**：`frontend-import-cycle-budget.test.ts` / `server-import-cycle-budget.test.ts` 退出 0；读数见下。新文件只落在既有 `modules/chat/transcript` 目录内，未新增目录环。
- **Touches 布局说明**：任务最初的 Touches 写有 `src/modules/chat/transcript/ToolMessage.tsx`（该文件在当前树不存在）。真实承载面是 `MessageComponent.tsx`（三个 native fold）与新增的 `TranscriptDetails.tsx`；按记忆 `stale-gap-touches-src-layout-do-not-create-dead-aliases` 不造死别名文件，Touches 已改为真实路径。
- **oversize ratchet（2026-12-09 复跑修复）**：`MessageComponent.tsx` 802→799 行（仍在 Touches 内）——三处 fold 调用点的 `summaryClassName` 完全相同，收进 `TranscriptDetails` 的默认参数（渲染语义不变；产品测试 22 passed 复验）。`npx tsx --test server/shared/tests/architecture-ratchet.test.ts` → 6 passed，退出 0；merge develop 后复跑仍 6 passed。`npm run typecheck` 退出 0。anti-drift Touches 检查：7 actual files 全部在声明的 11 个 Touches 条目内。

## ADR-007 暗轴

L_G frontend-directory-scc: sccs=[9,3,2] groups=3 files=850
L_G server-directory-scc: sccs=[] groups=0 files=753

## Touches

- tasks/gap-transcript-closed-surface-unmount-invariant.md
- src/modules/chat/transcript/TranscriptDetails.tsx (new)
- src/modules/chat/transcript/closedSurfaceInventory.ts (new)
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx (new)
- src/modules/chat/tools/ToolErrorDisplay.tsx
- src/modules/chat/tests/monitorEventCollapseRender.test.tsx
- src/modules/chat/tests/errorRowDetails.test.tsx
- src/modules/chat/transcript/WorkSegmentRecord.tsx (inventoried, unchanged)
- src/shared/ui/Collapsible.tsx (inventoried, unchanged)
- src/modules/chat/tests/collapsibleClosedBody.test.tsx (unchanged control)

## Blocker

**2026-12-09T12:03:38.946Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat/transcript/MessageComponent.tsx 基线外→802 — 基线外的文件不得超过 800 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：78afc197-5939-4a53-8623-4029dd61c972
- **已修复（2026-12-09）**：把重复的 summary class 收进 `TranscriptDetails` 默认值后 `MessageComponent.tsx` 为 799 行；ratchet 6/6 绿，typecheck 0。
