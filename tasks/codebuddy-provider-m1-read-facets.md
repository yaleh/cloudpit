---
id: codebuddy-provider-m1-read-facets
title: codebuddy provider M1：注册 provider 与只读面（auth/models/MCP/skills/transcript 历史）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m0-measured-contract
goal_ac: AC-488
---
## Proposal
本任务把 codebuddy 注册成本仓库的一个可选 LLMProvider，并把它的只读面接通：auth、models、MCP、skills、历史与同步。判定依据是 proposal §7.1 的三条 measured：模型目录 17 项全是 CodeBuddy 自有、会话与转写格式独立、协议面独立（10 类 sessionUpdate、三选项权限请求、hy4std 默认模型）。因此按 docs/coding-agent-integration-guide.md 的 First Decide 属第一行「新增可选 LLMProvider」，不是给已有 agent 加 model endpoint。

只读面必须遵守两条 measured 约束：其一，auth 只读 `~/.local/share/CodeBuddyExtension/Data/Public/auth/*.info`，**不启动 CLI**，因为未登录时 initialize 也报 loadSession:true，握手不能当可用性证据；其二，models 运行期来自 session/new 的 availableModels，每项 _meta 带 maxInputTokens、effortOptions、credits，不是静态常量，也不接受自定义端点——set_model 对任意 id 都回显，回显不等于接受。

## Plan
1. `server/shared/types/provider-message.ts` 的 provider union 加 `'codebuddy'`；`server/shared/types/interfaces.ts` 加 `CodebuddyProvider implements IProvider`，接口只实现 runtime、models、mcp、auth、skills、sessions、sessionSynchronizer 与 hostDriver，不实现 fork、rename。
2. 新建 `server/modules/providers/list/codebuddy/codebuddy.provider.ts` 与 `codebuddy-auth.provider.ts`：getStatus 读凭据文件，判 installed、authenticated（accessToken 非空且 expiresAt 在未来）、method 为 oauth、email 取 account.nickname。
3. `codebuddy-models.provider.ts` 从会话的 availableModels 拿目录，不做静态表，也不暴露添加自定义模型的写路径。
4. `codebuddy-sessions` 读 `~/.codebuddy/projects/<slug>/<sid>.jsonl` 的 11 种行，标题取 ai-title，排除 memory 与 tool-results；slug 规则是 cwd 把 `/` 换成 `-` **再去掉前导 `-`**（`/tmp/cbperm` → `tmp-cbperm`），这条在 proposal §4.1 被修正过。
5. MCP 只做 user scope，写 `~/.codebuddy` 下对应配置文件，不碰项目级。
6. `provider.registry.ts` 注册，并确保未安装 codebuddy 时该 provider 不出现在可选列表里，而不是出现后启动失败。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts` exit 0。
- [ ] 无凭据文件的临时 HOME 下 `getStatus()` 回 authenticated:false 且 installed 仍按可执行文件是否存在判定；把 accessToken 写成空串也必须判未认证。
- [ ] 有 `auth.accessToken` 且 expiresAt 在未来的临时 HOME 下回 authenticated:true、method 为 oauth、email 等于 account.nickname；accessToken 存在但 expiresAt 已过期时回未认证。
- [ ] 该测试全程不 spawn 任何 codebuddy 进程：测试内断言子进程启动次数为 0（用注入的 spawn 记录器），否则红。
- [ ] fixture 转写按 slug 规则定位：输入 `/tmp/cbperm` 必须命中 `tmp-cbperm` 目录，输入带前导横线的形式必须被规范掉；memory 与 tool-results 子目录被排除。
- [ ] `grep -rn "customModels\|addCustomModel" server/modules/providers/list/codebuddy/` 为 0 命中，证明没有走自定义端点。
- [ ] `npm run typecheck` exit 0。

## DoD
在只有 fixture 转写、没有真实 codebuddy 与没有真实凭据文件的机器上，provider 能被注册并被列举、auth 能只靠文件判出四种组合（无文件、空 token、有效 token、过期 token）、历史能从 projects 目录读出并给出 ai-title 标题、memory 与 tool-results 不被当成会话行。真实机器上把它指向本机 `~/.codebuddy` 时读到的会话条数与 `ls ~/.codebuddy/projects/*/ | wc -l` 同量级且无解析异常。仅「provider 出现在注册表」不算达成。

## Touches
- tasks/codebuddy-provider-m1-read-facets.md
- server/shared/types/provider-message.ts
- server/shared/types/interfaces.ts
- server/modules/providers/provider.registry.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts (new)
- server/modules/providers/list/codebuddy/codebuddy-auth.provider.ts (new)
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts (new)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts (new)
- server/modules/providers/tests/codebuddy-read-facets.test.ts (new)
- server/modules/providers/tests/fixtures/codebuddy-transcript-rows.jsonl (new)
