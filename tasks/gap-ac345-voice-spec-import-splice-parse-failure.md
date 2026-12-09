---
id: gap-ac345-voice-spec-import-splice-parse-failure
title: "AC-345 判据红：AC-323 机械改动把 publishVoiceUpstreamEndpoint import 拼进既有 import
  块，Playwright 解析失败（Total: 0 tests）——恢复 7 个 voice spec 的 import 并复跑八用例"
status: todo
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-345
---
## Proposal

**判据现状（2026-12-09 直测，不是台账尾巴）**：AC-345 的判据命令

```
f=e2e/voice-realtime-intent-control.spec.ts
[ -f "$f" ] || { echo &quot;缺判据文件：$f&quot; &gt;&amp;2; exit 1; }
DASHSCOPE_API_KEY= npx playwright test &quot;$f&quot;
```

退出 1，而且不是产品读数红——Playwright 在加载阶段就报

```
SyntaxError: e2e/voice-realtime-intent-control.spec.ts: Unexpected keyword 'import'. (55:0)
...
Error: No tests found. ... Total: 0 tests in 0 files
```

八条用例一条都没跑。AC 记录 `2026-12-09T04:06:26.722Z` 的 evidence 也是同一条解析栈（`acceptance failed (exit 1)`）。

**归因（确定性，与负载无关）**：`1484a9eba`（AC-323，2026-12-09 08:37 +0800，"bind-first voice upstream endpoint, published after listening"）在多个 spec 里插入 `import { publishVoiceUpstreamEndpoint } ...` 时，把新 import 语句插在了文件里第一条匹配 `^import {` 的行之后——那是既有**多行** import 块的开括号行，于是文件变成

```
import {
import { publishVoiceUpstreamEndpoint } from './support/voice-upstream-endpoint';
  captionCompleted,
  ...
} from './voiceRealtimeScriptedUpstream';
```

不可解析。同一机械编辑命中 7 个 spec（共同点：改前最后一条 import 是**多行块**）：
`e2e/voice-realtime-intent-control.spec.ts:55`、`e2e/live-voice-stream-representation.spec.ts:46`、
`e2e/voice-output-e2e-harness.spec.ts:88`、`e2e/voice-realtime-continuous-experience.spec.ts:90`、
`e2e/voice-realtime-double-drop.spec.ts:54`、`e2e/voice-realtime-scripted-scenarios.spec.ts:35`、
`e2e/voice-realtime-segmented-replay-20261012.spec.ts:63`。该 commit 另外改的 6 个 spec（capture-ready-status、composer-embedded、live-session-send、silence-tail-suppression、turn-unanswered、upload-fixture）最后一条 import 是单行，故没有被打坏——这一差别本身证明归因就是「插在多行块首行之后」。

**为什么此前的修复没有兜住**：此前 10 个 `goal_ac: AC-345` 任务全部 done，修的是六条用例的读数（合并卡、跨度守卫、首帧、预算、run ceiling…），没有一个拥有本文件 import 语句的编辑权；AC-323 是兄弟机制（上游 endpoint 的 bind-first 发布方式），它重写了同一文件的 import 区，与六条用例断言无关。更关键的是 `scripts/test.sh` 不派发 Playwright（本文件头注释即写明），所以 suite 门看不见一个不可解析的 e2e spec——只有 AC-345 自己的浏览器判据会红，上一次绿停在 `1484a9eba` 之前。

<!-- dedup-ref --> 同族已 done 任务（均不是本任务的前置）：`gap-ac345-intent-control-spec-first-frame-before-listening`、`gap-ac345-client-root-serves-live-checkout-hmr`、`gap-ac345-correction-span-guard-folds-unclaimed-phrase`、`gap-ac345-gate-deadline-below-criterion-wallclock`、`gap-ac345-interleave-extra-silent-queue-push`、`gap-ac345-omission-fill-race-and-loaded-criterion-budget`、`gap-ac345-pending-card-absent-hold-not-engaged`、`gap-ac345-run-ceiling-crossed-under-fanin-suite-load`、`gap-live-voice-intent-control-browser-e2e`。都完成于 `1484a9eba` 之前或与 import 区无关。

