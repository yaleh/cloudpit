---
id: AC-476
title: 主线/讨论切换与预览：窄屏切换、最新 transcript 预览、草稿/滚动隔离、手机返回路径
status: achieved
kind: criterion
goal: GOAL-057
criterion: "node -e 'const
  {execFileSync}=require(\"child_process\");try{execFileSync(\"npx\",[\"vitest\
  \",\"run\",\"src/modules/discussions/tests/discussionLaneSwitch.test.tsx\"],{\
  stdio:\"inherit\"})}catch(e){console.error(\"discussion lane switch/preview
  test failed or missing:
  src/modules/discussions/tests/discussionLaneSwitch.test.tsx\");process.exit(1\
  )}'"
expect: 在 goal/GOAL-057 的判据 worktree 运行 `npx vitest run
  src/modules/discussions/tests/discussionLaneSwitch.test.tsx`，exit 0。读数须覆盖：(a)
  主线与讨论以上下排列切换，窄屏下切换视图；(b) 每条讨论行显示来源锚点与最新 transcript 预览，预览默认静态、可主动展开滚动；(c)
  主线与讨论的草稿、滚动位置、选择与发送目标不串线；(d) 手机返回路径回到正确的线/位置。红先行：测试文件尚不存在，当前必红。
origin: 人 yale 2026-11-29：激活功能 AC；红先行等待实现测试落地。
activatedAt: 2026-11-29T15:37:33.063Z
statusLog:
  - at: 2026-11-29T15:37:33.063Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-11-29T16:03:11.477Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:37:33.063Z
---
