# 跨 provider 会话的「复制地址」：统一产品语义与实现路径

- 状态：**设计已裁定，待任务落地**（原始取证保留；2026-12-12 更新统一 UI/后端契约与 CodeBuddy 读数）
- 日期：2026-12-09；最近更新：2026-12-12
- 关联：`docs/proposals/claude-resident-sessions.md`（§12 身份与寻址、§15.2 会话菜单）、`docs/proposals/multi-agent-collaboration-comparison-2026-12.md`（§2.1 实测、§5 无法作数）、`docs/proposals/agy-provider-integration.md`
- 取证方式：静态读码 + 本机数据库/文件系统只读读数；agy 独立会话投递与 CodeBuddy Agent Teams 忙/闲投递另有真实运行时读数。Codex 对 App 托管会话的真实跨会话投递仍由落地任务验收，不能用 resume 代替。

> 术语沿用 `claude-session-activity-dock.md` 的分级：**实测**＝真的运行了命令并读到输出；**读二进制**＝只读提取字符串/结构；**推断**＝由结构推出，未验证；**无法作数**＝没取到读数，不能当证据用。

---

## 0. 直接回答

裁定后的产品语义只有一个：**“地址”是另一个执行上下文可以实际投递消息的目标，不是 app session ID，也不是只能 resume/load 的 provider native ID。**

据此统一为：

1. 顶部 resident popup 与侧栏菜单都叫 **「复制地址」**，并复制后端返回的同一个 address object 的 display/copy value。
2. 普通菜单删除 `Provider session ID` 项；app ID、provider native ID、live peer name 等完整列表只在诊断面板中保留，并标明 kind/source/scope。
3. 后端返回统一地址对象；没有经过真实投递验证的 provider 返回 unavailable，而不是用 native ID 填空。
4. `peerName` 保持 Claude live-process identity；provider 中立层在它之上建模，不扩宽旧字段含义。
5. CodeBuddy native ID 只支持 load/resume；它的真实 queue/wake 只存在于 Agent Teams 的 `teamName/memberName` scope，不能拿 native ID 冒充地址。

---

## 1. 现状读数：App 里有两个曾被混称为「地址」的身份

| | 字段 | 存在哪 | 谁写 | 何时有值 | 语义 |
|---|---|---|---|---|---|
| **活地址** | `binding.peerName` | 宿主绑定的内存态 → `GET /api/session-hosts` | 只有 Claude：`sink.identity(...)` | 仅当该进程活着且注册表读回成功 | 「这个**进程**现在答这个名字」 |
| **原生会话 id** | `sessions.provider_session_id` | 会话行（SQLite） | `ChatSessionWriter.setSessionId` → `session-binding.service` | 进程第一次声明自己的 id 之后 | 「这个**对话**能被 provider resume」 |

两条路的投影都到客户端，但去的地方不同：

- `peerName`：`session-host-manager.service.ts:956` `recordIdentity` → `session-hosts.routes.ts:639` → `src/shared/types/sessionHosts.ts:38`。
- `provider_session_id`：`provider.routes.ts:987` `GET /sessions/:sessionId/provider-id` → `src/modules/sidebar/hooks/useProviderSessionIdCopy.ts`。

### 1.1 面板那一格今天对 Codex/agy 是空的，而且是两处独立的原因

`src/modules/chat/transcript/ResidentStatusBar.tsx:117`：

```ts
const address = binding?.peerName ?? '';
```

- **原因一**：`sink.identity` 的唯一 caller 是 Claude（`claude-host-driver.provider.ts:1474` → `claude-resident-lifecycle-outcome-handlers.ts:763`）。Codex 与 agy 的 host driver 全文没有 `identity(` 调用（实测 grep）。所以 `peerName` 对它们恒为 `null`，`[data-resident-copy]` 恒 `disabled`。
- **原因二**：即便改用 `binding.providerSessionId` 也拿不到——`providerSessionId` 只在**每轮**宿主的 observing writer 代理里被赋值（`session-host-manager.service.ts:1262`），而 `createBinding`（`:1228`）一律从 `null` 起。常驻绑定没有第二个赋值点（实测 grep 全仓只有这两处）。所以**任何 resident 绑定在 REST 视图里 `providerSessionId` 都是 `null`**，Claude 也一样。

