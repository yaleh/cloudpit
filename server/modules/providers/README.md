# Providers Module Guide

This file documents the current provider contract in `server/modules/providers`.
Keep it current whenever provider wiring, skill discovery, or session sync
behavior changes. The goal is that a human or AI agent can add a new provider
without guessing which files need to move.

## Current Provider Shape

Every provider wrapper exposes seven required facets:

- `runtime`
- `models`
- `auth`
- `mcp`
- `skills`
- `sessions`
- `sessionSynchronizer`

These correspond to the shared interfaces in `server/shared/types/interfaces.ts`:

- `IProviderRuntime`
- `IProviderModels`
- `IProviderAuth`
- `IProviderMcp`
- `IProviderSkills`
- `IProviderSessions`
- `IProviderSessionSynchronizer`

Optional facets and provider-owned capabilities are declared beside the implementation and are
what shared callers dispatch through:

| Optional surface | Where it is declared | Who declares it today |
| --- | --- | --- |
| `hostDriver` (resident execution) | the provider implementation | claude, codex, agy, codebuddy, dsh |
| `settings` (a provider panel mounted by the settings module) | the provider implementation | codebuddy |
| `sessionSynchronizer.artifacts` (transcript roots, owner scope, artifact matching, indexing) | the synchronizer facet | dsh, opencode |
| launch/profile metadata strategy | `PROVIDER_LAUNCH_METADATA` in `services/resident-launch-options.service.ts` | agy |
| native transcript search strategy | `PROVIDER_CONVERSATION_SEARCH` in `services/sessions/session-conversations-search.service.ts` | claude, codex, agy |

The typed execution descriptor is the single source for "which lifecycle modes does this provider
serve": `providerRegistry.resolveProviderDescriptor(id)` pairs the capability row (from
`providerCapabilitiesService`) with the mounted host driver. `services/provider-descriptor-
consistency.test.ts` and `services/provider-runtime-contract.test.ts` keep the declaration, the
registered instance and the runtime in step.

The services that consume the required facets are:

- `providerModelsService`
- `providerAuthService`
- `providerMcpService`
- `providerSkillsService`
- `sessionsService`
- `sessionSynchronizerService`

Live execution is consumed through `providerRuntimeService`, which resolves the
provider-owned runtime through the same `providerRegistry` as every other facet.

Current provider ids in this repo are:

- `claude`
- `codex`
- `cursor`
- `opencode`
- `agy`
- `codebuddy`
- `dsh`

Those ids are mirrored in backend unions and frontend provider constants. If
adding a new provider, update every place that hardcodes this list.

## Dispatch rule: capabilities, not provider names

Shared orchestration must not branch on a provider id. When a behaviour differs per provider,
declare it as a registered strategy (or an optional facet) and let the shared caller ask the
registry. The shared files the ownership goal rewrote — `provider.routes.ts`,
`resident-launch-options.service.ts`, `session-conversations-search.service.ts`,
`session-synchronizer.service.ts` and `sessions-watcher.service.ts` — carry **no** provider-name
branch today except the explicit DSH ownership checks (`session.provider !== 'dsh'`,
`provider === 'dsh'`). Those DSH checks are security/tenant policy and must stay explicit; they are
not provider variation.

The architecture ratchet pins this: `server/shared/tests/architecture-ratchet.test.ts` reds any
provider-name branch in a file outside its committed census, and
`server/shared/tests/provider-session-ownership-architecture.test.ts` asserts both that the five
files above only fell (13 → 2 pinned branches, both DSH) and that a synthetic branch in a shared
file is caught while the same text in a provider-owned home is exempt.

Known remaining leak, deliberately deferred: `server/modules/git/git.routes.ts` still selects its
commit-message backend with `provider === 'claude' | 'cursor'`; moving it needs its own capability
family. `mcp-gateway`'s session-search tool also allow-lists the `provider` argument.

## Current File Layout

Each provider lives under its own folder in `server/modules/providers/list/`:

```text
server/modules/providers/list/<provider>/
  <provider>.provider.ts
  <provider>-runtime.provider.js
  <provider>-auth.provider.ts
  <provider>-models.provider.ts
  <provider>-mcp.provider.ts
  <provider>-skills.provider.ts
  <provider>-sessions.provider.ts
  <provider>-session-synchronizer.provider.ts
```

