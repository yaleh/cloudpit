---
id: gap-agents-provider-selector-wrap
title: Agents 设置中的 provider 选择器窄视口裁切、换行与键盘语义
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Settings → Agents 的 provider selector 在 780×493 浏览器视口中，DeepSeek 按钮虽已存在于 DOM，却落在 Settings 主区域右边界之外并被祖先水平裁切；选择条本身没有横向滚动能力，CodeBuddy/DeepSeek 因而不可见。此问题是布局与可访问交互缺陷，不是 provider 注册缺失。修复 `AgentSelectorSection` 的 provider strip，使按钮优先按内容宽度自然换行，不被 `flex-1` 拉伸或压缩；同步移除/调整 Agents 区域会裁掉换行内容的外层约束。仅在极窄视口无法容纳一行时才使用横向滚动，并提供明显可发现的滚动提示。选中 provider 必须具有明确的 `aria-selected` 等语义，并可通过键盘在选项间移动和选择；保持现有 Provider 切换行为。开放任务 Touches 检查无重叠 peer，决定：none found。

## AC

- [ ] 新增真浏览器响应式判据 `npx playwright test e2e/agents-provider-selector-layout.spec.ts` 退出码为 0；至少覆盖 320、360、390、780 与 1280 CSS 像素宽度，并打印各视口下按钮可见性、选择条/主区域边界、滚动宽度与 `scrollLeft` 读数。
- [ ] 在 360、390、780 宽度下，所有已注册 provider（含 CodeBuddy 与 DeepSeek）都位于 Agents 内容区域内、可见且可操作；provider buttons 的布局由内容宽度决定，不被 `flex-1` 拉伸，常见窄屏通过自然增加行数容纳按钮，而不是把内容裁切在 Settings 主区域之外。
- [ ] 在 320 宽度下，内容若不能自然换行容纳，用户仍可到达最后一个 provider：通过可复现的键盘或指针滚动操作使 DeepSeek 进入可视区域，并断言滚动提示/边缘 affordance 可见；若该视口自然换行已容纳所有项，则断言没有多余横向滚动区域或误导性滚动提示。
- [ ] 判据断言 provider 集合具有 `tablist`/`tab` 语义，当前 provider 唯一标记 `aria-selected="true"` 且其它项为 false；方向键按既定 tab 键盘模式移动焦点，Enter/Space（或所选 tab pattern 的方向键）切换 provider，焦点与选中态同步。
- [ ] 在 1280 宽度回归断言所有 provider 仍可见可选，选择条不产生意外页面级水平溢出；上述 Playwright 判据在现有 Settings 用户态下运行，不提交表单或改变持久设置。

## DoD

修复必须在实际 Cloudpit Settings → Agents 页面中运作，而不只是单测/样式存在：真浏览器依次读取 320×700、360×800、390×844、780×493 与 1280×800 视口，记录 provider 按钮可见范围、包裹行数、横向可滚动性/提示状态及 `document.documentElement.scrollWidth`；证明 780×493 下 DeepSeek 不再被裁切，并实际用键盘选中一个 provider、确认可访问选中状态随之更新。常见宽度以换行呈现，只有极窄且确有必要时才滚动。任务执行不得保存偏好或提交设置；提供截图与判据原始读数作为 Evidence。

## Touches

- tasks/gap-agents-provider-selector-wrap.md (self)
- src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx
- src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx
- src/shared/ui/PillBar.tsx (仅当 selector tab/button 语义需要共享 primitive 支持)
- e2e/agents-provider-selector-layout.spec.ts (new)