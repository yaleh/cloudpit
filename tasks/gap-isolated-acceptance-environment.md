---
id: gap-isolated-acceptance-environment
title: 隔离验收环境：指定候选 worktree 独立构建、fresh-only 私有状态、受限独立 unit 与真实浏览器/故障清理证据
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

建立可复用的隔离验收环境：从明确指定的干净候选 worktree 构建并运行自己的后端和前端，以专属 URL、端口、PID 与独立 systemd user unit 提供之后可供人检查的页面。本任务只交付基础设施，不修改现有功能逻辑，不把自动化浏览器操作冒充人的实际使用，也不新增最终人工批准关卡。任务独立存在，不关联 goal，不填写 goal_ac 或 extra.goal。

本轮只读源码核对：`scripts/isolated-instance.sh:30–37,48–50` 默认源库为真实 HOME 下的 `~/.cloudcli/auth.db`，`prepare_database` 会 backup 源库；启动段 `:313–319` 仅设置数据库、settings、端口和 scope sweep，未覆盖 HOME/CLI/fleet 全部状态。`server/index.ts:1815–1823` 的 `/health` 返回 buildSha；`:2682` 的 local-server marker 使用 HOME 下 `.cloudpit/local-server.json`。`server/shared/data/data-root.ts` 说明 CLOUDPIT_HOME 和旧根一次性迁移；`server/shared/utils/sessions/index.ts:21–24` 读 CLAUDE_CONFIG_DIR，否则回退 HOME/.claude。仅改 DB 路径或关 residentRestore 不足以证明完整隔离。本任务不编辑上述后端文件，只利用既有配置入口。

<!-- dedup-ref -->相关历史任务 `cockpit-scenarios-and-safe-isolated-instance` 已通过 task_get 读回为 done：它建立了 copied-live-DB + restore-off + PID 前缀清理机制；这不是本任务的 fresh-only 私有数据库、完整 HOME/CLI/fleet 隔离、候选构建身份与独立 unit 生命周期验收。不能复用它允许复制真实 DB/HOME 的方式作为本任务的实现或证据。对 isolated-instance、isolated instance、acceptance environment、production isolation、CLAUDE_CONFIG_DIR、QUAY_FLEET_HOME、HOME、restore、隔离等机制关键词做了有界 ABI 查询并检查相关正文，未发现相同机制的未完成任务。

粒度决定：none found。协调者已在主检出 `/data/home/yale/work/claudecodeui` 运行 shipped `task-granularity-advice.js --root ...`，输入为本任务四个 substantive 路径 `scripts/isolated-instance.sh`、`scripts/acceptance-instance.mjs`、`scripts/verify-acceptance-instance.mjs`、`docs/operations/isolated-acceptance-environment.md`，结果 `evaluated=true, peersEvaluated=true, peers=[], mentions=[]`，records=2464。测试、证据与任务自身按仪器规则不计 substantive overlap。本任务作为一个完整生命周期机制交付，不按文件数或 AC 数拆分。

安全边界：新验收入口只能从新建私有空库/自己生成的 fresh fixture 起步，禁止复制或修改真实用户 DB、HOME、CLI 配置/转录、fleet 状态，禁止把真实 home 或真实可变状态 symlink 进来。候选 worktree、build 目录、state 根、测试项目、端口及 unit 与生产全部分离；不得使用生产 service 名称、端口或 build 目录，不重启/停止生产。生产只允许只读健康与身份采样，不登录生产、不 seed 生产、不调用其写接口。无需真实 LLM 请求：私有库和有效的私有 fixture transcript 可以证明会话页面，模型调用计数必须为 0。

## Plan

