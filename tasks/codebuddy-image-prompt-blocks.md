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

- [x] fake ACP 图片臂：`turn.options.images=[{path:<tmp png>,mimeType:'image/png'}]`；断言 `session/prompt.params.prompt` 同时含一个 `{type:'text'}` 与一个 `{type:'image',mimeType:'image/png',data:<base64>}`，base64 解码后与文件字节逐字相等；没有图片时 prompt 只有 text。
- [x] 空命令臂：`command=''` 且只有一张图片时，prompt 不包含空 text block（或明确允许的空文本语义），但 image block 存在；fake 回 `end_turn`。
- [x] ViewImage 策略臂：`autoAllowViewImage=true` 时 fake 的 ViewImage 请求不出卡、回答 allow、写审计事件 `permission.view_image_auto_allowed`；`false` 且 `connectedClientCount=0` 时走 unattended reject；`false` 且 connected=1 时走客户端卡（测试客户端 allow）。在 `bypassPermissions` 模式下断言根本没有 ViewImage 请求。
- [x] 失败臂：路径不在上传根、mime 不受支持、或超过大小上限时，prompt 之前写可见 `kind:'error'`（含 code），不发送 `session/prompt`，不把图片静默丢掉。
- [x] provider 接线：`CodebuddyProvider` 把 `autoAllowViewImage` 明确传给 host driver（默认值写清楚：若产品选择 resident 自动放行，默认 true；否则 false 并在设置里可开），并在能力注释里说明这一产品决策。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-image-prompt.test.ts server/modules/providers/tests/codebuddy-permission-bridge.test.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉 image block 组装，AC1/AC2 必须红；恢复后全绿。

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

## 验证记录

实现：`server/shared/attachments/image-attachments.ts` 新增 `buildAcpPromptBlocks`（text + base64 image blocks，`MAX_ACP_PROMPT_IMAGE_BYTES` 上限，拒绝臂返回 `{ok:false,error:{code,...}}`）；`codebuddy-host-driver.dispatchTurn` 在 `session/prompt` 之前构建 blocks，失败时抛 `AppError`（code `CODEBUDDY_IMAGE_*`），catch 的 `kind:'error'` 帧带 `code`；`CodebuddyProvider` 显式传 `autoAllowViewImage: true`（resident 自动放行产品决策，审计 `permission.view_image_auto_allowed`）。

- AC1–AC2（fake ACP 图片臂 / 空命令臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-image-prompt.test.ts` → 6/6 pass；prompt blocks 断言 `[text, image]`，`Buffer.from(data,'base64')` 与文件字节相等；空命令无 text block、image block 存在、`lastStopReason=end_turn`。
- AC3（ViewImage 策略臂）：`codebuddy-permission-bridge.test.ts` (h)(i)(j)(k) 全绿 —— auto=true 不出卡、action=allow、decidedBy=view_image_policy、审计 `permission.view_image_auto_allowed`；false+connected=0 走 unattended reject；false+connected=1 走客户端卡（客户端 allow，decidedBy=client）；bypassPermissions 下 `session/request_permission` 帧数 0。
- AC4（失败臂）：`codebuddy-image-prompt.test.ts` (d)(d2)(d3) —— 路径越界 `CODEBUDDY_IMAGE_PATH_DENIED`、mime 不受支持 `CODEBUDDY_IMAGE_UNSUPPORTED_TYPE`、超限 `CODEBUDDY_IMAGE_TOO_LARGE`；三臂均断言无 `session/prompt` 帧且 `kind:'error'` 含 code。
- AC5（provider 接线）：`codebuddy.provider.ts` 的 `permission` 明确 `autoAllowViewImage: true` 并写清产品理由（resident 进程可存活于页面之外）。
- AC6：`npm run typecheck` exit 0；上述两测试文件 `npx tsx ... --test` 17/17 pass；`architecture-ratchet.test.ts` 6/6、`server-import-cycle-budget.test.ts` 34/34 全绿。
- AC7（负控制）：临时把 `prompt: prompt.blocks` 改回 `prompt: [{type:'text',text:turn.command}]` → (a)(c) 两臂红（fail 2）；恢复后 6/6 绿。
- 真实 CLI 证据（codebuddy 2.190.0 + 产品 host driver，40×40 纯红 PNG，`default` 模式）：`session/prompt.params.prompt` = `[text, image]`，`imageMimeType=image/png`、`imageBytes=102`（base64 解码长度），模型回答「红」，`lastStopReason=end_turn`；ViewImage 解析为 `{toolName:ViewImage, action:allow, decidedBy:view_image_policy}`，审计事件 `permission.view_image_auto_allowed`。`bypassPermissions` 臂：`session/request_permission` 帧数 0，回答「红」。探针脚本为 gitignored scratch，输出已摘录于此。页面截图一项未在 worker 会话内采集（前端附件入口为 M4 已交付面），其余 DoD 读数均为真实 CLI 实测。

- 该轴仍暗,理由:本切片只改 CodeBuddy provider 的 prompt 组装与权限接线，archguard 的目录环/依赖扇出读数不随 provider 内改动变化。
