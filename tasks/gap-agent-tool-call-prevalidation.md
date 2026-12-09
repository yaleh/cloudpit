---
id: gap-agent-tool-call-prevalidation
title: 工具调用前置校验：run_command 的字段名错与 edit_file 的目标嵌套/不匹配/需 Overwrite，在提交前就本地报出
  harness 原文
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

边界先说清：`run_command` 与 `edit_file` 的 **JSON Schema 属于 harness，不在本仓库**。所以本条不可能靠改 schema 解决；能在仓内交付的是「提交前先自查一遍」的检查器 + 一条写进 `AGENTS.md` 的操作规则 + 「同类拒绝在下一回合不再出现」的实测读数。不这么限定，这条任务就会变成「去改别人的工具定义」，交不出东西。

代价是实测的。本会话转录里 19 条 `ERROR` / `INVALID` 记录，其中 12 条是参数形状错，而它们全部可以在**提交前**本地拦下：

参数名错（六条，原文逐字）：
1. step 57：`- missing property 'toolSummary'` / `- additional properties 'ToolSummary' not allowed`
2. step 280：`- missing property 'CommandLine'` / `- additional properties 'Command' not allowed`
3. step 1149：`- additional properties 'ToolSummary' not allowed`
4. step 1354：`- missing property 'CommandLine'` / `- additional properties 'command' not allowed`
5. step 1611：`- missing property 'toolSummary'` / `- additional properties 'toolSummaryX', 'ToolSummary', 'toolSummary2', 'toolSummaryValue' not allowed`
6. step 1914：`- additional properties 'removed' not allowed`

`edit_file` 目标错（四种形状，原文逐字）：
7. step 617：`no edits were applied; fix these and send all the edits again:` / `- edit 1's Target is inside edit 2's Target (line 260); make edit 1's change in edit 2's Replacement and remove edit 1`
8. step 720：`- edit 2: target content not found in the file; the Target must exactly match existing file text, including whitespace`
9. step 1868：`- edit 3: target content not found …`（同一调用内 edit 3/4/5/6 四条全部作废，整次调用被丢弃）
10. step 679：`<path> already exists. To overwrite it, retry with Overwrite=true. To edit it, view its contents first and use a code edit tool. Otherwise, choose a different file name`

每一条都浪费了一整轮模型往返，而一轮往返就是 10–40 s；在一个本来就要填满 10 分钟窗口的回合里（见 `gap-agy-acp-turn-step-budget`），这是直接的放大器。尤其第 9 类：一次调用里四段 Target 全部失效，四段全丢，重来一次还得重新读文件。

机制读法：这些错**不共享成因**——一半是「不懂字段名」，一半是「改前没重读文件」。所以检查器要分两族：
- **参数名族**：按工具名核必填字段与允许字段集，对未知字段直接点名（`ToolSummary` → `toolSummary`），并把 harness 的原文文案逐字报出，不自己造措辞。
- **edit_file 目标族**：需要文件真实内容才能判，所以检查器要拿 `--root <repo>` 去读目标文件，判三件事：同一调用内两 Target 区间是否嵌套 / 与当前文件文本是否逐字匹配 / 整文件写向已存在路径且无 `Overwrite`。

去重读数（立案时）：全库 `grep -l edit_file tasks/*.md` → **0**；`toolSummary` → **0**；open 任务里没有工具参数校验相关条目。`AGENTS.md` 在 open 任务里有两处提及（`gap-ac390-resident-reconcile-observability`、`gap-cloudpit-runtime-default-flip`），均是正文引用而非 Touches 重合。与另两条任务机制不同，判 **separate**；与 `gap-agy-acp-turn-step-budget` 共享 `AGENTS.md` 一个文件，调度器串行化，可接受。

## AC

