---
id: shared-instance-compat-docs-e2e
title: MU-12 兼容/文档/真实多浏览器 E2E：三角色同时登录、Reader 只读、Writer 原有能力、撤权、全套与 E2E 验收
status: todo
labels:
  - shared-instance
  - docs
  - e2e
parent: null
children: []
extra:
  milestone: MU-12
depends_on:
  - shared-instance-independent-security-audit
goal_ac: AC-540
---
## Proposal

前 11 个任务各自有单元/集成读数，但用户要的是“同一个实例、三种角色同时真实使用”的最终验收：三个独立浏览器上下文同时登录，Reader 浏览并所有写入口被拒，Writer 保留原有操作，Owner 管理账号，撤权在旧连接上即时生效，单用户模式无回归。没有真实多浏览器 E2E，跨角色的会话/CSRF/Cookie/WS 组合仍可能有缝隙。

本任务也负责兼容与文档：shared-instance 如何显式启用、Owner 引导、从单用户迁移、角色能力、默认单用户不变。它是 Goal 的最终验收面，不新增权限机制；任何缺口回到对应任务修复。

## Plan

1. `e2e/shared-instance-multi-browser.spec.ts`：Playwright 启动三个独立 browser context（Owner/Reader/Writer），同时登录同一隔离实例；验证三角色切换、会话隔离、Reader 只读 UI 与直接 API 拒绝、Writer 既有项目/会话/消息操作、Owner 创建/禁用/改角色、撤权后 Reader 连接失效。
2. E2E 使用隔离实例（临时数据目录/端口、测试账号），不触碰生产数据/端口；截图/读数写入 `docs/evidence/shared-instance/`。
3. `scripts/shared-instance/acceptance.mjs`：串起 typecheck、服务端套件、客户端套件、目标 E2E 与目标 AC 判据，输出 `docs/evidence/shared-instance/acceptance.json`（每步 command/exit/duration）。
4. 文档：`docs/user/shared-instance.md`（启用、登录、角色）、`docs/admin/shared-instance.md`（Owner 引导、账号生命周期、迁移/回滚）、`docs/security/shared-instance.md`（威胁模型、默认拒绝、撤权语义）；命令必须实跑验证。
5. 兼容：单用户默认启动、setup/login、无账号/角色/CSRF 要求；shared-instance 仅显式启用；迁移不删旧数据，回滚可回到单用户。
6. 全套验收：`npm run typecheck && npm test`、目标 E2E、i18n 检查；记录真实输出。

## AC

- [ ] AC1：`npx playwright test e2e/shared-instance-multi-browser.spec.ts` 退出 0；三个独立 browser context 同时登录；Reader 可浏览/看历史 transcript/实时输出，Writer 可执行既有项目/会话/消息操作，Owner 可管理账号。
- [ ] AC2：E2E 中 Reader 的每个写入口（UI 与直接 API/WS 请求）都被服务端拒绝且无副作用；Writer 不获得账号管理；Owner 专属操作对 Writer/Reader 拒绝。
- [ ] AC3：撤权在真实浏览器中生效：Owner 禁用/降权 Reader 后，Reader 的旧 cookie 与已打开页面/WS 下一操作被拒；重新启用按新角色生效。
- [ ] AC4：单用户无回归：shared-instance 关闭时现有启动/setup/login/项目/会话流程 E2E 或 smoke 仍绿；不要求 Cookie/CSRF/角色。
- [ ] AC5：`npm run typecheck && npm test` 退出 0；`npx playwright test e2e/shared-instance-multi-browser.spec.ts` 退出 0；`scripts/shared-instance/acceptance.mjs` 输出 JSON 且各步 exit=0；关键读数可复跑。
- [ ] AC6：文档命令实跑验证；启用/禁用/迁移/回滚步骤可照做；默认单用户行为在文档中如实；`git diff --name-only develop...HEAD` 只列 `## Touches`；不重启生产。
- [ ] AC7：AC-532..AC-540 的判据命令全部可执行且指向本任务/前序任务产出的真实对象；不以计划或会话记录替代读数。

## DoD

- 真对象：真实浏览器、三个 Principal、同一实例；最终证据来自实际运行，不是截图或计划。
- Reader 只读、Writer 既有能力、Owner 管理、撤权即时、单用户无回归全部有可复跑读数。
- 文档与实现一致；发布者能按文档启用 shared-instance 并回滚。

## Touches

- tasks/shared-instance-compat-docs-e2e.md
- e2e/shared-instance-multi-browser.spec.ts (new)
- scripts/shared-instance/acceptance.mjs (new)
- docs/evidence/shared-instance/acceptance.json (new)
- docs/user/shared-instance.md (new)
- docs/admin/shared-instance.md (new)
- docs/security/shared-instance.md (new)
- docs/README.md