第二点是这一节里最容易被误判的事实：面板拿不到 id **不是** provider 能力问题，而是 manager 没有把会话行上的 id 种进绑定。

### 1.2 侧栏那一项今天复制的，对 Codex/agy 已经是真 id

`useProviderSessionIdCopy` 打开菜单时请求 `/provider-id`，拿到 `provider_session_id` 复制。对 Codex 它是 thread id（`codex-host-driver.provider.ts:240` 的 `session_created` 载荷逐字同一个值），对 agy 它是 conversation id（`agy-host-driver.provider.ts:727`）。**所以「能复制到一个真正的原生 id」这件事今天已经成立**，缺的只是：

- 标签说成 `Copy Codex session ID`，用户无法知道它能不能被别的 agent 用；
- 没有任何判据区分「provider 声明过的真 id」与「App 自己写进这一列的 id」。

---

## 2. 四个 provider 的身份与投递原语到底是什么

### 2.1 Claude：读回来的进程注册名（唯一真正的活地址）

读法是被明确定义的，不是算出来的（`claude-resident-sessions.md:419`「地址是读来的，不是算出来的」）：读 `<CLAUDE_CONFIG_DIR>/sessions/<pid>.json` 的 `name`，并用该记录的 `sessionId` 与 `messagingSocketPath` 交叉校验以拒绝 pid 复用；预算内没读到就报 `null`，不猜。同一个 host 生命周期内可以重读（标题采纳后注册名会变），`recordIdentity` 是覆盖写。

**这是唯一一个「进程自己声明、可以被另一个会话立刻投递」的地址。** 它也是**进程**属性：per-run 宿主显式写 `peerName: null`，注释逐字「A per-run host has no address: its process lives for one turn」(`session-host-manager.service.ts:1382`)。

### 2.2 Codex：thread id（同一对象的三重确认），加一个几乎没人用的名字空间

thread id 同时是：app-server 的线程 id、`~/.codex/sessions/**/rollout-…-<id>.jsonl` 的文件名后缀、`~/.cloudcli/codex-resident-transcripts/<id>.jsonl` 的镜像名。三重同一对象，所以它不是一个 App 内部编号。

Codex CLI 自己确实把 thread 当可寻址对象：

- `codex resume <SESSION_ID|NAME>`（实测 `--help`：`Session id (UUID) or session name`）
- `codex queue --thread <THREAD> --message <TEXT>`（实测 `--help`：`Session UUID or exact session name`）——这是 Codex 侧最接近 agy `send_message` 的原语
- `codex agents`：`Browse all agent sessions on the shared local app-server daemon`
- `codex remote-control`、`codex exec-server`

名字空间存在但基本是空的（实测）：`~/.codex/state_5.sqlite` 的 `threads` 表 565 行，`name` 非空 **18** 行（`title` 556 行）；`~/.codex/session_index.jsonl` 每行带 `thread_name`。所以「按名字寻址」在 Codex 上今天等同于「按 UUID 寻址」。

**未取到的读数**：第二个 Codex 进程能否 `queue --thread` 到本 App 常驻 app-server 正在跑的活线程。App 每个 host 起自己的 app-server 连接（`codex-host-driver.provider.ts:815` 的 `onNotification` 是 host 级），跨进程同线程寻址属于 §5 那类**无法作数**。

### 2.3 agy：conversation id（brain 目录名），且点对点寻址已实测

conversation id 就是 `~/.gemini/antigravity-cli/brain/<id>/` 的目录名；`agy --conversation <ID>` / `-r` 可 resume（实测 `--help`），`agy conversations list` 可枚举。

本机 45 行 agy 会话的 id 与磁盘对象的对应（实测）：

