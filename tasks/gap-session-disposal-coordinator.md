---
id: gap-session-disposal-coordinator
title: Unify session disposal through execution ownership
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-capability-composition
goal_ac: AC-509
---
## Proposal
Single-session archive/delete and bulk maintenance currently enforce different protections around active runs and live hosts. Give the session execution owner one disposal command so every entry point applies the same lifecycle policy. Preserve the durable app session identity needed to report or recover from a failed close; do not erase Run or ProcessHost state by copying it into a second registry.

## Plan
Characterize idle, active per-run, resident-host, and host-close-failure behavior. Introduce the session-level disposal command and route both single and bulk paths through it. Define ordering for interruption, host unbind/close, transcript retention/deletion, database mutation, and closed-event publication. Inject the host/run collaborators through the existing composition boundary. Keep public routes and result semantics stable unless a focused contract test justifies a change.

## AC
- [ ] `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` exits 0 and proves single and bulk archive/delete use the same policy for idle, active per-run, resident-host, and close-failure cases.
- [ ] `npx tsx --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exits 0 and preserves the current resident/per-run lifecycle mode contract.
- [ ] `npm run typecheck` exits 0 after the disposal owner and its collaborators are wired.

## DoD
A real single-session and bulk disposal request both pass through the same session-level policy. Active runs and hosts cannot be silently stranded or deleted around; a failed host close retains enough session identity/state to recover or report the failure. The new contract test and existing lifecycle-mode test pass, and the task records exact commands and exit codes.

## Touches
- tasks/gap-session-disposal-coordinator.md
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/provider.routes.ts
- server/modules/session-hosts/session-host-manager.service.ts
- server/modules/providers/tests/session-disposal-coordinator.test.ts