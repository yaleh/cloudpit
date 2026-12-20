---
id: gap-shared-instance-consent-step-up-binds-session-user
title: Shared-instance OAuth consent step-up must verify the session user's own
  credentials, not a body-selected username
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - security
  - auth
  - multi-user
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-oauth-consent-and-app-surfaces-inventory
---
## Proposal

In shared-instance mode the consent decision verifies `body.username ?? session username` and then mints the grant for `authenticatedUserId`; `CredentialVerificationResult.userId` is ignored. With multiple accounts, a stolen session cookie plus the attacker's own valid username/password satisfies the write-scope step-up for the victim's account. That is the AC-261 password-confirmation control bypassed by account mixing.

Fix in `server/modules/oauth/oauth-consent.routes.ts`:
- derive the confirmation username ONLY from `authenticatedUsername(req)` and ignore `body.username` (the SPA has no username field);
- require `verified.ok === true` AND `verified.userId === authenticatedUserId(req)` before `provider.authorize`;
- keep the change net line-neutral or negative (`oauth-consent.routes.ts` is grandfathered at 367 lines; the total may not rise).

## AC

- [x] AC1 the request body's username cannot select the verified account: the verifier receives `authenticatedUsername(req)`, and `verified.userId !== authenticatedUserId(req)` is refused 401 `invalid_credentials` with zero `provider.authorize` calls and no `oauth_authorization_codes` row.
- [x] AC2 real-HTTP route evidence: session user 1 + verifier returning userId 2 -> 401, no code; session 1 + verifier userId 1 -> 200 and a code; `body.username='owner'` with the session user's correct password reaches the verifier with the session username and returns 200; empty password -> 401. Record statuses and the usernames the fake verifier observed.
- [x] AC3 real shared-instance request/browser (after the sibling inventory classification): a Writer session posting a write-scope allow with the Owner username+password is refused 401 and adds no code; the same Writer with its own password succeeds. Record the status, `authorize` call count and code row count.
- [x] AC4 rate-limit behavior is unchanged: 10 failures per source per 15 minutes; the 11th is 429 even with a correct password; a same-user success resets that source's bucket; a read-only allow with no password still needs no verifier.
- [x] AC5 `oauth-consent.routes.ts` line count does not rise; typecheck, lint and focused tests exit 0. Evidence from an isolated shared-instance instance; no production restart.

## DoD

A shared-instance session can only satisfy the write-scope step-up with the same account's credentials; another account's valid credentials are refused before any code is minted. The read-only no-password path and the per-source rate limit are unchanged.

## Evidence

- AC1/AC2 focused real-HTTP route test (`server/modules/oauth/tests/oauth-consent-ratelimit.test.ts`, leg `(identity)`): session principal id 1 / username `writer-a`; the fake verifier returns `{ok:true,userId:2}` for the Owner's password and `{ok:true,userId:1}` for the Writer's. Readings: mixed Owner credentials -> 401 with `authorizeCalls=0`; own credential -> 200 and a code; `body.username='owner'` plus the own password -> 200; empty password -> 401 without reaching the verifier. The verifier observed usernames `["writer-a","writer-a","writer-a"]` only, so `body.username` never selected the account. 10/10 in the file pass.
- AC1 real route: `verified.userId=2` against `authenticatedUserId=1` answered 401 `invalid_credentials` and minted nothing; AC3's real shared-instance leg independently read `oauth_authorization_codes` delta 0 on the refused request.
- AC3 real isolated shared-instance (Playwright `e2e/shared-instance-ui-rest-residuals.spec.ts`, self-spawned server + Vite on private ports, four real browser sessions; the Owner is provisioned with a password distinct from the Writer's): the Writer session POSTs a write-scope (`cloudpit:navigate`) allow with `username:'owner'` + the Owner's password -> 401, `authorize` calls 0 (code-row delta 0); the same Writer with `username:'owner'` + its own password -> 200, `authorize` calls 1 (code-row delta 1). Spec `1 passed (27.2s)`; the existing consent/context/exchange/`/mcp` readings stay green.
- AC4 the existing legs (a)-(j) still pass 10/10: ten failures per source per 15 minutes, the eleventh 429 even with a correct password, a same-user success clears only its own source, and a read-only allow with no password mints a code and spends no budget.
- AC5 `oauth-consent.routes.ts` 367 lines before and after (net 0); `npm run typecheck` exit 0; `npm run lint` exit 0 with zero `: error `; focused `oauth-consent-ratelimit` 10/10, `oauth-consent-page` 16/16 and `oauth-flow.e2e` 1/1 all exit 0. Evidence came from the isolated instance the spec spawned; no production rebuild or restart.
- Registry bare-filename scan (`--check` and `--check-delta develop`) exits 1 only on its own missing known-sample/synthetic canaries in this tree (RED names `known-sample supervisor-bus-identity.sh` / `delta predicate canary failed`); no bare-filename violation is reported for the changed files, so it is not-evaluable here rather than a pass.
- Anti-drift Touches check: `ANTI-DRIFT OK ... 3 actual file(s), all within declared Touches (4 glob(s))`.

该轴仍暗,理由:in-file transport fix with no new module or import edge, so no architecture axis moved

## Touches

- tasks/gap-shared-instance-consent-step-up-binds-session-user.md
- server/modules/oauth/oauth-consent.routes.ts
- server/modules/oauth/tests/oauth-consent-ratelimit.test.ts
- e2e/shared-instance-ui-rest-residuals.spec.ts