| 分桶 | 行数 | 含义 |
|---|---|---|
| `provider_session_id == session_id` 且 brain 目录存在 | **33** | App 把 conversation id 用作 app 会话 id（导入/同步路径如此，`agy-session-synchronizer.provider.ts:125` 直接 `createSession(conversationId, …)`） |
| 不等且 brain 目录存在 | **10** | App 先有 uuid，agy `session/new` 声明了另一个 id（`agy-host-driver.provider.ts:727`） |
| 相等但目录不存在 | **2** | 占位行：`jsonl_path` 为空，从未真正跑过 |
| 不等且目录不存在 | **0** | — |

也就是说：**对 agy，「等于 app id」不等于「回填的假 id」**——它常常是真正的 conversation id。判据只能是 provider provenance/磁盘对象/真实投递证据，不能是字符串比较；但磁盘存在仍只证明 native identity，不能单独证明可投递。

### 2.4 CodeBuddy：native session ID 与 team member address 是两种对象

真实 CodeBuddy 2.190.0 读数把两者分得很清楚：第二个 ACP PID 可以 `session/load`/`session/resume` 同一 native ID；但普通 ACP 没有 queue RPC，忙时第二条 `session/prompt` 不进入下一轮，空闲 6 秒也没有自发 frame。因此 native ID 是恢复键，不是消息地址。

开启 Agent Teams 后，`SendMessage` 可以按同一 team 的成员名投递。真实实验中，busy message 在 receiver 当前 turn 完成后才出现；receiver 进入 `activity: idle` 后，第二条 message 使其切到 `starting/working` 并产生新 task ID。这个地址的正确 scope 是 `teamName/memberName`，生命周期随 team，不适用于任意顶层 CodeBuddy 会话。Cloudpit 当前默认关闭该实验能力，因为尚未消费 teammate 事件与 wake turn。

---

## 3. 能作数与不能作数

### 3.1 作数

- **agy 裸 conversation id 可点对点投递**（`multi-agent-collaboration-comparison-2026-12.md` §2.1，2026-12-09 实测，双向）：`send_message{Recipient}` 直接填裸 id，不需要 swarm、不需要父子、不需要 `@children`；接收侧落成一条入站步。
- **Codex thread id 跨 app-server 进程可 resume**（capabilities 的 E1/E6 注释）。这只证明恢复；能力表若因此写 `addressable: true`，必须在统一地址任务中纠正或重定义。
- **Claude 的地址是读回来的**，且 `null` 不猜。
- **CodeBuddy team member 可忙时排队、空闲唤醒**（2026-12-12 真实 2.190.0），但它是 team-scoped name，不是 native session ID。

### 3.2 无法作数（不得写成结论）

| 问题 | 状态 |
|---|---|
| agy 消息投到**本 App 托管的 ACP 进程**，App 能不能看见 | **无法作数，且有反向线索**：`agy-host-driver.provider.ts:511` `const active = this.activeTurns.get(...)`; `:512` `if (!active?.writer) { return; }` —— 没有活跃 writer 的 `session/update` 被**丢弃**。空闲会话收到入站消息，恰是「没有 writer」的情形 |
| Codex 同一活线程能否被另一个 runtime 追加一轮 | **无法作数**（§5-2/5-6 同类） |
| Codex/agy 的名字（非 UUID）能否被 `send_message` / `queue --thread` 接受 | **无法作数**；Codex 的 `name` 非空仅 18/565 |
| 四个 provider 的地址语义是否等价 | **不等价**，且 §2 已给出结构差异；统一对象必须保留 kind/scope/lifetime，不能假设等价 |

### 3.3 实测的数据面覆盖（决定「复制出来是不是空」）

本机 `~/.cloudpit/auth.db`（只读）8425 行会话，`provider_session_id IS NULL` **0** 行。但「非空」不等于「真」：

- Codex per-run 452 行：452 行的 id 都能在 `~/.codex/sessions/**` 里找到 rollout（448 行与 app id 相同）。
- Codex resident 57 行：53 行有 rollout，39 行有 resident 镜像，`both` 39，**4 行两者皆无**——其中 3 行是 2026-10-30 的旧行，1 行是夹具 `codex-resident-injection`（`session_id` 就是这串字，不是 UUID）。所以「非 UUID」这一条在本仓是**能被观测到**的异常形态。
- agy 见 §2.3 表。

---

## 4. 已裁定的统一契约

