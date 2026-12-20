---
id: gap-shared-instance-mcp-device-flow
title: Replace the loopback browser handoff with a server-mediated MCP device flow
status: done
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
The completed `gap-shared-instance-headless-browser-session` supplies a short-lived role-bound grant and normal cookie exchange, and `gap-shared-instance-live-mcp-browser-session` added a real isolated MCP runner. Its current live authorization transport, however, starts a two-minute intake on `127.0.0.1` and asks a signed-in browser to POST the ticket there. When the runner is on the remote Cloudpit development host and the user's browser is on another machine, their loopback addresses are different; the workflow therefore requires SSH port forwarding and can expire during ordinary development work. Extending the intake timeout or retrying does not fix that topology. Replace only this live ticket-delivery mechanism with a server-mediated Device Authorization Grant flow: the runner polls the selected public HTTPS origin; the user opens a same-origin authorization page in their already-signed-in browser, enters a short user code and explicitly approves the displayed target and read-only intent. The target user and role are bound from the approving shared-instance principal; no legacy JWT and no dedicated persistent test account.

<!-- dedup-ref --> This is a mechanism redesign, kept separate from done `gap-shared-instance-live-mcp-browser-session` (which supplies the initial loopback live mode) and done `gap-shared-instance-headless-browser-session` (which supplies the role-bound ticket/cookie primitive). It shares files with ready `gap-shared-instance-app-ui-rest-parity` and todo `gap-durable-command-receipt-control-wiring`, but those have unrelated UI parity/receipt scopes; Quay Touches serializes the contract/inventory edits.

## Plan
1. Add a bounded device-authorization request service/store: the runner receives a high-entropy private device code plus a separate human-entered user code, verification URI, expiry and polling interval. Store hashes only for secrets/codes where appropriate; rate-limit starts, user-code attempts and polling; return pending/slow_down/denied/expired/approved states; allow one approval and one token retrieval only. Never create a persistent user.
2. Add a same-origin authorization surface protected by the user's ordinary shared-instance cookie and CSRF. It validates the user code, displays the exact target origin, requested session path, issuing account/role and read-only default, and requires explicit approve or deny. Approval binds account id, role and session_version from the live principal; no request field may choose another identity or elevate role.
3. Replace the `--live` runner's loopback intake with polling over HTTPS to the explicitly configured target origin. On approval, mint/retrieve the existing short-lived one-time role-bound browser-session grant and exchange it directly to a normal HttpOnly cookie, then launch a fresh isolated Playwright MCP profile. Keep all ticket/device secrets out of URLs, argv, process listings, environment, MCP JSON-RPC, stdout/stderr, logs and persisted evidence; ensure pending requests can be denied/revoked and every local profile/temp file is removed on every exit path.
4. Preserve public read-only policy: only page/REST safe reads and WS subscription/read frames pass by default; block writes before dispatch. Any optional operation requires a named method/path/frame allowlist and per-run confirmation. Add server/UI/runner tests over throwaway DBs, update the public operating docs and redacted evidence checker/artifact.

## AC
- [x] A focused server/UI suite (`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-browser-session.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/websocket/tests/shared-instance-wiring.test.ts`, plus `npx vitest run src/modules/auth/tests/browserSessionDeviceAuthorization.test.tsx`) exits 0; on a throwaway DB, Reader/Writer/Owner can each create their own device request, the approving browser UI shows the exact origin/session/role/read-only intent, approval binds only the current principal, and denial/expired/wrong-user/role-or-session-version-change requests cannot produce a cookie.
- [x] Server lifecycle tests prove device secret and user-code storage is hash-only, short-lived (bounded to 15 minutes), rate-limited, poll-interval compliant, single-approval/single-consumption and replay-safe; pending → approved/denied/expired transitions are atomic; disabled accounts and role/session-version changes refuse; no device secret, grant ticket, cookie, CSRF or password is emitted to captured logs.
- [x] A real Playwright MCP JSON-RPC integration run against an HTTPS fixture origin and throwaway DB proves the runner uses only HTTPS polling (no loopback intake or SSH tunnel), a user code approval results in the issued role's normal `/api/shared-instance/session` principal, the requested seeded session opens, and `/ws` upgrades 101 without query credentials. Test MCP handshake and required browser tool calls; cover Reader/Writer/Owner with fixtures only, no production DB or persistent test account.
- [x] Runner behavior tests prove pending authorization does not fail after two minutes: a test clock may advance beyond 120 seconds but before configured device expiry, and successful approval still completes. Wrong/expired/denied codes terminate with stable outcomes; polling respects `slow_down` and a bounded overall expiry.
- [x] Public read-only defaults permit safe GET/HEAD/OPTIONS and WS read/subscription frames but block every non-safe request and write frame before the handler; verify writes reached no handler. Any optional exact-method/path opt-in requires current-run user confirmation; no blanket write mode exists.
- [x] `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence <device-flow-artifact>` exits 0 for a redacted fixture and rejects secret-bearing, wrong-role, non-HTTPS, loopback-intake, missing-MCP-handshake, missing-101, write-executed or uncleared-profile artifacts. Existing `--acceptance` and `--check-evidence` behavior remains green.
- [x] On the deployed public origin, the user opens the verification page while already signed in, approves the runner's displayed request, and the runner reaches their requested current session and completes a read-only page read plus cookie-authenticated WS 101; capture role/path/status/MCP handshake only, no secrets or user content. This specific run requires the user's active browser and is not executable by an unauthenticated worker（待外部）.
- [x] `node scripts/shared-instance/entry-audit.mjs --check`, `node scripts/shared-instance/security-audit.mjs --check`, `npm run typecheck`, and `git diff --check` all exit 0; existing role-bound handoff isolated acceptance remains green.