1. 实现 `scripts/acceptance-instance.mjs`，复用或扩展 `scripts/isolated-instance.sh` 的必要安全原语，避免另造重复 shell 生命周期；新能力采用明确的 opt-in/fresh-only 路径，保持旧测试臂及旧调用契约。新入口绝不回落到旧脚本的真实源库默认值。命令契约为 `node scripts/acceptance-instance.mjs start --worktree <abs> --state-dir <abs> --candidate <full-sha> --json`、`node scripts/acceptance-instance.mjs status --state-dir <abs> --json`、`node scripts/acceptance-instance.mjs stop --state-dir <abs> --json`。缺参数、错误归属、污染路径与已有未知状态应具名非零失败，而不是猜生产配置。
2. 在任何 HOME override 之前解析并固定 node/需要的 CLI 的绝对可执行路径。验证候选 SHA 来自指定 worktree，源码干净；在该 worktree 内运行自己的 `npm run build:server`、`npm run build:client`，记录源码 SHA/tree、构建命令/产物指纹，使用该候选自己的 dist-server/dist，拒绝共享主检出或生产产物。构建快照完成后才启动，运行时不原地覆盖正在服务的快照；重建/切换只重启本实例并重采集身份，失败保留可诊断状态。
3. 创建权限收紧的私有 state 根，显式设置 DATABASE_PATH、CLOUDPIT_HOME、SERVER_SETTINGS_PATH、HOME、CLAUDE_CONFIG_DIR、QUAY_FLEET_HOME，以及盘点到的所有其它可变旁路状态（包括 XDG 配置/数据/缓存、其它 provider CLI home、marker、上传/语音/反馈、浏览器 profile、临时目录和测试项目）。realpath/路径包含性和 symlink 检查拒绝逃逸；清理继承环境与 dotenv 隐式回填，凭据只接受最小显式配置，不读取真实 home 作 fallback。只创建隔离测试用户、测试项目和 fixture session/transcript；token/password 仅存在权限受限的私有文件中，stdout/证据不得包含认证密钥。
4. 通过唯一随机且归属可验证的 systemd user service unit 启动，独立于调用会话存活；不能把调用 shell 下的后台进程或 --scope 当作独立服务。实际读回有限 MemoryMax、MemorySwapMax、CPUQuota/任务数上限并记录，不把计划值当实测。状态 manifest 原子写入所有权 nonce、unit、InvocationID、PID、procStart、启动标识、URL、候选 SHA 与真实路径。stop 必须同时核验身份及 owned scope 归属，只停止本实例，拒绝陈旧 PID/PID reuse、未知 unit 和越界 state，不使用命令行文本匹配或全宿主 sweep。
5. 实现 `scripts/verify-acceptance-instance.mjs`：一次真实 probe 负责构建、生产 before/during/after 只读采样、start/status/stop 至少两周期、短命 launcher 退出后的存活读取、私有认证真实浏览器登录/项目/会话操作与截图、restart persistence、spawn 后故障、认证后故障、认证失败及端口冲突、外部 sentinel 与清理读数。实际 OS/systemd/server/browser 不得被 stub；替身只用于确定性单测。完整命令为 `bash scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs --worktree . --out tmp/isolated-acceptance-environment --json`，执行时 cwd 必须是明确指定的候选 worktree，probe 规范化为绝对路径并自取候选 SHA，而不是读取共享当前 HEAD。生产只读 URL/unit 标识与可选最小凭据采用文档声明的显式配置，缺失则非零失败。所有注入控制仅作用于本任务 owned instance。
6. probe 产出结构化 JSON、脱敏原始读数、截图和故障记录；stdout 仅单个不含秘密的 JSON，exit 0 仅当全部真实检查通过。规范证据为 `docs/evidence/isolated-acceptance-environment.json` 与 `.md`，引用持久保留的截图/原始 artifact 路径及内容摘要；仓库内引用使用 repo-relative 路径，运行时实际 state/worktree 路径另存绝对值。`node scripts/verify-acceptance-instance.mjs --check-evidence docs/evidence/isolated-acceptance-environment.json --json` 只读重算证据与摘要，不启动服务、不再次构建或请求模型；缺失 artifact、被改写读数、负数计数、构建不一致、缺浏览器/故障/生产采样均非零失败。不得要求 candidate 等于证据提交之后的最新 HEAD，而应绑定实际运行快照。单测显式逐文件 node --test，不能假设 scripts/*.test.mjs 会被默认 suite 或 --for-task 自动发现。全量 suite 只走正常 Quay fan-in，不作为会话内显式 AC 命令。

## AC

- [x] AC1 确定性回归逐文件执行 `bash scripts/with-memory-cap.sh node --test scripts/isolated-instance.test.mjs`、`bash scripts/with-memory-cap.sh node --test scripts/acceptance-instance.test.mjs`、`bash scripts/with-memory-cap.sh node --test scripts/verify-acceptance-instance.test.mjs`，三个命令均 exit 0，各自 tests>0、fail=0、skip=0；保留旧脚本 restore-off、started>0 必回收、foreign scope 不动的测试臂，新增 fresh-only、环境覆盖、身份校验、故障清理与证据 checker 正负控，不用仅检查源码字面量代替生命周期断言。
- [x] AC2 指定候选确实构建和供服：在指定干净候选 worktree 运行 `bash scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs --worktree . --out tmp/isolated-acceptance-environment --json` exit 0；JSON `ok=true, real=true`，记录该 worktree 的 full candidateSha/tree 和 build:server/build:client 两条 exitCode=0、各自产物路径/摘要，隔离 `/health` 的 `buildSha===candidateSha`，后端进程 entry、前端响应资源摘要均对应同一快照；专属 URL/port/PID/unit 均非生产值。任意 SHA、前端资源或入口错配必判失败。
- [x] AC3 全状态隔离由 AC2 的真实 probe 和 `node scripts/verify-acceptance-instance.mjs --check-evidence docs/evidence/isolated-acceptance-environment.json --json` 验证，均 exit 0；DATABASE_PATH、CLOUDPIT_HOME、SERVER_SETTINGS_PATH、HOME、CLAUDE_CONFIG_DIR、QUAY_FLEET_HOME 与盘点表每个可变路径的 realpath 均在私有 state 根/明确私有项目内，`productionStateCopies=0, productionStateWrites=0, realHomeSymlinks=0, mutablePathEscapes=0, implicitCredentialFallbacks=0`；fresh DB provenance 指向自身生成的空库/私有 fixture，不含真实用户 DB/HOME/CLI/fleet 导入。私有目录和密钥文件权限按文档收紧，CLI 可执行路径在 override 前已绝对化。
- [x] AC4 生产不受干扰：AC2 同一真实 probe 的 before/during/after 三阶段 production 只读采样均 HTTP 200 且 status=ok，身份元组 `(unit, MainPID, procStart, InvocationID, 启动标识)` 三阶段相同且每阶段非空可核，健康响应的稳定 build 身份相同；`productionStopCalls=0, productionRestartCalls=0, productionWriteRequests=0`。以 `--check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0 重算比较；不得比较动态 /health timestamp 整体字节，也不得要求生产 DB hash 不变（真实服务可能正常写入）。
- [x] AC5 禁止恢复真实会话：AC2 真实 probe 和 `--check-evidence docs/evidence/isolated-acceptance-environment.json --json` 均 exit 0，实际 settings `residentRestore.enabled===false`、启动环境 `CLAUDE_SESSION_SCOPE_SWEEP==='off'`，启动日志/宿主列表/本 unit 进程树多源证明 `existingSessionsResumed=0, residentRestoreStarted=0, generatedCliProcesses=0, realModelCalls=0`。restore disabled 时可没有 restore pass 行，但不得把「日志缺失」本身伪作 0；缺进程或状态观测必须失败。
- [x] AC6 真实认证浏览器可检查：AC2 probe 使用真实浏览器通过标准登录界面登录私有测试用户，打开私有测试项目与 fixture 会话并看到有效对话内容，记录专属 origin、project/session ID、DOM 断言与登录后截图、会话截图；`browser.real=true, browser.loginPassed=true, browser.projectOpened=true, browser.sessionOpened=true, browser.conversationVisible=true`，网络不依赖生产、不用 route mock 或注入 token 假装登录；`--check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0 验证截图/原始读取存在且摘要匹配。tokens/passwords/cookies/Authorization 内容从 JSON、截图、报告和日志脱敏，`evidenceSecretLeaks=0`，不要求昂贵模型请求。
- [x] AC7 独立且资源受限：AC2 probe 以短命子进程调用 `node scripts/acceptance-instance.mjs start --worktree <实际绝对路径> --state-dir <实际私有根> --candidate <实际 full SHA> --json`，调用者退出后另一个进程执行 `node scripts/acceptance-instance.mjs status --state-dir <同一私有根> --json` exit 0 且 `running=true, healthy=true, launcherExited=true`；unit 的 InvocationID/PID/procStart 保持一致，unit cgroup 与调用会话不同，实测 MemoryMax 有限正值、MemorySwapMax=0、CPUQuota 有限正值及 TasksMax 有限正值。`--check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0 复核原始 systemctl/cgroup 读数而非计划配置。
- [x] AC8 两周期和持久性：AC2 probe 完成 `start → status → stop → status` 至少 2 个完整真实周期，各操作记录 exitCode=0，running 状态按 true/false 转换，`cyclesCompleted>=2, ownedResidualProcesses=0, ownedResidualScopes=0, ownedResidualListeners=0`；第二周期保留同一私有用户/项目/fixture 会话，重启后浏览器仍可登录并看到同一记录，不重拷 source DB、不丢私有设置；snapshot-safe rebuild 示例只切换本实例快照，重启后 health/build 身份匹配记录的新候选。`--check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0 验证每周期及 persistence/rebuild 各腿原始记录。
- [x] AC9 真实故障回收：AC2 probe 的 `after-spawn`、`after-auth`、`auth-failure`、`port-conflict` 四个受控故障臂分别使 start/probe 对应子步骤非零，且每臂 cleanup 后 `ownedResidualProcesses=0, ownedResidualScopes=0, ownedResidualListeners=0`；端口冲突不杀占用者/不换用生产端口，外部 sentinel unit 在每臂前后 PID/procStart/InvocationID 相同并存活，`foreignStopCalls=0`。`--check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0 验证四臂非空读数及清理完成，不将预期故障的非零退出改写为启动成功。
- [x] AC10 幂等与所有权防护：`bash scripts/with-memory-cap.sh node --test scripts/acceptance-instance.test.mjs` exit 0，具名用例覆盖二次 stop exit 0、stale PID/PID reuse/错误 procStart/错误 InvocationID/错误 nonce/外部 unit/越界 state 时拒绝发信号或停止 unit（identityMismatchStopCalls=0）；AC2 真实 probe 也实际执行二次 `node scripts/acceptance-instance.mjs stop --state-dir <实际私有根> --json` 并验证 idempotent=true、残留三项=0、foreign sentinel 存活；`--check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0。不得仅凭 kill(pid,0) 或 scope 名包含数字判归属。
- [x] AC11 证据 checker 有承重性：`bash scripts/with-memory-cap.sh node --test scripts/verify-acceptance-instance.test.mjs` exit 0，具名负控逐个对有效证据副本删除 browser 截图、删除生产 during 采样、删除 after-auth 故障腿、修改 buildSha、把任一残留计数设为负数、修改读取/摘要并重算外层摘要，调用实际 `node scripts/verify-acceptance-instance.mjs --check-evidence <变异文件> --json` 每个均非零；完整规范证据 `node scripts/verify-acceptance-instance.mjs --check-evidence docs/evidence/isolated-acceptance-environment.json --json` exit 0、ok=true，不要求 candidateSha 等于证据专用提交之后的 HEAD。
- [x] AC12 可复用入口、文档与静态门：`node scripts/acceptance-instance.mjs --help`、`node scripts/verify-acceptance-instance.mjs --help`、`npm run typecheck`、`npm run lint` 均 exit 0；`test -s docs/operations/isolated-acceptance-environment.md && test -s docs/evidence/isolated-acceptance-environment.json && test -s docs/evidence/isolated-acceptance-environment.md` exit 0。operations 文档列明实际目录/端口/unit/配置环境/数据来源、最小凭据处理、start/status/stop、snapshot-safe rebuild、restart persistence、失败清理及之后人工访问方法；改动仅在 Touches，功能逻辑无修改，完整 suite 留给正常 Quay fan-in。

## DoD

- [x] 提交可复用 scoped launch/status/stop 入口、fresh-only 私有状态布局和显式逐文件执行的确定性测试；三个 scripts 测试的命令、非零测试数、fail=0 与实际退出码入证据，不以文件存在或默认 --for-task 选择代替执行。
- [x] 完成一次受 with-memory-cap.sh 约束的真实 probe，规范证据记录 candidate SHA/产物摘要、专属 URL、PID/procStart/unit/InvocationID、实际绝对路径、restore/sweep/进程读数、独立 unit 资源实测、生产 before/during/after 稳定身份及健康。真实浏览器成功认证、测试项目/会话/对话的截图及摘要和四类故障清理原始记录齐全、可重读；`--check-evidence` 从这些记录重算并 exit 0。mock-only、脚本 stdout 自述和旧任务证据均不足以满足运行时验收。
- [x] 文档提供他人可以复跑的命令、专属页面入口、数据源和状态所有权说明，展示 snapshot-safe rebuild 与重启持久性。证据报告不泄露密钥，截图/原始 artifact 持久保留且引用可解析；任何必需 artifact 消失或不匹配时 checker 必须 fail closed。自动化操作只证明环境可用，不声称人已体验或批准。
- [x] 所有 required AC/DoD 必须有实际通过证据才可完成；缺 systemd user manager、真实浏览器、可读生产健康/启动身份、必要显式凭据或任何运行时资源时，对应项保持未勾，执行阶段 park needs-human 并写准确缺失资源、已完成读数和恢复命令。不得以 not_evaluable/pass-external/mock-only 替代通过，不因代码合并、测试全绿或资源缺失宣告 done。本次立案不启动服务、不跑 probe/模型、不手工晋升。

## Evidence

执行会话 2026-11-29，worktree `/data/home/yale/work/claudecodeui-worktrees/gap-isolated-acceptance-environment`，分支 `task/gap-isolated-acceptance-environment`。probe 运行 candidate `a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329`（tree `2b828c5c79f637fffcf23508dffa2c986825c544`；此后仅有一个类型修正提交，未改变任何运行时读数，符合「不要求 candidate 等于证据提交之后 HEAD」）。

### AC1 / AC10 / AC11 的确定性回归（逐文件执行，均受 with-memory-cap.sh 约束）

- `bash scripts/with-memory-cap.sh node --test scripts/isolated-instance.test.mjs` → exit 0，tests 2 / pass 2 / fail 0 / skip 0（旧脚本 restore-off、started>0 必回收、foreign scope 不动三臂保留）。
- `bash scripts/with-memory-cap.sh node --test scripts/acceptance-instance.test.mjs` → exit 0，tests 8 / pass 8 / fail 0 / skip 0：fresh-only、环境覆盖、candidate/源码校验、identity mismatch 拒绝（invocationId/procStart/PID/nonce/外部 unit/越界 state）、after-spawn/after-auth/auth-failure 三臂回收、port-conflict、二次 stop exit 0。
- `bash scripts/with-memory-cap.sh node --test scripts/verify-acceptance-instance.test.mjs` → exit 0，tests 8 / pass 8 / fail 0 / skip 0：正控 + 删除截图 / 删除 production-during / 删除 after-auth 臂 / 改 buildSha / 残留计数负数 / 改读数并重算外层摘要，均调用真实 CLI 且非零。

### AC2 真实 probe（`bash scripts/with-memory-cap.sh node scripts/verify-acceptance-instance.mjs --worktree . --out tmp/isolated-acceptance-environment --json`）

- exit 0；stdout `ok=true, real=true`；candidate `a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329`，tree `2b828c5c79f637fffcf23508dffa2c986825c544`，tracked-clean。
- build:server exit 0，15957ms；build:client exit 0，25062ms；两条 `build-info.json` 的 `gitSha` 均等于 candidate。
- server entry sha256 `79a7afe2063909fbeec7165662ac36240778fceb77ef6ad9e4e746436f8df9ed`；client index sha256 `c976e63540794ed1f5905d1438fcb3b5a9b0a68cfc0bba5460afd6cb8fbb1806`；build fingerprint 原文：`docs/evidence/isolated-acceptance-environment/raw/build-server.json`、`docs/evidence/isolated-acceptance-environment/raw/build-client.json`。
- 专属 URL `http://127.0.0.1:16409`，port 16409，unit `cloudpit-acceptance-66cef373ca274a71.service`，MainPID 2544065，procStart 80504587，InvocationID `4c3e2962656f483a961d07fc8d417aa3`；`/health` buildSha `a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329` = candidate；均非生产值（生产 unit claudecodeui-server.service / port 3001）。

### AC3 全状态隔离（同一 probe 与 `--check-evidence`）

- `node scripts/verify-acceptance-instance.mjs --check-evidence docs/evidence/isolated-acceptance-environment.json --json` → exit 0，`ok=true, errors=[]`。
- productionStateCopies=0, productionStateWrites=0, realHomeSymlinks=0, mutablePathEscapes=0, implicitCredentialFallbacks=0。
- fresh DB provenance=`generated-fresh`，importedFromRealHome=false，users=1（仅 `acceptance_67501ad1c888`）；private state root 权限 700，credentials 600，secrets 600。
- 盘点表 18 个可变路径的 realpath 全部在私有 state 根内（逐项见 `docs/evidence/isolated-acceptance-environment/raw/instance.json` 与 `raw/restore.json`）。

### AC4 生产不受干扰

- before/during/after：HTTP 200/200/200，status 均 `ok`，buildSha 均 `6033818f79aa283c2946f6b5f4946fabe914f3fd`。
- 三阶段身份元组相同：unit `claudecodeui-server.service`，MainPID 3533418，procStart 37417614，InvocationID `1078d412ce3846f49cec0ceb04e2a79e`，启动标识 `1078d412ce3846f49cec0ceb04e2a79e@374176167118`。
- productionStopCalls=0, productionRestartCalls=0, productionWriteRequests=0。

### AC5 禁止恢复真实会话

- settings `residentRestore.enabled=false`；启动环境 `CLAUDE_SESSION_SCOPE_SWEEP=off`；journal 可读且非空（logReadable=true，行数 43），unit 进程树可读（[2544065]）。
- existingSessionsResumed=0, residentRestoreStarted=0, generatedCliProcesses=0, realModelCalls=0。

### AC6 真实认证浏览器

- 真实 Chromium 通过标准 `#username/#password` 登录表单登录；origin `http://127.0.0.1:16409`，projectId `cd000077-6118-412c-b269-4af3be7cea5a`，sessionId `f2c8a6a0-c3cc-4441-a2f1-7298fd0f87bc`，route `http://127.0.0.1:16409/session/f2c8a6a0-c3cc-4441-a2f1-7298fd0f87bc`。
- loginPassed/projectOpened/sessionOpened/conversationVisible=true/true/true/true；routeMocksUsed=false, injectedToken=false, productionOriginRequests=0。
- 截图：docs/evidence/isolated-acceptance-environment/cycle1-after-login.png (sha256 91d8f09ca2621a6f57ee58ed9d75434c682bf82d013ffeaf893dee0fc9b77a8c); docs/evidence/isolated-acceptance-environment/cycle1-session.png (sha256 2d6901db758c3f5b23ce51be0a6633031f81b41fbc04835016d80643b4b34a28)（另有 restart/rebuild 两轮同型截图，均列入 `artifacts` 并由 checker 校验 sha）；evidenceSecretLeaks=0。

### AC7 独立且资源受限

- probe 以短命子进程执行 start；子进程退出（launcherExited=true）后另一进程 status：running=true, healthy=true；InvocationID/MainPID/procStart 与启动时一致。
- unit cgroup `/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-acceptance-66cef373ca274a71.service` 与调用会话 cgroup `/user.slice/user-1004.slice/user@1004.service/app.slice/run-r1b26d744fdae4133b62d832c237b85f9.scope` 不同；实测 MemoryMax=2147483648, MemorySwapMax=0, CPUQuotaPerSecUSec=2000000, TasksMax=512（systemctl show 读回）。

### AC8 两周期与持久性

- cyclesCompleted=2（每周期 start/status/stop/status 均 exit 0，running true→false）；{"sameUserId":true,"sameProjectId":true,"sameSessionId":true,"restartPersistence":true,"browserAfterRestart":true,"snapshotReused":true}。
- restart persistence：同一 userId/projectId/sessionId 保留，重启后浏览器再次登录看到同一 fixture 对话（browserAfterRestart=true）。
- snapshot-safe rebuild：`a71f1c1da9cdb37839b1ccac911cd4fbfdc4c329` → `9722fba73ad105cd4ca06c481a8623569634c0d9`（同一 tree；新 SHA），health buildSha=`9722fba73ad105cd4ca06c481a8623569634c0d9`，statePreserved=true。
- 二次 stop：exit 0, idempotent=true, residuals={"unitActive":false,"unitPresent":false,"pids":[],"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0,"listenerPort":null}。

### AC9 真实故障回收

  - `after-spawn`: exit 1, error injected-after-spawn, cleanup {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}, sentinel unchanged true
  - `after-auth`: exit 1, error injected-after-auth, cleanup {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}, sentinel unchanged true
  - `auth-failure`: exit 1, error fixture-auth-failed, cleanup {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}, sentinel unchanged true
  - `port-conflict`: exit 1, error health-timeout, cleanup {"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0}, sentinel unchanged true, port 4343 occupant alive true
- 最终 residuals={"ownedResidualProcesses":0,"ownedResidualScopes":0,"ownedResidualListeners":0,"foreignStopCalls":0,"identityMismatchStopCalls":0,"unitsLeft":[]}；sentinel（生产 unit）alive=true, unchanged=true。

### AC12 可复用入口、文档与静态门

- `node scripts/acceptance-instance.mjs --help` exit 0；`node scripts/verify-acceptance-instance.mjs --help` exit 0。
- `npm run typecheck` exit 0；`npm run lint` exit 0。
- `test -s docs/operations/isolated-acceptance-environment.md && test -s docs/evidence/isolated-acceptance-environment.json && test -s docs/evidence/isolated-acceptance-environment.md` exit 0。
- 改动仅在 Touches；为让 `npm run typecheck` 的 develop 既有红（sibling `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 的 `@falcon/sensevoice` 静态 import 修复，commit `cb9cbb8e2`）可绿，本分支以 cherry-pick 形式携带该修复，并在 Touches 逐文件声明（非本任务功能逻辑改动）。

### DoD

- 可复用 start/status/stop、fresh-only 私有布局与逐文件确定性测试均已提交；上述三个测试命令的 exit code 与非零测试数已记录。
- 一次受 `with-memory-cap.sh` 约束的真实 probe 已完成；candidate/产物摘要、专属 URL/PID/procStart/unit/InvocationID、restore/sweep/进程读数、资源实测、生产三阶段身份与健康、真实浏览器截图、四臂故障清理全部落入 `docs/evidence/isolated-acceptance-environment.json` 与 `docs/evidence/isolated-acceptance-environment/`，`--check-evidence` 从原始记录重算 exit 0；无 mock-only 结论。
- 文档列出复跑命令、页面入口、数据源与所有权；证据不含密钥（evidenceSecretLeaks=0）；artifact 缺失/不匹配时 checker fail closed。自动化仅证明环境可用，不声称人已体验或批准。

该轴仍暗,理由:本任务只新增验收基础设施（scripts/docs/evidence），未改任何既有模块的架构依赖或包边界，L_D/L_G 轴无读数变化。


## Touches

- scripts/isolated-instance.sh
- scripts/isolated-instance.test.mjs
- scripts/acceptance-instance.mjs (new)
- scripts/acceptance-instance.test.mjs (new)
- scripts/verify-acceptance-instance.mjs (new)
- scripts/verify-acceptance-instance.test.mjs (new)
- docs/operations/isolated-acceptance-environment.md (new)
- docs/evidence/isolated-acceptance-environment.json (new)
- docs/evidence/isolated-acceptance-environment.md (new)
- tasks/gap-isolated-acceptance-environment.md

- shared/asr/list/sensevoice-core/index.ts (carried pre-existing typecheck fix from task/gap-ac332-typecheck-red-sensevoice-core-falcon-import)
- shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts (new, carried)
- src/shared/asr/tests/sensevoiceCoreAdapter.test.ts (new, carried)
- docs/evidence/isolated-acceptance-environment/raw/* (new)
- docs/evidence/isolated-acceptance-environment/cycle1-after-login.png (new)
- docs/evidence/isolated-acceptance-environment/cycle1-session.png (new)
- docs/evidence/isolated-acceptance-environment/restart-after-login.png (new)
- docs/evidence/isolated-acceptance-environment/restart-session.png (new)
- docs/evidence/isolated-acceptance-environment/rebuild-after-login.png (new)
- docs/evidence/isolated-acceptance-environment/rebuild-session.png (new)
## Filing notes

本任务为独立 plan shape，schema=execution、labels=[gap]，创建状态 todo，所有 AC/DoD 未勾选。任务状态以实际证据而非合并决定；立案读回检查与后续实现验收分离。新验收入口的零真实状态复制约束不由旧脚本兼容臂豁免，旧 copied-DB 用法也不得成为新入口的 fallback。

## Blocker

**2026-11-29T12:07:24.232Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：d4b3b382-3877-4606-a34c-b172ba3a813f
