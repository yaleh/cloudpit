# 讨论 lane 人工验收候选包

> **状态：等待用户人工验收。** 本记录只证明候选可构建、可启动、可用真实浏览器登录并打开会话；
> 它 **不构成人工通过**。AC-478 的人工通过记录由用户在实际使用后亲自写入
> `docs/evidence/discussion-lane-human-acceptance.json`，执行者不得预填或代写。

- 任务: `gap-discussion-lane-acceptance-package`
- 生成时间: 2026-11-29T17:22:49.099Z

## 候选身份

- candidate SHA: `04111b0b2b1f7fe124145ee1dc2c58bc149e913b`
- tree SHA: `2eaa416c969ecdde5ea4b75cff0d2ddc4e2c11d6`
- goal 分支: `goal/GOAL-057` @ `2235e65a0ccf6aa466854de37513f2d64cf5da9f`
- /health buildSha: `04111b0b2b1f7fe124145ee1dc2c58bc149e913b`（与 candidate 一致: true）

## 隔离实例（已启动后停止，可重跑）

- unit: `cloudpit-acceptance-9eb3a2dca477b4d8.service`
- URL: http://127.0.0.1:5375（port 5375）
- pid: 83493 / InvocationID: `457828aa12474d7bb7fdfcf4fb949f21`
- cgroup: `/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-acceptance-9eb3a2dca477b4d8.service`
- resources: MemoryMax=2147483648, CPUQuotaPerSecUSec=2000000, TasksMax=512
- 测试账号: `acceptance_19dab7001597`（密码在实例状态目录的 `credentials.json`，不写入本记录）

## 浏览器证据

- 真实 Chromium 登录（标准表单）: true
- 打开 fixture 项目: true；打开 fixture 会话: true；对话可见: true
- 讨论入口（assistant 尾部「开始讨论」按钮）在真实浏览器中**未出现** — 这是候选的真实读数，供人工核验
- 未（或无法）从入口创建讨论
- 截图: `docs/evidence/discussion-lane-candidate/login.png`, `docs/evidence/discussion-lane-candidate/session.png`

## 人工验收步骤

1. 用下面的命令重新启动一个隔离实例（保留运行，供实际使用）：

   ```bash
   node scripts/verify-discussion-lane-acceptance.mjs \
     --worktree /data/home/yale/work/claudecodeui-wt/gap-discussion-lane-acceptance-package --out tmp/discussion-acceptance --keep-running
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

Content digest: `4cdb7cd8b95485c9527e0fbd986a8150a64df62bb26807f5c4d3a87653d5d55e`

