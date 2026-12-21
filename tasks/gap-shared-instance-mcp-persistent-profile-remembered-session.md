---
id: gap-shared-instance-mcp-persistent-profile-remembered-session
title: Write a remembered device-flow cookie into the persistent MCP browser profile
status: done
labels:
  - gap
  - shared-instance
  - auth
  - feature
parent: null
children: []
extra:
  schema: execution
---
## Proposal
The done `gap-shared-instance-device-flow-remembered-browser` can now mint a seven-day shared-instance cookie through the device flow, but `scripts/shared-instance/mcp-browser-session.mjs` only drives a throwaway isolated Playwright MCP profile: it exchanges the ticket, uses the cookie inside that profile, then deletes the profile on every exit path. The daily MCP browser therefore still starts signed out, and the only ways to give it a session today are copying the user's cookie or typing a password into a headless form. The seven-day device authorization is useless to the persistent profile until something writes the exchanged cookie into a named profile.

Add an explicit persist mode to the existing runner: after the user approves a remembered device request, exchange the ticket and inject the resulting HttpOnly cookie into a caller-named persistent Playwright profile with Playwright's `addCookies` on a persistent context, then close the context so the cookie is flushed to the profile. The cookie value travels only in process memory (exchange response → `addCookies`); it is never printed, passed in argv/environment, or written to an evidence artifact. A profile held by a running MCP server is refused with a stable message rather than corrupted.

<!-- dedup-ref --> This consumes, and does not re-implement, the lifetime tiers and device transport of done `gap-shared-instance-device-flow-remembered-browser` and `gap-shared-instance-mcp-device-flow`; it adds one write path (exchange result → named profile) plus its lock/consent documentation.

## Plan
1. Add `scripts/shared-instance/persistent-profile.mjs` (leaf, ≤260 lines) exporting `injectSessionCookie({ profileDir, origin, cookieName, cookieValue, expiresAt })`: validate the directory; detect a live Chromium singleton lock in it and refuse with a stable `PROFILE_IN_USE` error (no deleting or rewriting lock files); launch `chromium.launchPersistentContext(profileDir, { headless: true })`; `context.addCookies([{ name, value, url: origin, httpOnly: true, secure: true, sameSite: 'Strict', expires }])`; read the cookie back with `context.cookies(origin)` and verify name/expiry/attributes; close the context; return only `{ expiresAt, maxAgeSeconds }`. Never log or return the value.
2. Add `--persist-profile <dir>` to `mcp-browser-session.mjs`, valid only with `--live`. After the existing exchange succeeds, call the injector and record only `profilePersisted: true`, `cookieExpiresAt`, `maxAgeSeconds`, and the approval's `remembered` flag in the artifact. On a lock refusal, exit non-zero with the stable code plus the documented unlock steps (close the MCP browser / stop the MCP server, rerun); leave the profile untouched.
3. Keep the default isolated behaviour unchanged: without the flag the runner still builds a throwaway profile and deletes it; `--acceptance`, `--check-evidence`, and the read-only write-blocking rules are untouched. Extend the evidence checker to reject an artifact whose keys/values carry a cookie or a profile lock secret.
4. Tests over throwaway profiles and a throwaway database: inject into a fresh profile and reopen it to read the cookie back with the expected seven-day/ fifteen-minute expiry and attributes; hold the profile open with a launched context and assert the refusal leaves it readable; run a real `@playwright/mcp` stdio server with `--user-data-dir <throwaway profile>` after injection and assert `/api/shared-instance/session` 200, `/ws` 101, and no login wall; assert captured stdout/stderr and the artifact contain no cookie value.
5. Document in `docs/security/shared-instance.md`: how to find the MCP server's `--user-data-dir`, the consent (remember tick), the lock/restart procedure, the revocation paths (logout, session-version bump, account disable, seven-day expiry), and that this mode adds a cookie and changes no other profile state.

