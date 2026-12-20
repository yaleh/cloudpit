---
id: gap-shared-instance-live-mcp-browser-session
title: Drive an isolated headless MCP browser against a user-authorized live
  shared-instance origin
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
---
## Proposal
The completed `gap-shared-instance-headless-browser-session` provides a one-time role-bound grant, exchange to a short-lived ordinary HttpOnly session cookie, and a real isolated Playwright MCP acceptance over a throwaway SQLite DB. The deployed routes are present, but `scripts/shared-instance/mcp-browser-session.mjs` currently supports only `--acceptance` and `--check-evidence`; it cannot connect the isolated MCP browser to an explicitly selected live public shared-instance origin using a grant issued from the user's already-authenticated browser. The deliverable is a safe live-origin mode, not a dedicated account and not a legacy JWT path. The actual public-origin mode must default to read-only, keep the ticket/cookie/CSRF out of command-line arguments, URLs, environment dumps, MCP tool arguments, stdout, logs, and persisted evidence, and preserve the issuing user's exact role.

<!-- dedup-ref --> Kept separate from completed `gap-shared-instance-headless-browser-session`: that task ships the server handoff primitive and isolated throwaway-DB acceptance; this task adds live-origin connection and transfer of a user-issued grant. The runner also touches `docs/security/shared-instance.md`, shared by `gap-shared-instance-app-ui-rest-parity`, `gap-shared-instance-oauth-consent-and-app-surfaces-inventory`, `gap-shared-instance-settings-rest-parity`, and `goal-multiuser-default-migration-adr`; these have different deliverables, so keep this task separate and let Touches serialize the documentation edits.

## Plan
1. Extend `mcp-browser-session.mjs` with an explicit `--live --origin <https-origin> --session-path <path>` mode. Normalize and validate the exact HTTPS origin (reject credentials, paths, query, fragment, HTTP, and unsupported/untrusted hosts); never infer a target from an untrusted ticket or browser page. Preserve existing `--acceptance` behavior.
2. Implement a one-run, one-use secure handoff channel from the user's same-origin authenticated browser to the local runner. The runner binds only to loopback, uses a high-entropy per-run challenge, accepts only the explicitly selected public Origin and exactly one ticket, expires promptly, and closes the intake immediately. If the implementation uses a private ticket file instead, enforce owner-only 0600 permissions, atomic create, no argv/env/stdout, and unlink in all completion/failure paths. The ticket itself must never transit MCP JSON-RPC or page URLs; the runner performs the HTTPS exchange directly and hands only the short-lived cookie plus tab CSRF copy to its fresh isolated MCP profile.
3. Make public-page inspection read-only by default: block non-safe REST methods and mutating browser/UI actions before dispatch, and deny WS write frames; permit only navigation, reads, and WS subscription/read frames. If an operation is explicitly enabled, require a named method/path allowlist and per-run user confirmation; never provide a blanket write switch.
4. Extend the shipped MCP JSON-RPC harness/tests and evidence checker to cover live mode with a test HTTPS origin backed by a throwaway DB. Exercise Reader/Writer/Owner authorization and negative controls without persistent accounts or production data. Document the public-browser operator flow and cleanup.

## AC
- [x] `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs` exits 0 and covers the `--live` CLI contract: exact HTTPS origin/path validation; unknown/untrusted-origin rejection; an isolated Playwright MCP profile; and unchanged `--acceptance` / `--check-evidence` behavior.
- [x] A live-mode integration test against an HTTPS test origin backed by a throwaway DB provisions Reader/Writer/Owner only in that DB, receives each role's own signed-in grant through the secure intake, exchanges it directly with the selected origin, and uses an actual Playwright MCP JSON-RPC handshake/tool call. Each role's `/session/<test-id>` navigation and `/api/shared-instance/session` identity report match the issuing role; the app `/ws` handshake is HTTP 101 with no token query. No production DB, live account, or persistent test account is used.
- [x] Secure-transfer positive/negative tests prove the loopback intake binds only `127.0.0.1`, accepts the exact allowlisted browser Origin and matching per-run challenge once, rejects a foreign Origin, wrong challenge, replay, expiry, malformed ticket, and untrusted target before exchange, then closes the intake. Secret scans prove no raw ticket/cookie/CSRF/JWT/password is present in argv, URL, environment capture, stdout/stderr, MCP calls, logs, or evidence; any transient ticket file is 0600 and removed on success and error.
- [x] Public-origin read-only defaults are mechanically tested: GET/HEAD/OPTIONS and permitted WS read/subscription frames can proceed; every non-safe REST request and WS mutating frame is blocked before its server handler, with zero live writes. A specifically named opt-in operation, if implemented, must be impossible to invoke unless that exact method/path was confirmed for the current run.
- [x] The live evidence checker accepts a redacted artifact for this task and rejects artifacts with any credential, user-specific content, non-throwaway test database, role mismatch, failed MCP handshake, missing 101 WS, unexpected write, or a non-read-only default. `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence <artifact>` exits 0 for the positive fixture and nonzero for each negative fixture.
- [ ] In the user's already-authenticated browser at the explicitly selected deployed public origin, the user issues their own role-bound grant, the documented live runner reaches the requested current session and performs a real authorized read plus cookie-authenticated WS handshake; the run records only role/path/status/handshake facts and no user content or secrets. This live run can only be initiated with the user's current browser session and is not available to the executor without it（待外部）.
- [x] `node scripts/shared-instance/entry-audit.mjs --check`, `node scripts/shared-instance/security-audit.mjs --check`, `npm run typecheck`, and `git diff --check` exit 0; existing handoff isolated acceptance and its evidence checker remain green.

## DoD
A developer can connect a fresh isolated headless Playwright MCP browser to the exact public HTTPS shared-instance origin they selected, authorized as their own current account and role through the deployed one-time handoff. The runner must perform a real public-session read and cookie-authenticated WebSocket operation without putting any credential into MCP transcripts, URLs, argv, environment, logs, or persisted evidence. Public mode remains read-only by default; any permitted mutation requires one explicitly confirmed method/path. Reader/Writer/Owner behavior and all development security tests use throwaway DB data only, with no dedicated account left in production. Profile, temporary storage, receiver, and ticket are cleaned up on every exit path.

## Touches
- tasks/gap-shared-instance-live-mcp-browser-session.md
- scripts/shared-instance/mcp-browser-session.mjs
- scripts/shared-instance/tests/mcp-browser-session.test.mjs
- docs/security/shared-instance.md
- docs/evidence/shared-instance-headless-browser-session/live-origin-latest.json

## ADR-007 暗轴

该轴仍暗,理由:AC6 的真实公共 origin 运行只能由操作者自己的已登录浏览器发起，执行器不持有该会话；隔离 HTTPS 测试 origin 已对同一机制给出真实读数。

## Blocker

**2026-12-20T15:03:46.117Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/cli/tests/connector-cli.test.ts:   AssertionError [ERR_ASSERTION]: the fake binary echoed the token and the connector redacted it [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/modules/cli/tests/connector-cli.test.ts,static/lint changed=-]
- run_id：wk-prod-anchor
- session_id：ece8aafe-da94-40bd-8c95-24f50fd8f47b
