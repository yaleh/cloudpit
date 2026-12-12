# Codex / agy 会话的「复制地址」：今天的事实与正确的实现路径

- 状态：proposal（取证 + 设计；不含代码改动）
- 日期：2026-12-09
- 关联：`docs/proposals/claude-resident-sessions.md`（§12 身份与寻址、§15.2 会话菜单）、`docs/proposals/multi-agent-collaboration-comparison-2026-12.md`（§2.1 实测、§5 无法作数）、`docs/proposals/agy-provider-integration.md`
- 取证方式：静态读码 + 本机数据库/文件系统只读读数。**没有**让第二个 runtime 真的向 App 托管的 Codex/agy 会话投递过消息，也没有改任何产品代码。

> 术语沿用 `claude-session-activity-dock.md` 的分级：**实测**＝真的运行了命令并读到输出；**读二进制**＝只读提取字符串/结构；**推断**＝由结构推出，未验证；**无法作数**＝没取到读数，不能当证据用。

---

## 0. 直接回答

**Codex / agy 今天没有「可立即投递的地址」；它们有的是「可 resume 的原生会话 id」。这两件事在 Claude 上恰好重合（Claude 的 `peerName` 是进程注册名），在 Codex / agy 上不重合。**

因此正确的实现不是「给 Codex/agy 也填一个 `peerName`」，而是三件分开的事：

1. **措辞**：侧栏那一项今天已是 `provider_session_id`，对 Codex 它叫 *thread id*、对 agy 叫 *conversation id*，**不是** Claude 语义下的 address。名字必须按 provider 说清是什么。
2. **出处判别**：`/sessions/:id/provider-id` 今天只回答「字符串非空」，不回答「这是 provider 自己声明的，还是 App 自己的 id / 迁移回填的」。复制地址的可用性必须由后者决定。
3. **活地址仍然只有 Claude**：常驻面板里那一格地址对 Codex/agy 是空的，这是**对的**，不是 bug——它是 `peerName`，只有 Claude 的 driver 写过 `sink.identity`。要让它显示，得先取到入站读数，而不是先改 UI。

---

## 1. 现状读数：App 里有两个不同的「地址」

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

## 2. 三个 provider 的「地址」到底是什么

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

也就是说：**对 agy，「等于 app id」不等于「回填的假 id」**——它常常是真正的 conversation id。判据只能是「磁盘上有这个对象」，不能是字符串比较。这一点直接决定了 §4 档 B 的判据，也否掉了「用 id 是否等于 session_id 判真伪」的朴素做法。

---

## 3. 能作数与不能作数

### 3.1 作数

- **agy 裸 conversation id 可点对点投递**（`multi-agent-collaboration-comparison-2026-12.md` §2.1，2026-12-09 实测，双向）：`send_message{Recipient}` 直接填裸 id，不需要 swarm、不需要父子、不需要 `@children`；接收侧落成一条入站步。这是三家之中**唯一**一条「按 id 投递」的运行时读数。
- **Codex thread id 跨 app-server 进程可 resume**（capabilities 的 E1/E6 注释；能力表 `addressable: true`）。
- **Claude 的地址是读回来的**，且 `null` 不猜。

### 3.2 无法作数（不得写成结论）

| 问题 | 状态 |
|---|---|
| agy 消息投到**本 App 托管的 ACP 进程**，App 能不能看见 | **无法作数，且有反向线索**：`agy-host-driver.provider.ts:511` `const active = this.activeTurns.get(...)`; `:512` `if (!active?.writer) { return; }` —— 没有活跃 writer 的 `session/update` 被**丢弃**。空闲会话收到入站消息，恰是「没有 writer」的情形 |
| Codex 同一活线程能否被另一个 runtime 追加一轮 | **无法作数**（§5-2/5-6 同类） |
| Codex/agy 的名字（非 UUID）能否被 `send_message` / `queue --thread` 接受 | **无法作数**；Codex 的 `name` 非空仅 18/565 |
| 三个 provider 的地址语义是否等价 | **不等价**，且 §2 已给出结构差异；等价是一个待测命题，不是前提 |

### 3.3 实测的数据面覆盖（决定「复制出来是不是空」）

本机 `~/.cloudpit/auth.db`（只读）8425 行会话，`provider_session_id IS NULL` **0** 行。但「非空」不等于「真」：

- Codex per-run 452 行：452 行的 id 都能在 `~/.codex/sessions/**` 里找到 rollout（448 行与 app id 相同）。
- Codex resident 57 行：53 行有 rollout，39 行有 resident 镜像，`both` 39，**4 行两者皆无**——其中 3 行是 2026-10-30 的旧行，1 行是夹具 `codex-resident-injection`（`session_id` 就是这串字，不是 UUID）。所以「非 UUID」这一条在本仓是**能被观测到**的异常形态。
- agy 见 §2.3 表。

---

## 4. 实现路径：四档，按「先取证、后改 UI」排序

### 档 A — 只改措辞（零服务端风险）

- `src/modules/sidebar/hooks/useProviderSessionIdCopy.ts`：`copyLabel` 由 `Copy ${providerLabel} session ID` 改为按 provider 命名：
  - claude → `Copy Claude session ID`（或直接让位于档 C 的地址项）
  - codex → `Copy Codex thread ID`
  - agy → `Copy Antigravity conversation ID`
- 同时保留 `copyState`/重试逻辑不动：它已经把「取不到 → 报错并可重试」做完了。
- 判据：`src/modules/sidebar/tests/` 下一条断言标签随 provider 变化的测试；无需 UI 浏览器验证（纯文案）。

