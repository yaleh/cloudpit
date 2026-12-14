---
id: THSR-001
title: "Task-history report: provider snapshot and deterministic baseline"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-500
---
## Proposal

Add the first executable layer of the task-history comparison report: a read-only Quay provider adapter that automatically selects the configured time window, resolves explicit dependency closure, freezes normalized task inputs with stable hashes, and emits a deterministic mechanical baseline. Keep it independent of any model call or Cockpit UI so its inputs and replay behavior can be audited.

## Plan

Inspect the current Quay task ABI and native provider capabilities, then implement the narrowest read-only list/get or event-time support required. Define a versioned manifest containing query time, window, task IDs, normalized objects, content hashes, dependency closure, time-source metadata, read errors, and truncation. Add a deterministic baseline command and offline replay path. Exercise the repository's real task fixture set, including a repeated snapshot hash check, explicit dependency closure, no-event-time and truncation cases, and a test that proves task source files remain unchanged.

## AC

- [ ] The command discovers eligible tasks without a hand-picked ID list and includes each selected task's explicit dependency closure.
- [ ] Two reads of unchanged task content produce the same snapshot hash; replay from the frozen manifest produces the same baseline without rereading mutable tasks.
- [ ] Baseline JSON includes status counts, labels, explicit dependencies, timestamp source, and explicit incomplete-input/read-error metadata where applicable.
- [ ] Automated tests verify the task source remains read-only and cover missing history timestamps, truncation, and malformed/read-failed input.

## DoD

Provide the real CLI invocation and its output for the frozen 10-task comparison set, including the 9-done/1-needs-human baseline and the Agent Teams explicit dependency edge. Record the repeated snapshot hash and replay result, run focused tests with their exact commands, and preserve all task files byte-for-byte. The stage ships no model provider, semantic output, task-state writer, or Cockpit UI.

## Touches

- tasks/THSR-001.md