## DoD
A developer starts the runner with a chosen public HTTPS origin and session path, then needs no SSH forwarding, browser-to-server loopback, pasted token, or two-minute timing race: they open the printed verification URI in their already-logged-in browser, enter the user code, see the origin/session/current role/read-only scope and approve, and the isolated headless Playwright MCP reaches that current session and opens a cookie-authenticated WebSocket as the same current role. Public access is read-only by default. All development security/role tests use throwaway DBs only, leave no persistent account, store only hashes for device secrets, and clean profiles/temp data after success or failure.

## Evidence

Live public-origin device-flow run, 2026-12-21, after deploying develop build `710d8178d36f`:

- Command: `node scripts/shared-instance/mcp-browser-session.mjs --live --origin https://dev-yaleh-72f1.cloudpit.dev --session-path /session/8f5f8e6b-fc59-4e51-be91-e80a96234c92 --out /tmp/cloudpit-device-flow-live.json`
- Runner output: `origin=https://dev-yaleh-72f1.cloudpit.dev role=owner session=/session/8f5f8e6b-fc59-4e51-be91-e80a96234c92 ws=101 polls=20 blocked=POST/PUT/PATCH/DELETE`; exit 0.
- `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence /tmp/cloudpit-device-flow-live.json` exit 0, `device-flow evidence ok: origin=https://dev-yaleh-72f1.cloudpit.dev role=owner session=/session/8f5f8e6b-fc59-4e51-be91-e80a96234c92 ws=101 transport=https-polling`.
- Artifact SHA-256: `0698df28c7d42230caa675c3c3beda31b5fee6dde65d822f2345036bd7d4115a` (private runner output, not committed).
- Readings: session page 200; `/api/shared-instance/session` 200 with `role=owner`; `/ws` upgraded 101 with no token query; `deviceFlow.transport=https-polling`, `loopbackIntake=false`, `sshTunnelRequired=false`, `approvedOnce=true`, `intervalMs=5000`; `readOnly.default=true`, `writesReachedHandler=0`, `executedWrites=[]`; real Playwright MCP stdio handshake with `browser_navigate` and `browser_evaluate`; isolated profile and temp root removed; `errors=null`.
- The user approved the request in their already-signed-in browser; no SSH tunnel and no loopback intake were used.

## Touches
- tasks/gap-shared-instance-mcp-device-flow.md
- server/modules/auth/shared-instance-browser-session.routes.ts
- server/modules/auth/auth.routes.ts
- server/modules/auth/shared-instance/browser-session-handoff.ts
- server/modules/auth/shared-instance/browser-session-grants.store.ts
- server/modules/auth/shared-instance/browser-session-device-flow.ts (new)
- server/modules/auth/shared-instance/browser-session-device-contract.ts (new)
- server/modules/auth/shared-instance/browser-session-device-requests.store.ts (new)
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/self-service-operations.ts
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/database/shared-instance-grants.schema.ts
- src/App.tsx
- src/modules/auth/index.ts
- src/modules/auth/BrowserSessionDeviceAuthorization.tsx (new)
- src/modules/auth/tests/browserSessionDeviceAuthorization.test.tsx (new)
- server/modules/auth/tests/shared-instance-browser-session.test.ts
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/shared-instance/mcp-browser-session.mjs
- scripts/shared-instance/tests/mcp-browser-session.test.mjs
- scripts/suite-duration-baseline.tsv
- docs/security/shared-instance.md
- docs/evidence/shared-instance-headless-browser-session/device-flow-latest.json

## ADR-007 dark-axis record
- L_D architecture-ratchet lineBudget total=312780 pinned=312780 newFileLimit=260 burnDownPerRound=1000 (only-falls; every new file ≤260 lines)
