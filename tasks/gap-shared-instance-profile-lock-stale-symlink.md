---
id: gap-shared-instance-profile-lock-stale-symlink
title: Persist injector must treat a dangling Chromium singleton lock as stale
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
`scripts/shared-instance/persistent-profile.mjs` decides whether a Playwright profile is held by a running browser with `existsSync` on the three Chromium singleton entries. That probe is wrong for the way Chromium writes them: `SingletonLock` is a symlink whose *target text* is `<hostname>-<pid>`, not a real path, so `existsSync` follows it and reports false whenever the link dangles; the code then falls through to `SingletonSocket` / `SingletonCookie`, whose leftover paths still exist, and refuses with `PROFILE_IN_USE`. The live persist run hit exactly this: a `SingletonLock → VM-16-5-ubuntu-1852857` (pid dead), a dead `SingletonSocket` with zero listeners and no Chrome process anywhere produced `PROFILE_IN_USE` and blocked a valid seven-day injection until the three stale links were deleted by hand.

Decide "in use" from the lock itself, not from path existence: `lstat` the lock, parse its target as `<hostname>-<pid>`, and treat the profile as held only when that pid is alive (plus, conservatively, when the entry exists but cannot be parsed). A dangling lock and its socket/cookie leftovers are stale and must not block injection; the injector still must not delete or rewrite any lock file, and a genuinely live holder must still be refused.

## Plan
1. Replace the `existsSync(SingletonLock)` probe with a non-following `lstatSync` probe (ENOENT is "absent"), and use the parsed pid's liveness as the only positive signal; an unparseable existing lock stays a conservative refusal.
2. Stop treating `SingletonSocket` / `SingletonCookie` presence alone as "in use": they are meaningful only alongside a live `SingletonLock`. If desired, probe the socket path for a listener, but never refuse on a dangling file.
3. Keep the no-delete/no-rewrite rule: the injector never removes lock artifacts; Chromium cleans its own stale ones on launch.
4. Tests over throwaway profiles: (a) a profile pre-seeded with a dangling `SingletonLock` for a dead pid plus `SingletonSocket`/`SingletonCookie` symlinks accepts an injection and reads the cookie back with the expected attributes; (b) a live persistent context holding the profile still refuses `PROFILE_IN_USE` and leaves it readable; (c) an existing but unparseable lock still refuses. Keep the existing persist-path arms and the no-secret capture green.
5. Update the persist-mode paragraph in `docs/security/shared-instance.md` so the unlock instructions say a stale trio no longer needs manual removal and a live MCP server/browser still must be stopped first.

## AC
- [x] `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs` exits 0 with the new arms: a throwaway profile carrying a dangling `SingletonLock` (dead pid) and stale `SingletonSocket`/`SingletonCookie` links injects successfully and reads the cookie back with `httpOnly`, `secure`, `sameSite=Strict` and the expected expiry; a profile held by a launched persistent context still refuses with `PROFILE_IN_USE` and remains readable; an unparseable existing lock still refuses.
- [x] The runner's `--persist-profile` path over the isolated fixture succeeds end-to-end from a profile pre-seeded with the stale trio (approval → exchange → inject → read-back), the artifact records `profilePersisted`/expiry only and contains no cookie value, and `--check-evidence` still rejects a secret-bearing artifact.
- [ ] A real seven-day live persist run against the deployed public origin completes from a stale-lock profile without any manual file deletion; the approved cookie reads back with `expires` about seven days out and `GET /api/shared-instance/session` answers 200（待外部）.
- [x] `npm run typecheck` and `git diff --check` exit 0; the existing `--acceptance` run and the committed evidence artifacts remain green.
- [x] `docs/security/shared-instance.md` states that a dangling lock and its socket/cookie leftovers are stale and need no manual removal, while a live MCP server/browser must still be stopped before the persist run.

## DoD
A developer runs the persist mode against a profile left behind by an earlier browser that died without cleaning up. The runner recognizes the dead lock, does not ask for manual file deletion, injects the seven-day cookie and verifies it; a profile actually held by a running browser is still refused with `PROFILE_IN_USE` and never modified. No lock file is deleted or rewritten by the injector, and no cookie value appears in output, artifacts or logs.

## Touches
- tasks/gap-shared-instance-profile-lock-stale-symlink.md
- scripts/shared-instance/persistent-profile.mjs
- scripts/shared-instance/tests/mcp-browser-session.test.mjs
- docs/security/shared-instance.md

## ADR-007
该轴仍暗,理由:本任务为持久 profile 锁判定缺陷修复与文档精确化，未触及架构棘轮/archguard 轴，无需该读数。
