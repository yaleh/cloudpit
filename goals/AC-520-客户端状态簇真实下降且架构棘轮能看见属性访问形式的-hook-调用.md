---
id: AC-520
title: 客户端状态簇真实下降且架构棘轮能看见属性访问形式的 hook 调用
status: achieved
kind: criterion
goal: GOAL-064
criterion: npx tsx --test server/shared/tests/hook-state-instrument-visibility.test.ts
expect: 裸命令 exit 0：countThroughSyntaxTree 把 hooks.useState / hooks.useRef 计为
  hook 调用（正控），chatSessionController 的真实读数被如实报告，hookStateHeavy
  基线未加宽；architecture-ratchet.test.ts 保持绿。
origin: GOAL-064 只读复核：chatSessionController.ts 有 8 个 hooks.useState + 14 个
  hooks.useRef（共 22 个状态声明），而 architecture-ratchet.test.ts:356 的
  countThroughSyntaxTree 只数 ts.isIdentifier(callee)，属性访问形式读数为 0，该文件不在
  hookStateHeavy 基线里；SessionProtectionContext.tsx:387 仍手写 listener set。
activatedAt: 2026-12-15T06:04:34.585Z
statusLog:
  - at: 2026-12-15T06:04:34.585Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-15T06:15:53.485Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-15T06:04:34.585Z
---
