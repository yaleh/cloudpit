# 讨论 lane 人工验收候选包

> **状态：等待用户人工验收。** 本记录只证明候选可构建、可启动、可用真实浏览器登录并打开会话；
> 它 **不构成人工通过**。AC-478 的人工通过记录由用户在实际使用后亲自写入
> `docs/evidence/discussion-lane-human-acceptance.json`，执行者不得预填或代写。

- 任务: `gap-discussion-lane-acceptance-package`
- 生成时间: 2026-12-13T12:36:37.482Z

## 候选身份

- candidate SHA: `945df4832e45487c12004cc8d6f2d784c93dc82e`
- tree SHA: `d0dbaf6fbb28bd66255212de227335cace351fd1`
- goal 分支: `goal/GOAL-057` @ `7a1c42d0f3ea719e0021b257cf05e11dc536c1bc`
- /health buildSha: `945df4832e45487c12004cc8d6f2d784c93dc82e`（与 candidate 一致: true）

## 隔离实例（已启动后停止，可重跑）

- unit: `cloudpit-acceptance-6cf62f203a53d292.service`
- URL: http://127.0.0.1:20045（port 20045）
- pid: 3640861 / InvocationID: `a75880428a8d4c8db1170f21f68791e8`
- cgroup: `/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-acceptance-6cf62f203a53d292.service`
- resources: MemoryMax=2147483648, CPUQuotaPerSecUSec=2000000, TasksMax=512
- 测试账号: `acceptance_64033fd9198b`（密码在实例状态目录的 `credentials.json`，不写入本记录）

## 浏览器证据

- 真实 Chromium 登录（标准表单）: true
- 打开 fixture 项目: true；打开 fixture 会话: true；对话可见: true
- 讨论入口（assistant 尾部「开始讨论」按钮）在真实浏览器中可见
- 点击入口后成功创建讨论并跳转到只读讨论会话（`http://127.0.0.1:20045/session/fe2c675e-fbc1-46d0-bd91-982afd374eb2`）
- 截图: `docs/evidence/discussion-lane-candidate/login.png`, `docs/evidence/discussion-lane-candidate/session.png`, `docs/evidence/discussion-lane-candidate/discussion-created.png`

## 人工验收步骤

1. 用下面的命令重新启动一个隔离实例（保留运行，供实际使用）：

   ```bash
   node scripts/verify-discussion-lane-acceptance.mjs \
     --worktree /data/home/yale/work/claudecodeui-wt-gap-discussion-lane-real-entry-anchor --out tmp/discussion-acceptance --keep-running
   ```

2. 打开命令输出的 URL，用 `credentials.json` 里的账号登录。
3. 打开 fixture 项目 → `Acceptance fixture conversation` 会话，在 assistant 回答尾部使用「开始讨论」入口，
   并在侧栏「Discussions」集合里打开/收回讨论，确认只读标记与可逆性。
4. 实际确认无误后，由用户本人写入 `docs/evidence/discussion-lane-human-acceptance.json`。

## 重跑（采集证据，不保留运行）

```bash
node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json
```

再次核对记录与截图（不启动任何服务）：

```bash
node scripts/verify-discussion-lane-acceptance.mjs --check-record docs/evidence/discussion-lane-candidate.json --json
```

Content digest: `f3271aa8bc48003e0787cb7bf4ab696a7b836f00315fd317cbbbfcb8855ce4aa`


## 场景运行器（真实浏览器）读数

同一候选 SHA 上另起一个隔离实例（后端 `http://127.0.0.1:10495`），用 Vite dev client（`http://127.0.0.1:5199`）真实驱动 `scripts/ui-scenario.mjs` 场景 `discussion-lane-session-route`：

- 报告：`ok: true`，steps: 4，failedStep: null；JSON 在 `docs/evidence/discussion-lane-candidate/scenario-report.json`。
- 主线会话：`df1c9023-4f94-48fa-8ace-1aaf12d6ff15`；讨论会话（应用 discussion id）：`efe41ecb-577e-4d80-b93d-756c0638b93b`，继续输入后 URL 保持不变：true。
- step 3 读数：discussionReadOnlyBanner=true，discussionEditControlCount=0，discussionSessionNotFoundCount=0，discussionRecordCount=1，chat.messages=2。
- step 4 读数：composerDisabled=false，composerText="A follow-up question in the read-only discussion"（讨论只读但输入可用）；侧栏 Discussions 的折叠/打开/收回与只读标签由 `discussionLaneWiring.test.tsx` 独立断言并通过。
- 检查点截图：`docs/evidence/discussion-lane-candidate/scenario-step-1-open-session.png`、`docs/evidence/discussion-lane-candidate/scenario-step-3-waitFor-discussion-readonly.png`、`docs/evidence/discussion-lane-candidate/scenario-step-4-drive-chat.type.png`。

> 场景运行器只证明自动技术验收；AC-478 的人工通过记录仍未创建，执行者不得代写 `approved:true`。