Large providers keep their facets in subpackages behind the package's compatibility barrels, e.g.
`list/claude/{runtime,sessions,host-driver,lifecycle,transcript}`, `list/codex/{app-server,host,
sessions}`, `list/codebuddy/{sessions,acp,host,settings}`, `list/dsh/{sessions,acp}` and
`list/agy/{sessions,acp,host}`. Shared provider leaves live in `providers/shared/{base,mcp,skills}`.

Each provider wrapper owns its SDK/CLI runtime alongside its auth, model, and
session facets. Runtime adapters receive registry-backed model and session
lookups from `providerRuntimeService` at execution time instead of importing
those services themselves. This keeps `providerRegistry` as the only provider
mapping without creating a circular dependency. Application-level consumers
import the service from `server/modules/providers/index.ts`.

## What Each Facet Does

| Facet | Responsibility | Base / Service |
| --- | --- | --- |
| `runtime` | Run and abort live SDK/CLI sessions | `IProviderRuntime` -> `providerRuntimeService` |
| `models` | Resolve supported and active models | `IProviderModels` -> `providerModelsService` |
| `auth` | Report install/auth state for the provider runtime | `IProviderAuth` -> `providerAuthService` |
| `mcp` | Read, list, write, and remove provider-native MCP config | `McpProvider` -> `providerMcpService` |
| `skills` | Discover provider-native skill markdown files | `SkillsProvider` -> `providerSkillsService` |
| `sessions` | Normalize live events and fetch session history | `IProviderSessions` -> `sessionsService` |
| `sessionSynchronizer` | Scan transcript artifacts and upsert session metadata | `IProviderSessionSynchronizer` -> `sessionSynchronizerService` |
| `hostDriver` (optional) | Run one resident process per session and own its lifecycle | `IProviderHostDriver` |
| `settings` (optional) | Mount a provider settings surface at its declared path | `IProviderSettingsSurface` -> the settings module iterates the registry |
| `sessionSynchronizer.artifacts` (optional) | Declare transcript roots, owner scope, artifact matching and per-file indexing | `IProviderSessionArtifactStrategy`, read by `provider-artifact-strategy.ts` |

`sessions` and `sessionSynchronizer` are separate concerns:

- `sessions` handles runtime event normalization and history fetches.
- `sessionSynchronizer` handles file-backed session indexing into `sessionsDb`.
- `sessionSynchronizer.artifacts` is the provider's *declaration* of where its transcripts live and
  which files are its own; the shared synchronizer and watcher do the scheduling, persistence and
  broadcast without naming a provider.

## Resident Permissions (Claude)

Claude's resident host (`list/claude/claude-host-driver.provider.ts`) holds one
CLI across turns. Every launch is built with
`permissionMode: 'bypassPermissions'` **and**
`allowDangerouslySkipPermissions: true` — the SDK requires the pair together, and
a turn nobody pushed has no client sitting there to approve a tool.

Bypass is not the same as "nothing ever asks a person": the SDK still refers the
human-facing requests to the host, so the same launch installs three callbacks.

| Entry | What reaches it | Unattended answer | Attended answer |
| --- | --- | --- | --- |
| `canUseTool` | `AskUserQuestion` and `ExitPlanMode` (E8 read these reaching the callback *under bypass*), plus any tool the mode does not settle | `{behavior:'deny', message}` | the client's decision |
| `onElicitation` | an MCP `elicitation/create`, which the CLI turns into a `control_request` with `subtype: 'elicitation'` (E9 §9.6) | `{action:'cancel'}` | `{action:'accept', content}` |
| `onUserDialog` | a `request_user_dialog` control request | `{behavior:'cancelled'}` | `{behavior:'completed', result}` |

"Unattended" is a live reading rather than a stored flag: no browser is connected
(`connectedClientCount`, installed at the composition root from the websocket
registry's own set — the driver imports nothing from `modules/websocket`, an edge
that would close a cycle) **and** no user round is in flight. While it holds, the
entry answers by itself with a refusal that says why (`当前无人值守…`), the
refusal is logged on the host (`permissionReading`), a
`permission.unattended_refused` notification goes out, and the turn ends instead
of parking on a client that is not there.

When a browser *is* connected the three entries take the **existing** per-run
flow instead — a `permission_request` frame, `waitForToolApproval`, the client's
own decision — so there is no second request protocol to keep in step. The
request-shaped entries have no tool name, so their frame carries the entry name
in `toolName` and the whole request in `input`.