**修法（只改 e2e 测试的 import 结构，不改产品代码、不改任何用例断言）**：把这行 import 移出多行块，成为紧邻该块的独立语句；7 个文件同一处理（`publishVoiceUpstreamEndpoint` / `readVoiceUpstreamHost` 均保持原导入名）。保留 AC-323 的 bind-first 语义（`startScriptedUpstream(0)` + `upstream.port()` + `publishVoiceUpstreamEndpoint(...)`）一字不动。

**残余（不在本任务范围）**：`scripts/test.sh` 不派发 Playwright，所以「e2e 文件不可解析」只能被各 AC 的浏览器判据发现；若要在 suite 级设防，需要一个独立的 parse-guard 任务，不与本修复混做。

## AC

- [ ] AC1（判据直测）：`cd /data/home/yale/work/claudecodeui && f=e2e/voice-realtime-intent-control.spec.ts; [ -f &quot;$f&quot; ] || { echo &quot;缺判据文件：$f&quot; &gt;&amp;2; exit 1; }; DASHSCOPE_API_KEY= npx playwright test &quot;$f&quot;` 退出 0，输出含 `8 passed`，不含 `Unexpected keyword 'import'`，wall clock < 420000 ms（AC-345 记录声明的 timeoutMs）。
- [ ] AC2（七个文件可加载）：`DASHSCOPE_API_KEY= npx playwright test e2e/live-voice-stream-representation.spec.ts e2e/voice-output-e2e-harness.spec.ts e2e/voice-realtime-continuous-experience.spec.ts e2e/voice-realtime-double-drop.spec.ts e2e/voice-realtime-intent-control.spec.ts e2e/voice-realtime-scripted-scenarios.spec.ts e2e/voice-realtime-segmented-replay-20261012.spec.ts --list` 退出 0，输出无 `SyntaxError` / `Unexpected keyword`，`Total:` 行的 `in 7 files` 且 tests 计数 > 0。
- [ ] AC3（只动 import 结构）：`git diff --name-only develop...HEAD | sort` 只含上述 7 个 spec 与 `tasks/gap-ac345-voice-spec-import-splice-parse-failure.md`；`git diff --numstat develop...HEAD -- e2e/*.spec.ts` 每个文件 changed lines ≤ 3；`git diff develop...HEAD -- e2e/*.spec.ts | grep -E '^\+[^+].*(test\.skip|test\.fail|fixme)'` 输出 0 行。
- [ ] AC4（不是单次抖动）：同一 AC-345 判据连续运行两次都退出 0，且各输出 `8 passed`。
- [ ] AC5（零云读数保留）：两次运行的输出都含 `cloud.dialed=1 cloud.strayHosts=[] cloud.webSockets=[]`（用例 1 既有的零云断言在 `DASHSCOPE_API_KEY=` 置空下通过）。

## DoD

在真实浏览器 + 真实 app server + 脚本化上游上，`DASHSCOPE_API_KEY=` 的 AC-345 单文件判据连续两次退出 0，八条用例逐条通过（不是 `Total: 0 tests`）；七个被 `1484a9eba` 打坏的 voice spec 都能被 Playwright 加载；diff 只有 import 语句位置，六条用例的断言、预算、bind-first 语义一字未动。任务 `## Notes` 抄录两次运行的 `8 passed` 行、wall clock 与 `cloud.dialed=...` 读数。

## Touches

- e2e/voice-realtime-intent-control.spec.ts
- e2e/live-voice-stream-representation.spec.ts
- e2e/voice-output-e2e-harness.spec.ts
- e2e/voice-realtime-continuous-experience.spec.ts
- e2e/voice-realtime-double-drop.spec.ts
- e2e/voice-realtime-scripted-scenarios.spec.ts
- e2e/voice-realtime-segmented-replay-20261012.spec.ts
- tasks/gap-ac345-voice-spec-import-splice-parse-failure.md