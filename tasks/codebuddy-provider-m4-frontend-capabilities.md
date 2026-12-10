---
id: codebuddy-provider-m4-frontend-capabilities
title: codebuddy provider M4：能力矩阵落表、descriptor/logo/i18n 与 false 能力的 UI 缺席
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m3-permission-bridge
goal_ac: AC-491
---
## Proposal
本任务把 proposal §6 的能力矩阵逐字落成 `ProviderCapabilities`，并把前端可选面接通：`PROVIDER_ORDER`、descriptor、provider logo、12 个语言包、权限模式 picker。core principle 是「能力表是承诺，不是描述」：每个 true 都要有实测支撑，每个没测的都要留在 false 并写明是 not-evaluated，不能因为「看起来应该支持」而置 true。

三个具体陷阱。其一，`supportsCustomModels` 必须 false，因为 `session/set_model` 对 `no-such-model-xyz` 也照回 `{"modelId":"no-such-model-xyz"}`——回显不是接受，这条如果不钉住，将来一定会有人把它当「支持自定义模型」的证据。其二，`supportsSessionForking` 必须 false，虽然 CLI 的 `-r <old> --fork-session --session-id <new>` 实测可用，但那是 per-run 能力，resident 主路径下 ACP 的 `session/fork` 回 -32601；把它写成 true 会向 UI 承诺一个 `IProvider.fork` 并不存在的能力。其三，`supportsFiles` 必须 false：图片 block 已通，但 `type:"resource"` 之类的文件 block 未测，不能因为图片能发就推断附件能传。

`supportsImages` 反而是 true，且是三档齐的 measured：initialize 的 promptCapabilities.image、17 个模型全部 _meta.supportsImages、以及真实图片轮跑通（描述出了 40×40 纯红色方块，图片加问色回 Red）。

## Plan
1. `provider-capabilities.service.ts` 新增 codebuddy 分支，逐字段照 §6 表写值，并为每个 true 加一行注释指向 proposal 的 measured 出处。
2. `src/shared/constants.ts`：`PROVIDER_ORDER` 加 codebuddy；descriptor 声明 7 个权限模式与默认 default；加 `codebuddyPermissions`（与 `agyPermissions` 同级同形）；MCP scope 与 transport 表按 user scope 填；provider 名映射加两侧。
3. `src/shared/ui/logos/providerLogos.ts` 加 codebuddy 标识，保留原比例与无障碍名称。
4. 12 个 locale 文件补齐 provider 显示名与权限模式标签，不留缺键。
5. 让 false 的能力在 UI 上真的不出现：模型库不显示添加自定义模型、附件入口不出现、分叉菜单项不出现。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-frontend.test.ts` exit 0。
- [ ] 断言 codebuddy 的 capabilities 对象与 proposal §6 表逐字段相等（用快照或逐字段断言，任一处 drift 即红）；特别包含 supportsCustomModels、supportsSessionForking、supportsFiles 三项为 false，supportsImages 为 true。
- [ ] 权限模式 picker 能循环 7 个值且默认 default；把 plan 从枚举里删掉会让测试红。
- [ ] `PROVIDER_ORDER` 含 codebuddy 且顺序稳定；descriptor 的显示名与 logo 键存在。
- [ ] 12 个语言包全部含 codebuddy 的显示名与 7 个模式标签，缺任一键即红（按键名枚举断言，不靠肉眼）。
- [ ] 断言 UI 在 supportsCustomModels 为 false 时不渲染添加自定义模型入口（用渲染断言或组件级测试），而不是只断言能力位。
- [ ] `npm run typecheck` exit 0，`npm run lint` 对改动文件 exit 0。

## DoD
真实应用里能选中 codebuddy、能看到它的 7 个权限模式并切换、模型列表来自运行期目录、分叉与添加自定义模型的入口对 codebuddy 不存在；12 个语言包在切换语言后都不出现原始 key。能力表的每一格都能在 proposal §6 找到对应读数或明确的 not-evaluated 标注。仅「provider 能选中」不算达成。

## Touches
- tasks/codebuddy-provider-m4-frontend-capabilities.md
- server/modules/providers/services/provider-capabilities.service.ts
- src/shared/constants.ts
- src/shared/ui/logos/providerLogos.ts
- src/locales/en.json
- src/locales/zh-CN.json
- server/modules/providers/tests/codebuddy-frontend.test.ts (new)
- src/shared/tests/codebuddy-descriptor.test.ts (new)