Switching modes mid-life is `query.setPermissionMode(<mode>)` on the running
process; the host and its pid are untouched, and a new mode is reflected by
`permissionReading`.

`side_question` is deliberately **not** part of this surface: it travels
host→CLI, its answer is not a refusal, and an unattended turn needs no branch for
it. The criterion holds its own file to that — no assertion or branch for it.

## The Remote Control Gate Before A Resident Launch (Claude)

A resident host runs under `bypassPermissions`, so a process that is also
reachable over Remote Control is a process another machine can drive without a
person in the loop. `startResidentHost` therefore reads one file *before* it
builds a `query()` or spawns anything:
`join(resolveClaudeConfigDir(), 'settings.json')` — the user-level settings.

Only a literal `true` reads as "on". A missing file, a file that will not parse,
a missing key and a literal `false` all read as "not on"; the reader never
guesses, and it never treats "could not read" as "off" in the refusal direction
either — it treats it as "not stated", which is what the snapshot records.

| Detected `remoteControlAtStartup` | What a launch does |
| --- | --- |
| `true` | **Refused.** No `query()`, no child process. The refusal travels as `HostBindErrorCode` `remote-control-enabled` plus interface copy naming the file to change. |
| `false` / not stated | Launches, and `sdkOptions.settings` carries `{ remoteControlAtStartup: false, isolatePeerMachines: true }` anyway. |

**Why refuse rather than trust the flags.** E9 §9.7 could not read a
`get_settings` response in either variant, so whether `--settings` outranks the
user's own settings is *unmeasured on this machine*. The flags are passed as
defence in depth, but the criterion must not treat "the flags were passed" as
evidence that remote reachability is closed — so the one case that is actually
decidable (the user said on) is answered by refusing to start. This is the same
conservative branch the proposal settled on, and the criterion asserts exactly
those two things: the flags were passed, and "detected on" refuses.

Once a host is up, the snapshot keeps the two facts apart: `requested` is the
pair this build states (always `{false, true}`), `detected` is the user's own
file key by key, with "the key was not there" carried as `null` rather than
folded into `false`. No field is named for an *effect* (`effective` / 生效): a
single merged field could not represent a file that says `true` while the request
says `false`, and that divergence is the whole point of keeping them apart.

The refusal is readable through
`providerRuntimeService.remoteControlRefusal(provider, sessionId)`. It is a
reading of its own rather than a field on a host because the gate refuses
*before* a host exists — hanging it off a `ProcessHost` would make it unreadable
exactly when it happened.

⛔ **Known gap:** 本条只检测用户级 settings；项目级 / 本地级 / 托管级 settings 未读数，是已知缺口。
Project-, local- and managed-tier settings are not read, so a machine that turns
Remote Control on through one of those tiers is not caught by this gate.

## How To Add A Provider

1. Add the provider id everywhere it is part of the contract.

- Update `server/shared/types/provider-message.ts` `LLMProvider` (the derived id set every
  criterion reads).
- Update `src/shared/types/providerModels.ts` `LLMProvider` if the frontend should know about it.
- Update `server/modules/providers/provider.routes.ts` if the provider is accepted by the session route.
- Add the capability row / descriptor facts in `server/modules/providers/services/provider-capabilities.service.ts`.
- Update `server/modules/agent/agent.routes.ts` if the provider is launchable from the agent runtime.
- Update `server/index.ts` if the provider needs runtime boot or shutdown wiring.
- Update the `PROVIDER_ORDER` list in `public/api-docs.html` if the provider should appear in the public API docs.
- Update `src/modules/chat-session/hooks/useChatProviderState.ts` and
  `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx` if
  the provider should be selectable in chat.
- Update `src/modules/provider-auth/ProviderLoginModal.tsx` if the
  provider has a login/setup flow.

2. Create the wrapper class.

- Add `server/modules/providers/list/<provider>/<provider>.provider.ts`.
- Add a runtime that drives the CLI/SDK (`<provider>-runtime.provider.js`) or a resident ACP host
  when the provider supports live execution — the resident driver is the `hostDriver` facet.
- Extend `AbstractProvider`.
- Expose readonly `auth`, `mcp`, `skills`, `sessions`, and `sessionSynchronizer`.
- Call `super('<provider>')`.

2b. Declare only the optional surfaces the provider really has.

- Add `sessionSynchronizer.artifacts` when the provider owns transcript roots/owner scope/artifact
  matching (the shared watcher and synchronizer read it through
  `services/sessions/provider-artifact-strategy.ts`; do not add a provider branch to them).
