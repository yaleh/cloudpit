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

- [ ] `node scripts/tool-call-prevalidate.mjs --root . --call-file scripts/fixtures/tool-call-prevalidate.cases.json --case <id>` 对上面 10 条真实错误载荷逐条退出 **1**，且标准错误里的拒绝理由与 harness 原文**逐字相等**（不是「相似」，是字符串相等；把每一对原文与控制台输出并列打印）。
- [ ] 对 3 条合法载荷（一次正确的 `run_command`、一次不重叠且逐字匹配的 `edit_file`、一次带 `Overwrite: true` 的整文件写）退出 **0**，无误报。
- [ ] `edit_file` 检查覆盖 `Target is inside another Target`：同一调用内两段 Target 区间嵌套时报错，并把内层那段的序号写进文案（与 step 617 的 `line 260` 同形）。
- [ ] `edit_file` 检查覆盖 `target content not found`：Target 与当前文件文本不逐字相等（多一个空格也算）时报错；一次调用内有四段失效时**四段全部列出**（对应 step 1868 的 edit 3/4/5/6）。
- [ ] `edit_file` 检查覆盖 `already exists`：整文件写向已存在路径且未给 `Overwrite` 时报错，并包含 `retry with Overwrite=true` 与 `To edit it, view its contents first` 两句原文。
- [ ] `run_command` 检查对 `ToolSummary` / `Command` / `command` / `toolSummaryX` / `toolSummary2` / `toolSummaryValue` / `removed` 七个未知字段逐一命名报错，并对缺少 `CommandLine` 或 `toolSummary` 的情形报 `missing property`。
- [ ] `node --test scripts/tool-call-prevalidate.test.mjs` 退出 **0**：上述 10 条错误臂 + 3 条合法臂 + 1 条「`--root` 下目标文件不存在」臂，共 14 条断言。
- [ ] `npm run test:scripts` 退出 **0**；`npm run lint` 退出 **0**。

## DoD

拿本会话的真实错误载荷（上面 10 条原文，存进 fixture）跑 checker：10 条全部在提交前被拦下，且文案与 harness 一致；随后在**下一个真实回合**里连续工具调用不再出现同类 payload 被 harness 退回（贴出该回合的 transcript 片段与 `ERROR`/`INVALID` 计数对比）。另在 `AGENTS.md` 记入两条规则（参数名精确照抄 schema、每次改前先重读文件），并以「下一回合真按它做」的片段作为生效证据，而不是只有规则文本。只写文档不算完成。

## Touches

- `scripts/tool-call-prevalidate.mjs` (new)（新：参数名族 + `edit_file` 目标族两类检查，`--root` 读盘，`--call-file` 读载荷，退出码 0/1，拒绝文案逐字照抄 harness）
- `scripts/tool-call-prevalidate.test.mjs` (new)（新：14 条断言——10 错误臂 / 3 合法臂 / 1 缺文件臂）
- `scripts/fixtures/tool-call-prevalidate.cases.json` (new)（新：本会话 step 57/280/617/679/720/1149/1354/1611/1868/1914 十条原文载荷 + 3 条合法载荷）
- `AGENTS.md` （新增「工具调用：参数名照抄 schema、改文件前先重读」两条；与 `gap-agy-acp-turn-step-budget` 共享此文件，调度器会串行化两条任务）
- `tasks/gap-agent-tool-call-prevalidation.md` （自触）