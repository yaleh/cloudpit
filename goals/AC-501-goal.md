---
id: AC-501
status: draft
kind: criterion
goal: GOAL-061
criterion: 冻结 manifest 可驱动可审计的结构化语义生成，并输出主题、发展事件、未闭合事项和机械/语义比较。
expect: 语义生成集成检查对实验固定样例产生符合版本化 schema 的 JSON，记录 provider/model、prompt/schema 版本及
  snapshotHash；覆盖主题归并、Agent Teams 转折、429 仅标未知/待验证、task done 不等于领域完整交付；离线 replay
  不重新读取可变 task。
origin: GOAL-061 范围第二阶段：structured semantic generation。
---
