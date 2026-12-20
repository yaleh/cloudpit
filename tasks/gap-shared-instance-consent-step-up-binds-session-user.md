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

- [ ] AC1 the request body's username cannot select the verified account: the verifier receives `authenticatedUsername(req)`, and `verified.userId !== authenticatedUserId(req)` is refused 401 `invalid_credentials` with zero `provider.authorize` calls and no `oauth_authorization_codes` row.
- [ ] AC2 real-HTTP route evidence: session user 1 + verifier returning userId 2 -> 401, no code; session 1 + verifier userId 1 -> 200 and a code; `body.username='owner'` with the session user's correct password reaches the verifier with the session username and returns 200; empty password -> 401. Record statuses and the usernames the fake verifier observed.
- [ ] AC3 real shared-instance request/browser (after the sibling inventory classification): a Writer session posting a write-scope allow with the Owner username+password is refused 401 and adds no code; the same Writer with its own password succeeds. Record the status, `authorize` call count and code row count.
- [ ] AC4 rate-limit behavior is unchanged: 10 failures per source per 15 minutes; the 11th is 429 even with a correct password; a same-user success resets that source's bucket; a read-only allow with no password still needs no verifier.
- [ ] AC5 `oauth-consent.routes.ts` line count does not rise; typecheck, lint and focused tests exit 0. Evidence from an isolated shared-instance instance; no production restart.

## DoD

A shared-instance session can only satisfy the write-scope step-up with the same account's credentials; another account's valid credentials are refused before any code is minted. The read-only no-password path and the per-source rate limit are unchanged.

## Touches

- tasks/gap-shared-instance-consent-step-up-binds-session-user.md
- server/modules/oauth/oauth-consent.routes.ts
- server/modules/oauth/tests/oauth-consent-ratelimit.test.ts
- e2e/shared-instance-ui-rest-residuals.spec.ts