- Register a launch-metadata strategy in `services/resident-launch-options.service.ts` only if the
  provider records provider-specific launch/profile identity.
- Register a conversation-search parser only if the provider's native transcript can be searched;
  an unregistered provider is explicitly unsearchable, which is the correct fail-closed answer.

3. Implement auth.

- Return a full `ProviderAuthStatus`.
- Treat normal `not installed` / `not authenticated` states as data, not exceptions.
- Keep provider-specific credential discovery inside the auth provider.
- If the provider has no auth step, return a stable unauthenticated or not-installed status instead of omitting the facet.

4. Implement MCP.

- Extend `McpProvider`.
- Pass the supported scopes and transports to `super(...)`.
- Implement the four required methods:
  - `readScopedServers(...)`
  - `writeScopedServers(...)`
  - `buildServerConfig(...)`
  - `normalizeServerConfig(...)`
- Use the shared validation and normalization behavior from `McpProvider`.
- Keep the provider-specific config format local to the provider implementation.

Current MCP formats in this repo are:

| Provider | User / Project Storage | Supported Scopes | Supported Transports |
| --- | --- | --- | --- |
| Claude | `.mcp.json` in user / local / project locations | `user`, `local`, `project` | `stdio`, `http`, `sse` |
| Codex | `.codex/config.toml` | `user`, `project` | `stdio`, `http` |
| Cursor | `.cursor/mcp.json` | `user`, `project` | `stdio`, `http` |
| OpenCode | `~/.config/opencode/opencode.json` or `<workspace>/opencode.json` (`.jsonc` is read when present) | `user`, `project` | `stdio`, `http` |

5. Implement skills.

- Extend `SkillsProvider`.
- Implement `getSkillSources(workspacePath)`.
- Return the actual discovery roots for the provider.
- Skills are discovered from `SKILL.md` files.
- `readProviderSkillMarkdownDefinition(...)` reads front matter `name` and `description`.
- If `name` is missing, the parent directory name is used as a fallback.
- Use `recursive: true` only when the provider stores skills in nested trees.
- Keep the emitted `command` string aligned with the provider's real skill syntax.

Current skill discovery roots are:

| Provider | User Roots | Project / Repo Roots | Prefix | Notes |
| --- | --- | --- | --- | --- |
| Claude | `~/.claude/skills` | `<workspace>/.claude/skills` | `/` | Also discovers Claude plugin skills from enabled plugin installs. Command skills live under `commands/`; markdown skills live under `skills/` and are scanned recursively. |
| Codex | `~/.agents/skills`, `~/.codex/skills/.system`, `/etc/codex/skills` | `<workspace>/.agents/skills`, `path.dirname(workspacePath)/.agents/skills`, topmost git root `.agents/skills` | `$` | Overlapping roots are deduplicated before scanning. |
| Cursor | `~/.cursor/skills` | `<workspace>/.cursor/skills`, `<workspace>/.agents/skills` | `/` | Uses slash-style commands. |
| OpenCode | `~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills` | Cwd-to-topmost-git-root `.opencode/skills`, `.claude/skills`, and `.agents/skills` | `/` | Reuses OpenCode, Claude, and Agents skill locations. Overlapping roots are deduplicated before scanning. |

Command forms currently used by the providers are:

- Claude user/project skills: `/skill-name`
- Claude plugin skills: `/plugin-name:skill-name`
- Codex skills: `$skill-name`
- Cursor skills: `/skill-name`
- OpenCode skills: `/skill-name`

6. Implement sessions.

- Implement `normalizeMessage(raw, sessionId)` and `fetchHistory(sessionId, options)`.
- Use `createNormalizedMessage(...)` and `generateMessageId(...)` for emitted messages.
- Keep normalized message ids unique. If one raw event produces multiple text
  parts, append a discriminator so ids do not collide.
- Keep pagination consistent:
  - `limit: null` means unbounded/full history.
  - `limit: 0` means an empty page.
  - always return `total`, `hasMore`, `offset`, and `limit` when paginating.
- Sanitize any filesystem-derived ids before using them in file or database paths.
- Do not assume a provider's history format matches another provider's format.

7. Implement session synchronization.

- Implement `synchronize(since?: Date)` to scan provider artifacts and upsert
  sessions into `sessionsDb`.
