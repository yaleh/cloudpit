---
id: AC-500
status: active
kind: criterion
goal: GOAL-061
criterion: 同一 Quay 只读输入快照可自动生成规范化 manifest 与确定性机械基线，支持离线 replay；重复读取内容哈希一致，且过程不会写 task。
expect: 新增的 task-history snapshot/baseline 检查通过：使用本项目 Quay ABI
  自动选取任务及显式依赖闭包，manifest 中哈希、时间来源、截断/读取错误可核对；同内容两次运行 snapshotHash 相同，replay
  输出一致；对任务源目录的写入监测为空。
origin: GOAL-061 范围第一阶段：provider snapshot and deterministic baseline。
activatedAt: 2026-12-14T06:54:29.678Z
statusLog:
  - at: 2026-12-14T06:54:29.678Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T06:54:29.678Z
---
