---
id: AC-511
title: Provider launch metadata 与 transcript search 通过能力分派
status: draft
kind: criterion
goal: GOAL-063
criterion: npx tsx --test
  server/modules/providers/tests/provider-launch-search-owner.test.ts
expect: The focused contract test passes and proves provider-owned launch
  metadata and transcript search parsing are selected through declared
  capabilities, with Agy profile binding preserved, unsupported providers
  handled explicitly, and no provider-name dispatch added to shared callers.
origin: "GOAL-063 architecture plan task 3: move Agy launch/profile metadata and
  provider-specific conversation search parsing behind provider capabilities."
---
