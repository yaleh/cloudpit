---
id: AC-516
title: Provider 的 launch metadata 与 conversation search 作为 IProvider facet 挂载
status: draft
kind: criterion
goal: GOAL-064
criterion: npx tsx --test
  server/modules/providers/tests/provider-registration-single-surface.test.ts
expect: 裸命令 exit 0：每个已注册 provider 的 launch metadata、conversation search、artifact
  strategy 与 hostDriver 都来自该 provider 自身对象；共享模块不再有 PROVIDER_LAUNCH_METADATA /
  PROVIDER_CONVERSATION_SEARCH 冻结表；provider-launch-search-owner.test.ts 与
  import-cycle 判据保持绿。
origin: GOAL-064 只读复核：resident-launch-options.service.ts:96 与
  session-conversations-search.service.ts:1180 仍是共享冻结表，buildProviderDescriptor
  读取静态 PROVIDER_CAPABILITIES，新增 provider 需要改 union、registry 与两张表；07 的
  ProviderAdapter 声明了 conversationSearch?/launchPolicy? 可选 strategy，实际只有
  artifacts 是 facet。
---