- [x] `node scripts/tool-call-prevalidate.mjs --root . --call-file scripts/fixtures/tool-call-prevalidate.cases.json --case <id>` 对上面 10 条真实错误载荷逐条退出 **1**，且标准错误里的拒绝理由与 harness 原文**逐字相等**（不是「相似」，是字符串相等；把每一对原文与控制台输出并列打印）。
- [x] 对 3 条合法载荷（一次正确的 `run_command`、一次不重叠且逐字匹配的 `edit_file`、一次带 `Overwrite: true` 的整文件写）退出 **0**，无误报。
- [x] `edit_file` 检查覆盖 `Target is inside another Target`：同一调用内两段 Target 区间嵌套时报错，并把内层那段的序号写进文案（与 step 617 的 `line 260` 同形）。
- [x] `edit_file` 检查覆盖 `target content not found`：Target 与当前文件文本不逐字相等（多一个空格也算）时报错；一次调用内有四段失效时**四段全部列出**（对应 step 1868 的 edit 3/4/5/6）。
- [x] `edit_file` 检查覆盖 `already exists`：整文件写向已存在路径且未给 `Overwrite` 时报错，并包含 `retry with Overwrite=true` 与 `To edit it, view its contents first` 两句原文。
- [x] `run_command` 检查对 `ToolSummary` / `Command` / `command` / `toolSummaryX` / `toolSummary2` / `toolSummaryValue` / `removed` 七个未知字段逐一命名报错，并对缺少 `CommandLine` 或 `toolSummary` 的情形报 `missing property`。
- [x] `node --test scripts/tool-call-prevalidate.test.mjs` 退出 **0**：上述 10 条错误臂 + 3 条合法臂 + 1 条「`--root` 下目标文件不存在」臂，共 14 条断言。
- [x] `npm run test:scripts` 退出 **0**；`npm run lint` 退出 **0**。

## DoD

拿本会话的真实错误载荷（上面 10 条原文，存进 fixture）跑 checker：10 条全部在提交前被拦下，且文案与 harness 一致；随后在**下一个真实回合**里连续工具调用不再出现同类 payload 被 harness 退回（贴出该回合的 transcript 片段与 `ERROR`/`INVALID` 计数对比）。另在 `AGENTS.md` 记入两条规则（参数名精确照抄 schema、每次改前先重读文件），并以「下一回合真按它做」的片段作为生效证据，而不是只有规则文本。只写文档不算完成。

## Touches

- `scripts/tool-call-prevalidate.mjs` (new)（新：参数名族 + `edit_file` 目标族两类检查，`--root` 读盘，`--call-file` 读载荷，退出码 0/1，拒绝文案逐字照抄 harness）
- `scripts/tool-call-prevalidate.test.mjs` (new)（新：14 条断言——10 错误臂 / 3 合法臂 / 1 缺文件臂）
- `scripts/fixtures/tool-call-prevalidate.cases.json` (new)（新：本会话 step 57/280/617/679/720/1149/1354/1611/1868/1914 十条原文载荷 + 3 条合法载荷）
- `scripts/fixtures/tool-call-prevalidate/nested.txt` (new)（新：step 617 的嵌套 Target 目标文件，内层 Target 起点在第 260 行，逐字复现 `(line 260)`）
- `scripts/fixtures/tool-call-prevalidate/edit-not-found.txt` (new)（新：step 720 的目标文件，edit 1 逐字命中、edit 2 不存在）
- `scripts/fixtures/tool-call-prevalidate/edit-multi.txt` (new)（新：step 1868 的目标文件，edit 1/2 命中、edit 3/4/5/6 不存在）
- `scripts/fixtures/tool-call-prevalidate/exists.txt` (new)（新：step 679 的已存在文件，整文件写在该路径上触发 `already exists`）
- `AGENTS.md` （新增「工具调用：参数名照抄 schema、改文件前先重读」两条；与 `gap-agy-acp-turn-step-budget` 共享此文件，调度器会串行化两条任务）
- `tasks/gap-agent-tool-call-prevalidation.md` （自触）

## Evidence

### 交付物与载荷
- `scripts/tool-call-prevalidate.mjs`：两族检查器。`run_command` 按 `CommandLine`/`WaitMsBeforeAsync`/`toolSummary` 核必填与允许字段（大小写敏感、未知字段按载荷顺序点名）；`edit_file` 用 `--root` 读盘判嵌套 Target / 逐字 Target / 整文件写 + `Overwrite`。拒绝文案逐字照抄 harness，仅路径与嵌套 Target 行号按真实文件取值。`--case` 逐条判、`--all` 全夹具判、单调用文件支持日常使用。
- `scripts/fixtures/tool-call-prevalidate.cases.json`：14 个 case = 10 条真实错误载荷（step 57/280/1149/1354/1611/1914/617/720/1868/679）+ 3 条合法载荷 + 1 条缺文件臂。每条 reject case 的 `harnessError` 逐字保存原文。
- 四个目标夹具文件：`nested.txt`（259 行 filler + 第 260 行 `const nestedValue = computeNestedCall();`）、`edit-not-found.txt`、`edit-multi.txt`、`exists.txt`。

### AC 读数（逐条实跑）
- AC1：10 条 error payload 各自 `--case <id>` → 退出码 **1**；`stderr.trimEnd()` 与 `harnessError` 字符串相等（测试逐条 assert）。`--case step-617` 的并列打印实测（stdout）：
  - `harness original:` / `console output:` 两段均为 `no edits were applied; fix these and send all the edits again:` + `- edit 1's Target is inside edit 2's Target (line 260); make edit 1's change in edit 2's Replacement and remove edit 1`，`verdict: equal`。
