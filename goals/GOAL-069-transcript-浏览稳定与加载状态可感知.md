---
id: GOAL-069
title: Transcript 浏览稳定与加载状态可感知
status: achieved
kind: goal
origin: 用户 2026-12-19 基于真实 Cockpit 会话现场验证、近期 transcript 相关会话/任务和架构提案
  docs/proposals/proposal-transcript-browsing-operation-coordination.md 的明确要求。
activatedAt: 2026-12-18T16:03:30.698Z
statusLog:
  - at: 2026-12-18T16:03:30.698Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-19T08:52:14.457Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 范围

建立一个可感知、可归因、保持语义阅读位置稳定的 transcript 浏览契约。非显式数据或布局变化必须保持同一 canonical semantic anchor 在 `.chat-messages-pane` 内的 pane-relative coordinate；scrollTop 和 scrollbar thumb 可以为此变化。trusted wheel/touch/key/drag 输入、Your inputs/search/location jump 和显式 latest/bottom 是唯一主动替换阅读目标的动作。

旧历史自动加载不再采用离顶部两屏的预取策略。只有 qualified upward intent 到达已加载窗口顶部附近，或用户使用 Load earlier/Retry，才启动 older-page operation；短首屏无原生溢出仍必须支持输入意图。scrub 使用既有 pixel content-height model、latest-wins window loader 和 bounded cache，不与 top-edge older-page strategy 合并。

Goal 不重复建设当前已有的 single viewport writer、native-first policy、semantic-anchor primitives、row measurement provenance 或 AC-218/219 scrub 基础设施；任务只补本方案未覆盖的策略、生命周期、反馈和集成合同。

## 退出条件

- AC-542：旧页自动加载仅在 loaded-window top-edge policy 下触发，向下输入不触发，短首屏可触发，同一手势和在途不产生 request storm。
- AC-543：history operation 有 cursor/revision scoped failure latch；bounded retry 只执行一次；被动 scroll 不会重试失败 cursor；显式 Retry 开启新 request chain；abort/session switch 不伪装成 error。
- AC-544：loading、error/Retry 和 success feedback 在 older-history bar 离开视口后仍可见，且保持单一 in-flow control 与 network/local 状态区分。
- AC-545：prepend、late geometry、WorkSegment regroup、lazy remount、reactivation、takeover 和 stale response 均遵守 semantic-anchor coordinate 与 data/viewport authorization 分离；unresolved anchor 有界可见。
- AC-546：真实 Chromium 集成验收覆盖顶部翻页、延迟/失败、Retry、reload/reactivation、stream/layout、jump、takeover，以及 AC-218/219 scrub regression，并留下 fingerprint/request/write/owner/anchor/status ledger。

## 任务

- gap-transcript-top-edge-older-page-policy
- gap-transcript-history-operation-lifecycle
- gap-transcript-offscreen-history-status
- gap-transcript-semantic-anchor-integration
- gap-transcript-browsing-acceptance

## 明确不做

- 不恢复两屏 older-page prefetch。
- 不创建第二个 viewport controller 或第二个 scrollTop writer。
- 不引入抹平 tail page、detached window、scrub、fresh-open fill、Load all 和 local reveal 差异的通用 pagination framework。
- 不使用全局 overflow-anchor:none、固定等待、扩大首屏 page size、全量读取或削弱既有 AC 来掩盖问题。