**这一档就能消掉今天最大的误导**：用户看到 `Copy Codex session ID` 会以为它能被另一个 agent 用；看到 `thread ID` 才知道该喂给 `codex queue --thread`。

### 档 B — `/provider-id` 回答「出处」（服务端小改，是档 C 的前置）

`provider.routes.ts:987` 的响应加两个字段：

```ts
{ sessionId: string, native: boolean, nativeKind: 'thread' | 'conversation' | 'session' | null }
```

- `native` 的判据**必须是「provider 声明过 / 磁盘上有对象」**，不是「字符串非空、也不是不等于 app id」：
  - codex：存在 `~/.codex/sessions/**` 的 rollout 或 `~/.cloudcli/codex-resident-transcripts/<id>.jsonl`；
  - agy：存在 `brain/<id>/`（`resolveAgyTranscriptPath` 已有现成解析器，`agy-summaries-db.ts:67`）；
  - claude：存在进程注册表记录或转录。
- 缺 `native` 时前端沿用今天的 `providerSessionId unavailable` 分支，不新增状态机。
- 判据（`sessions.service.test.ts` 已有同类夹具）：三条腿——真 id → `native:true`；迁移回填但无对象 → `native:false`；占位行（`codex-resident-injection`）→ `native:false`。
- 备选：用 `sessions.provider_session_id` 的**写入来源**（`session-binding.service.ts` 的「run discovered」vs 迁移回填）建一个布尔列，比每次请求做磁盘探测便宜；但需要迁移，且「声明过但文件已删」会退化。建议先用探测，探测是当前唯一的真相源。

### 档 C — 让常驻面板那一格对 Codex/agy 也有内容（**前置是档 D 的读数**）

现在面板读 `peerName`。**不要**为此让 Codex/agy 的 driver 去调 `sink.identity`：那等于宣称「这个进程答这个名字」，而 §3.2 第一行没有读数支撑，agy 甚至有一条反向线索。真要显示，只有一种诚实写法：

- 面板新增第二行，标签与来源都不同：`原生会话 id`（不是 `地址`），值取 `binding.providerSessionId ?? row.provider_session_id`；
- 为此需在 `bindSession`/`openHost` 时把会话行的 `provider_session_id` 种进绑定（`createBinding` 今天写死 `null`，`:1228`），或让面板走 `/provider-id`；
- 且**必须**带一句「这不是活地址」的说明，否则就是 Claude 那条 yale 裁定的反面（「我不指望用这个 derived 收发消息」——占位/派生值永远不得作为地址）。

**建议：档 C 推迟，直到档 D 取到 agy 入站读数。** 否则面板会同时展示一个「地址」和一个「像地址但投不进去的 id」，正是这轮要避免的混淆。

### 档 D — 取两个读数，决定要不要做「真正的 address」

1. **agy 入站**：向本 App 托管、且**空闲**（无 writer）的 agy 会话发一条 `send_message`，看 (a) ACP 进程是否收到 `session/update`，(b) 是否被 `agy-host-driver.provider.ts:512` 丢掉，(c) 下一次有 writer 的回合能否补上。这条读数决定 `addressable` 对 agy 该是 `true` 还是继续 `false`——注意能力表今天写的是 `addressable: false, // unmeasured ⇒ false`（`provider-capabilities.service.ts:385`），而 §2.1 已证明 agy **在 CLI 侧**可寻址，两者不矛盾但必须写清是哪个口径。
2. **Codex 活线程**：第二个 app-server 进程 `queue --thread <活着 threadId>`，看是否被原进程接受。

若两条都成立，才做：

- `mcp-resolve-target.ts` 增加一个**精确**层（provider 原生 id → 会话），排在现有 5 层之前；写操作沿用 AC-333 的 `exact_target_required`，地址层天生精确，不进模糊尾；
- `session_send` 接受该地址；
- `addressable` 重新定义为 provider 中立（类型注释本来就是中立的：`cli-session.ts` ~592「The process has a stable address another session can send a message to」），但**必须带上各自的口径与测量日期**，不允许 Codex 的「跨进程 resume」与 agy 的「点对点投递」共用一个 `true`。

---

## 5. 不要做的四件事

1. **不要给 Codex/agy 的绑定填 `peerName`**。它是「进程此刻答这个名字」，Codex/agy 没有这个读数；一旦填了，`ResidentStatusBar` 的 `[data-resident-copy]` 会对一个投不进去的字符串亮起来。
2. **不要用 `provider_session_id` 非空当「有地址」**。8425 行 0 空，但其中有迁移回填、占位行、旧夹具（§3.3）。
3. **不要用「等于 app id」判真伪**。对 agy 它是**常见且正确**的形态（33/45）。
4. **不要复用 `addressable` 而不重定义**。它今天**没有任何读者**（实测 grep：`server/` 与 `src/` 中除能力表与注释外无运行时读取），所以改它零风险——但也意味着它一旦成为新 UI 的门，就必须同时写下两个 provider 各自的测量口径。

---

## 6. 建议顺序与需要裁定的问题

顺序：**档 A（措辞）→ 档 B（出处判别）→ 档 D 两条读数 → 再决定 C / 是否进 MCP 解析器**。

需要人裁定：

1. **产品口径**：对 Codex/agy，菜单里要的是「复制一个能投递的地址」，还是「复制一个能被 CLI resume 的原生 id」？前者今天取不到读数，后者今天已能复制（只是名字不对）。
2. **`peerName` 是否维持 Claude 专属**。本稿建议维持；若要扩展，扩展的应是一个新字段（如 `nativeId` + `nativeKind`），而不是把 `peerName` 的含义放宽。
3. **档 C 是否现在就做**。本稿建议推迟到档 D 之后：先证明投得进去，再在界面上叫它地址。