- Implement `synchronizeFile(filePath)` for single-file watcher updates.
- Declare `sessionSynchronizer.artifacts` (`listScopes()`, `isArtifactFile()`, `index()`) instead of
  adding a provider branch to the shared watcher/synchronizer. Ownership scoping belongs inside the
  strategy, because that is where the provider's tenant policy lives.
- Use the existing helpers when they fit:
  - `buildLookupMap(...)`
  - `extractFirstValidJsonlData(...)`
  - `findFilesRecursivelyCreatedAfter(...)`
  - `normalizeSessionName(...)`
  - `readFileTimestamps(...)`
- Make the sync resilient to partial, malformed, or missing provider files.
- The orchestration service runs all provider synchronizers and only advances
  `scan_state.last_scanned_at` when every provider succeeds.

Current session sync roots are:

| Provider | Scan Roots | Metadata Helpers / Notes |
| --- | --- | --- |
| Claude | `~/.claude/projects/**/*.jsonl` | Uses `~/.claude/history.jsonl` for name lookup and the trailing `ai-title`, `last-prompt`, or `custom-title` entries for title recovery. |
| Codex | `~/.codex/sessions/**/*.jsonl` | Uses `~/.codex/session_index.jsonl` for title lookup and the last `task_complete` message for a fallback title. |
| Cursor | `~/.cursor/projects/**/*.jsonl` | Uses sibling `worker.log` to recover `workspacePath`, then derives the session title from the first user prompt. |
| OpenCode | `~/.local/share/opencode/opencode.db` | Reads active sessions/messages/parts from OpenCode's shared SQLite database and stores `jsonl_path` as `null` so deleting one app session cannot remove the shared DB. |

8. Register the provider.

- Add the new provider class to `server/modules/providers/provider.registry.ts`.
- Update `server/modules/providers/provider.routes.ts` provider parsing.
- If the provider introduces a new service or lifecycle hook, export it from the module entrypoint that consumes providers.

9. Wire runtime and UI surfaces outside the providers module when needed.

If the provider can run live chat sessions, update the runtime entrypoints too:

- `server/modules/providers/list/<provider>/<provider>-runtime.provider.js`
- `server/modules/providers/list/<provider>/<provider>.provider.ts`
- `server/modules/agent/agent.routes.ts`
- `server/index.ts`

If the provider is visible in the UI, update:

- provider model fallback files under `server/modules/providers/list/<provider>/`
- `src/components/chat/hooks/useChatProviderState.ts`
- `src/components/chat/view/subcomponents/ProviderSelectionEmptyState.tsx`
- `src/components/provider-auth/view/ProviderLoginModal.tsx`
- `src/components/mcp/constants.ts`

## Minimal Wrapper Template

```ts
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import { <Provider>ProviderAuth } from './<provider>-auth.provider.js';
import { <Provider>ProviderModels } from './<provider>-models.provider.js';
import { <Provider>McpProvider } from './<provider>-mcp.provider.js';
import { <provider>Runtime } from './<provider>-runtime.provider.js';
import { <Provider>SkillsProvider } from './<provider>-skills.provider.js';
import { <Provider>SessionsProvider } from './<provider>-sessions.provider.js';
import { <Provider>SessionSynchronizer } from './<provider>-session-synchronizer.provider.js';
import type {
  IProviderAuth,
  IProviderMcp,
  IProviderModels,
  IProviderRuntime,
  IProviderSessionSynchronizer,
  IProviderSessions,
  IProviderSkills,
} from '@/shared/interfaces.js';

export class <Provider>Provider extends AbstractProvider {
  readonly runtime: IProviderRuntime = <provider>Runtime;
  readonly models: IProviderModels = new <Provider>ProviderModels();
  readonly auth: IProviderAuth = new <Provider>ProviderAuth();
  readonly mcp: IProviderMcp = new <Provider>McpProvider();
  readonly skills: IProviderSkills = new <Provider>SkillsProvider();
  readonly sessions: IProviderSessions = new <Provider>SessionsProvider();
  readonly sessionSynchronizer: IProviderSessionSynchronizer =
    new <Provider>SessionSynchronizer();

  constructor() {
    super('<provider>');
  }
}
```

## Minimal Skills Template

