---
id: AC-530
title: 文档检查进入 CI 与发布钩子
status: achieved
kind: criterion
goal: GOAL-065
criterion: npm run docs:check
expect: exit 0：docs:check 覆盖 links/images/facts/i18n/screenshots；node
  scripts/docs-check.mjs --self-test 退出 0；坏链、缺图、事实漂移三类负控各自非 0
  并命名具体文件；.github/workflows/docs.yml 在触碰 README.md、docs/**、package.json 时运行 npm
  run docs:check；docs/development/docs.md 写明 16 张图再生步骤与 manifest 更新；发布检查单引用它；脚本按
  260 行上限拆分，无新依赖。
origin: 没有机械检查，README 会在三周内再次腐烂（当前截图停在 2025-07/2026-03 就是证据）。用户要求纯 Markdown，因此用
  scripts/docs-check.mjs + GitHub Actions 做链接、图片、事实钉子、翻译结构与截图新鲜度检查。
activatedAt: 2026-12-16T08:16:28.943Z
statusLog:
  - at: 2026-12-16T08:16:28.943Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-16T14:36:47.409Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-16T08:16:28.943Z
---
