---
id: THSR-004
title: "Cockpit: present task-history semantic reports"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-002
  - THSR-003
goal_ac: AC-503
---
## Proposal

Integrate the latest successfully generated task-history semantic report into each Cockpit project view as the primary project-story surface, while preserving Quay as the authority for live task status and execution. The interface must make recent changes, evidence, unresolved human decisions, and report freshness/failure visible without presenting semantic interpretation as mechanical fact.

## Plan

Inspect the existing Cockpit project navigation and report data access patterns. Add a read-only report service that selects the latest successful run by project, exposes provenance and freshness/error metadata, and links cited task evidence to Quay. Update the project view to distinguish baseline facts from semantic claims, present open judgments with candidate interpretations, and expose stale/failed state. Preserve the previous successful run on generation failure and link to Quay's authoritative status surface. Follow repository frontend/backend module standards and UI verification requirements.

## AC

- [ ] A real Cockpit project view loads the latest successful report and presents recent developments, open items, and human judgments ahead of duplicate Quay dashboard detail.
- [ ] Mechanical facts and semantic interpretation are visibly distinguishable, with model/prompt/snapshot provenance available.
- [ ] Evidence references link to the relevant Quay task; no task/session association is guessed.
- [ ] Stale and failed generation states are visible; a failed refresh preserves the last successful report and links to authoritative Quay status.
- [ ] Focused UI scenario and real-browser visual verification cover project switching, evidence navigation, judgment visibility, and stale/failed states.

## DoD

Demonstrate the report in the running Cockpit with real project data, including one report-backed evidence navigation and one open judgment. Capture MCP browser screenshots in tmp/ and include them in task evidence. Run the available UI scenario runner and attach its JSON report and checkpoint screenshots. Record stale/failed fallback behavior, run focused frontend/backend tests, and leave Quay task status/data unchanged. No report generation logic or Quay status dashboard rewrite belongs in this stage.

## Touches

- tasks/THSR-004.md