## AC
- [x] `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs` exits 0 with new arms proving: an injected cookie reads back from a reopened throwaway profile with `httpOnly`, `secure`, `sameSite=Strict` and the expected expiry; a profile currently held by a launched persistent context is refused with the stable `PROFILE_IN_USE` code and remains readable afterwards; captured stdout/stderr contain no cookie value.
- [x] The same test file proves the runner's `--persist-profile` path over the isolated fixture (throwaway database and throwaway profile): a remembered approval writes a cookie whose expiry is about seven days into the named profile, a standard approval writes about fifteen minutes, both are readable after the runner exits, and the artifact contains no cookie value while `--check-evidence` rejects an artifact that carries one.
- [x] A real `@playwright/mcp` stdio server launched with `--user-data-dir <throwaway profile>` after injection reaches `/api/shared-instance/session` with 200 for the approving role, upgrades `/ws` to 101, and opens the seeded session without the login wall; the same profile before injection shows the login wall.
- [x] Existing behaviour stays green: `node scripts/shared-instance/mcp-browser-session.mjs --acceptance` and the current `--live` run without the new flag are unchanged, the committed evidence artifacts still pass `--check-evidence`, and `npm run typecheck` plus `git diff --check` exit 0.
- [x] `docs/security/shared-instance.md` documents the persist mode, the profile-lock refusal and unlock steps, the remember consent, the revocation paths, and the no-secret rule for logs and evidence.
- [x] On the deployed public origin the user approves a remembered device request, the runner writes the cookie into the actual persistent MCP profile (`~/.cache/ms-playwright-mcp/mcp-chrome-<hash>`), and a freshly started MCP browser on that profile opens the session page without the login wall and remains signed in（待外部）.

## DoD
A developer runs the existing live device-flow runner with an explicit `--persist-profile <dir>` pointing at the MCP server's profile, approves the request with "remember this MCP browser" ticked in their already-signed-in browser, and the runner exchanges the ticket and writes the seven-day HttpOnly cookie into that profile without printing or recording it. Restarting the MCP server on that profile yields a browser that opens session pages signed in as the approving account, with no password, no copied cookie and no test account. A locked profile produces a stable refusal and no corruption. Logout, a session-version bump, an account disable or the seven-day expiry ends the session exactly as for a normal login.

## Verification
- AC1-AC5 evidenced by `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs` (25/25 pass), `node --import tsx scripts/shared-instance/mcp-browser-session.mjs --acceptance` (exit 0), `--check-evidence` on the three committed artifacts and on the new persist artifacts (exit 0), `npm run typecheck` (exit 0) and `git diff --check` (exit 0).
- 该轴仍暗,理由:本任务只改 scripts/shared-instance 的 MCP 浏览器 runner 与文档，未产生可测的架构图读数

## Evidence
Live persist run, 2026-12-21, against the deployed public origin after this task's scripts landed.

- Command: `node scripts/shared-instance/mcp-browser-session.mjs --live --origin https://dev-yaleh-72f1.cloudpit.dev --session-path /session/8f5f8e6b-fc59-4e51-be91-e80a96234c92 --persist-profile ~/.cache/ms-playwright-mcp/mcp-chrome-9eb4777 --out /tmp/remembered-persist.json`
- Runner output: `persist run: origin=https://dev-yaleh-72f1.cloudpit.dev role=owner session=/session/8f5f8e6b-fc59-4e51-be91-e80a96234c92 maxAgeSeconds=604800 remembered=true`; exit 0.
- Artifact `/tmp/remembered-persist.json` (private, not committed): `profilePersisted=true`, `maxAgeSeconds=604800`, `remembered=true`, `session.status=200`, `credentialHygiene` all true, `privateFile.mode=0600 removed=true`, `cleanup.tempRootRemoved=true`; no cookie/CSRF/ticket value present.
- Profile read-back (Playwright `launchPersistentContext` on the same dir): `cp_shared_session` present with `httpOnly=true`, `secure=true`, `sameSite=Strict`, `expires=2026-12-28T02:21:08Z` (seven days); `GET /api/shared-instance/session` answered 200 with `role=owner`; the seeded session page opened without a login wall.
- The user approved the device request with "Remember this MCP browser for 7 days" ticked.
- First attempt was refused `PROFILE_IN_USE` by a stale `SingletonLock`/`SingletonSocket`/`SingletonCookie` trio from a dead pid; after confirming no live holder (pid dead, no chrome, zero socket listeners) the stale links were removed and the rerun succeeded. The dangling-lock false positive is filed separately.

## Touches
- tasks/gap-shared-instance-mcp-persistent-profile-remembered-session.md
- scripts/shared-instance/mcp-browser-session.mjs
- scripts/shared-instance/persistent-profile.mjs (new)
- scripts/shared-instance/tests/mcp-browser-session.test.mjs
- docs/security/shared-instance.md