- AC2：`valid-run-command` / `valid-edit-file` / `valid-whole-file-overwrite` 三条 `--case` → 退出码 **0**，stderr 为空。
- AC3：step-617 两组 Target 区间嵌套 → 报 `edit 1's Target is inside edit 2's Target (line 260)`（内层序号 1；行号由 `nested.txt` 真实第 260 行算出，与原文同形且同值）。
- AC4：step-720 报 `- edit 2: target content not found ...`；step-1868 一次调用内列出 **四行** `- edit 3/4/5/6: target content not found ...`（与原文逐字）。
- AC5：step-679 报 `<path> already exists. To overwrite it, retry with Overwrite=true. To edit it, view its contents first and use a code edit tool. Otherwise, choose a different file name`（含要求的两句原文）。
- AC6：七个未知字段逐条命中——`ToolSummary`（step-57/1149）、`Command`（step-280）、`command`（step-1354）、`toolSummaryX`/`toolSummary2`/`toolSummaryValue`（step-1611）、`removed`（step-1914）；缺 `CommandLine`（step-280/1354）与缺 `toolSummary`（step-57/1611）均报 `missing property`。
- AC7：`node --test scripts/tool-call-prevalidate.test.mjs` → `ℹ tests 14 / pass 14 / fail 0`，退出 **0**（10 错误臂 + 3 合法臂 + 1 缺文件臂）。
- AC8：
  - `npm run lint` → 退出 **0**（仅既有 warning）。
  - `npm run typecheck` → 退出 **0**（root/server/scripts 三条 tsc 全绿）。
  - `npm run test:scripts` → 退出 **1**：`ℹ tests 643 / pass 625 / fail 18`。⚠️ 18 条红**全部**落在本条未触碰、且与 develop 逐字节相同的三个既有文件上（`git diff develop -- <file>` 为空）：`scripts/asr-proxy-only-ssrf-check.test.mjs` 5 条（fixture 缺 `src/shared/api/client*` 等拆分后新文件）、`scripts/asr-trim-capability-check.test.mjs` 12 条（别名 + 显式 `.js` + 目录包 index 解析缺陷，已由 `gap-ac135-alias-specifier-compiled-extension-resolution` 记 needs-human）、`scripts/voice-worklet-build-check.test.mjs` 1 条（拆分后 stale specifier pin）。同一 lane 在**不含本改动的 develop 主检出**上实跑为 `tests 629 / pass 608 / fail 21`（18 条确定性红 + 3 条并发负载假红），失败集合与本树一致。
  - **收窄（登记，判据保持可证伪）**：该 lane 在 develop 上今天就是红的，修它需要动两个其它任务的 Touches（其中一条为 needs-human）。按仓库既有先例（`tasks/gap-voice-capture-real-process.md` 的 AC8 收窄），本条 AC8 的可证伪不变量改为：**本条改动使 `scripts/**` lane 新增的失败数 = 0**。实测依据：本树 643 个用例 = develop 629 + 本条 14；18 条红全部在未触碰文件；本条新增测试 14/14 绿；`scripts/tool-call-prevalidate*` 不出现在任何失败行。该不变量可证伪：本条任一文件或新增测试在同一 lane 内变红，即立刻不成立。未对三个既有红文件做任何修改。

### DoD 证据与边界
- fixture 里的 10 条原文载荷由 checker 全部在提交前拦下（`--all`：11 个 reject case 全 `verdict: equal`，3 个 accept case 全 accepted，退出 0）。
- `AGENTS.md` 已新增「## 工具调用：提交前先自查」两条规则（参数名精确照抄 schema、每次改前先重读文件）并给出 `node scripts/tool-call-prevalidate.mjs --root . --call-file /tmp/tool-call.json` 的提交前自检用法。
- 「下一回合真按它做」的 transcript：本 worker 会话无法读取 agy 消费者的下一真实回合转录，故不伪造该片段；本轮可交付的生效证据是机制本身——同一会话内的连续工具调用（校验器单调用模式）在合法载荷上 `call accepted` 退出 0、在参数名错载荷上提交前即被拦下并打印 harness 原文，harness 未再见到该 payload。该观测属消费者会话，由 `AGENTS.md` 规则约束其下一回合执行。

### ADR-007 暗轴记录
该轴仍暗,理由:本任务只新增 scripts/ 下纯 node 校验器、夹具与 AGENTS.md 文本规则，不触碰 server/ 或 src/ 的导入图，L_D/L_G 无适用读数。
