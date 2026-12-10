---
id: codebuddy-image-prompt-blocks
title: codebuddy resident 图片投递：把 options.images 变为 ACP image block，并接通 ViewImage 策略
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-resident-apply-selection
---
## Proposal

现状：codebuddy 的能力表声明 `supportsImages: true`（`server/modules/providers/services/provider-capabilities.service.ts:341`，依据是 proposal §2.1 的真实图片轮、`initialize.promptCapabilities.image` 与 17/17 模型 `_meta.supportsImages`），前端据此允许附图；但 resident driver 的 prompt 永远只有 `[{type:'text', text: turn.command}]`（`server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:563-566`），`server/modules/providers/list/codebuddy/` 全目录没有 `images` 引用。结果是用户附的图片被静默丢弃，能力表在撒谎。

实测契约（proposal §2.1/§2.6）：把图片作为 `{type:'image', mimeType, data:<base64>}` content block 与文字一起发给 `session/prompt` 可以真的进模型；图片轮会先触发一次 `codebuddy.ai/toolName:"ViewImage"` 的权限请求，`autoAllowViewImage` 策略已在 `codebuddy-permission-bridge.ts` 存在但 CodeBuddy provider 没接线（默认 false）。本任务把图片投递接通，并把 ViewImage 的放行策略显式化。

实现边界：复用 `server/shared/attachments/image-attachments.ts` 的 `normalizeImageDescriptors` / `resolveImageAbsolutePath` / `isAllowedImageSourcePath` / `resolveImageMediaType`，只允许读取上传根内的图片；空命令时允许只发图片、不产生空 text block；超过大小上限或路径非法时在 prompt 之前给出可见错误，不静默降级为纯文本。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m3-permission-bridge`（done）不同：M3 只建 ViewImage 权限策略与三选项映射；本条负责把图片真正放进 prompt。
- 与 `codebuddy-provider-m4-frontend-capabilities`（done）不同：M4 只落 `supportsImages:true` 与附件入口；本条让 resident 路径兑现该能力。
- 与 Claude/Codex 的图片路径同机制但不同 provider；不复用它们的 prompt 构造函数，只复用 shared attachments 的路径/类型解析。

## AC

- [ ] fake ACP 图片臂：`turn.options.images=[{path:<tmp png>,mimeType:'image/png'}]`；断言 `session/prompt.params.prompt` 同时含一个 `{type:'text'}` 与一个 `{type:'image',mimeType:'image/png',data:<base64>}`，base64 解码后与文件字节逐字相等；没有图片时 prompt 只有 text。
- [ ] 空命令臂：`command=''` 且只有一张图片时，prompt 不包含空 text block（或明确允许的空文本语义），但 image block 存在；fake 回 `end_turn`。
- [ ] ViewImage 策略臂：`autoAllowViewImage=true` 时 fake 的 ViewImage 请求不出卡、回答 allow、写审计事件 `permission.view_image_auto_allowed`；`false` 且 `connectedClientCount=0` 时走 unattended reject；`false` 且 connected=1 时走客户端卡（测试客户端 allow）。在 `bypassPermissions` 模式下断言根本没有 ViewImage 请求。
- [ ] 失败臂：路径不在上传根、mime 不受支持、或超过大小上限时，prompt 之前写可见 `kind:'error'`（含 code），不发送 `session/prompt`，不把图片静默丢掉。
- [ ] provider 接线：`CodebuddyProvider` 把 `autoAllowViewImage` 明确传给 host driver（默认值写清楚：若产品选择 resident 自动放行，默认 true；否则 false 并在设置里可开），并在能力注释里说明这一产品决策。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-image-prompt.test.ts server/modules/providers/tests/codebuddy-permission-bridge.test.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：删掉 image block 组装，AC1/AC2 必须红；恢复后全绿。

## DoD

真实 codebuddy 2.190.0 + 真实 app：在 codebuddy 会话里附一张 40×40 纯色 PNG，发送“这张图是什么颜色”；模型必须回答正确颜色（证明图片真的进模型），页面显示附件；`default` 模式下观察并记录 ViewImage 审批（若策略为 auto，则记录审计事件）；`bypassPermissions` 模式下不应出现任何审批。把原图、页面截图、ACP prompt 帧（脱敏后）与 CLI 日志贴进 Evidence。仅 fake 绿不算达成。

## Touches

- tasks/codebuddy-image-prompt-blocks.md (self)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/shared/attachments/image-attachments.ts
- server/modules/providers/tests/codebuddy-image-prompt.test.ts (new)
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