```ts
import path from 'node:path';

import { SkillsProvider } from '@/modules/providers/shared/skills/skills.provider.js';
import type { ProviderSkillSource } from '@/shared/types.js';

export class <Provider>SkillsProvider extends SkillsProvider {
  constructor() {
    super('<provider>');
  }

  protected async getSkillSources(workspacePath: string): Promise<ProviderSkillSource[]> {
    return [
      {
        scope: 'project',
        rootDir: path.join(workspacePath, '.<provider>', 'skills'),
        commandPrefix: '/',
      },
    ];
  }
}
```

## Minimal Session Sync Template

```ts
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

export class <Provider>SessionSynchronizer implements IProviderSessionSynchronizer {
  async synchronize(since?: Date): Promise<number> {
    return 0;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    return null;
  }
}
```

## AI Prompt Template

Use this prompt when asking an AI agent to add a provider:

```text
Add a new provider "<provider>" using the current provider module architecture.

Requirements:
1) Create:
    - server/modules/providers/list/<provider>/<provider>.provider.ts
    - server/modules/providers/list/<provider>/<provider>-runtime.provider.js
   - server/modules/providers/list/<provider>/<provider>-auth.provider.ts
   - server/modules/providers/list/<provider>/<provider>-models.provider.ts
   - server/modules/providers/list/<provider>/<provider>-mcp.provider.ts
   - server/modules/providers/list/<provider>/<provider>-skills.provider.ts
   - server/modules/providers/list/<provider>/<provider>-sessions.provider.ts
   - server/modules/providers/list/<provider>/<provider>-session-synchronizer.provider.ts
2) Register in:
    - server/modules/providers/provider.registry.ts
    - server/modules/providers/provider.routes.ts
   - server/shared/types/provider-message.ts LLMProvider
   - src/shared/types/providerModels.ts LLMProvider
   - server/modules/providers/services/provider-capabilities.service.ts (capability row)
3) Mirror the nearest existing provider implementation for file naming, style,
   and error handling.
4) Implement skills support with SkillsProvider and the current skill roots.
5) Implement session synchronization if the provider stores transcript files, and declare
   `sessionSynchronizer.artifacts` instead of branching in the shared watcher/synchronizer.
6) Ensure sessions use unique ids, safe path handling, and correct pagination.
7) Keep `sessions` and `sessionSynchronizer` separate.
8) Run:
   - npx eslint <touched files>
   - npx tsc --noEmit -p server/tsconfig.json
```

## Validation

After adding or changing a provider, run the relevant checks:

```bash
npx eslint server/modules/providers/**/*.ts server/shared/types.ts server/shared/interfaces.ts
npx tsc --noEmit -p server/tsconfig.json
```

Structural checks that must stay green (they pin the dispatch rule above):

```bash
npx tsx --test server/shared/tests/provider-session-ownership-architecture.test.ts
npx tsx --test server/shared/tests/architecture-ratchet.test.ts
npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts
```

Useful tests in this repo:

- `server/modules/providers/tests/mcp.test.ts`
- `server/modules/providers/tests/skills.test.ts`
- `server/modules/providers/tests/opencode-sessions.test.ts`
- `server/modules/providers/tests/provider-descriptor-consistency.test.ts` (descriptor/capability
  agreement, host-driver injection)
- `server/modules/providers/tests/provider-launch-search-owner.test.ts` (launch metadata +
  conversation-search capabilities)
- `server/modules/providers/tests/provider-session-artifact-owner.test.ts` (artifact strategy;
  DSH owner-scope positives and negatives)
- `server/modules/providers/tests/session-disposal-coordinator.test.ts` (single/bulk disposal)

If you touch sessions or session synchronization, add or update focused tests
alongside the implementation.

## Common Mistakes

- Adding provider files but forgetting `provider.registry.ts` or
  `provider.routes.ts`.
- Adding a live runtime without exposing it from the provider wrapper.
- Updating backend provider ids but not `server/shared/types/provider-message.ts`,
  `src/shared/types/providerModels.ts` or the frontend provider constants.
- Adding a provider-name branch to shared orchestration instead of declaring a capability/facet.
  The only sanctioned shared branch is DSH ownership/authorization policy.
- Omitting `runtime`, `skills`, or `sessionSynchronizer` from the wrapper.
- Returning duplicate normalized message ids for split content.
- Treating `limit === 0` as unbounded history.
- Building file paths from raw session ids without validation.
- Hardcoding a skill root without checking the provider's actual discovery rules.
- Forgetting that Claude plugin skills are discovered differently from normal
  user/project skill folders.
- Assuming one provider's MCP config file format works for the others.