### 4.1 后端返回 address object，不让前端猜

后端为每个会话解析一个 provider-neutral object；字段名可在实现任务中收敛，但语义至少包含：

```ts
type SessionAddress = {
  available: boolean;
  value: string | null;
  display: string | null;
  kind: 'claude-peer' | 'codex-thread' | 'agy-conversation' | 'codebuddy-team-member' | null;
  scope: 'process' | 'conversation' | 'team' | null;
  source: 'provider-live' | 'provider-native' | null;
  measured: boolean;
  unavailableReason?: string;
};
```

`kind` 不是一份永远封闭的枚举示例；真正不可放宽的是 `available`：只有真实跨执行上下文投递通过时才为 true。`session/load`、`resume`、磁盘对象存在和字符串非空都不能单独把它翻成 true。

完整身份列表另由 diagnostics 返回，至少列 app session ID、provider native ID、live peer name、host/binding ID，以及每项的来源和用途。diagnostics 可以复制这些值，但不得把它们都叫 address。

### 4.2 两个普通入口统一成一个动作

- resident popup panel 与 sidebar menu 都显示 **Copy address / 复制地址**。
- 两处读取同一个 address object，复制同一个 `value`，共用 loading/success/error/unavailable 状态。
- 普通菜单删除 `Provider session ID`；native ID 不再作为第二个相似动作与地址并列。
- address unavailable 时不回退复制 native ID。可以禁用并给出简短原因；诊断入口仍能找到完整 ID。

### 4.3 provider 适配规则

- **Claude**：继续读取并校验 live `peerName`；它是 process-scoped address，失活后不可继续发布。
- **agy**：conversation ID 已有独立会话点对点实测，但 Cloudpit resident 空闲入站仍需端到端证明；证明前 App surface 返回 unavailable。
- **Codex**：必须通过真实 `session_send`/native queue 投到 App 托管目标并由目标消费；resume 读数不算。落地任务把这一条列为硬 AC。
- **CodeBuddy**：普通 native ID 返回 unavailable。只有 Cloudpit 正式接入 Agent Teams 生命周期后，才可另发 `teamName/memberName` 的 team-scoped address；不得把这一 scoped 能力投影成顶层 session address。

---

## 5. 不要做的五件事

1. **不要给 Codex/agy/CodeBuddy 的绑定伪造 `peerName`**。旧字段仍表示「这个 live process 此刻答这个名字」。
2. **不要用 `provider_session_id` 非空当「有地址」**。8425 行 0 空，但其中有迁移回填、占位行、旧夹具；CodeBuddy 又证明 native ID 可恢复而不可投递。
3. **不要用「等于 app id」判真伪**。对 agy 它是常见且正确的形态（33/45）。
4. **不要让顶部与侧栏各自解析地址**。两个入口一旦读取不同字段，就会再次产生「同名按钮复制不同对象」。
5. **不要复用 `addressable` 而不重定义**。它成为 UI/API gate 时必须只表示可投递，并随 provider 写下 scope、版本、测量日期和负臂。

---

## 6. 落地顺序与验收

该方案已裁定，无需再决定“地址还是 resume ID”：普通入口只复制地址，IDs 进 diagnostics。

建议顺序：

1. 定义统一 address/diagnostic identity types 与后端 resolver；先写 Claude 正臂和 resume-only 负臂。
2. 让顶部与侧栏消费同一个对象，删除普通 `Provider session ID` 菜单项。
3. 补 Codex 真实投递闭环；只有 target 实际消费才把其地址置为 available。
4. 补 agy 的 App-hosted idle inbound 闭环，不能只引用裸 CLI 双向实验。
5. CodeBuddy 保持普通 session address unavailable；Agent Teams 走独立接入任务，不阻塞统一 UI。
6. diagnostics 展示完整 ID 列表，并验证它不会改变普通 copy action。

UI Definition of Done 需同时包含真实 MCP 浏览器操作截图与可用场景运行器报告。协议 Definition of Done 至少包含：第二执行上下文投递、busy ordering、idle wake 或明确不支持、错误 target、进程重启/地址失效，以及“native resume ID 不会被误发布”的负臂。
