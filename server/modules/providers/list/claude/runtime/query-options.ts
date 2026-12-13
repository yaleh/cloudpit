import { getSessionInfo } from '@anthropic-ai/claude-agent-sdk';

import { applyLaunchSpecEnv } from '@/shared/utils.js';
import { resolveClaudeCodeExecutablePath } from '@/shared/claude-cli-path.js';
import { createClaudeSessionScopeSpawn } from '@/modules/providers/services/claude-activity/claude-session-scope.service.js';
import { resolveModelLaunchSpec } from '@/modules/providers/services/runtime/model-launch-spec.service.js';
import type { AnyRecord, ProviderModelsDefinition } from '@/shared/types.js';

import {
  CLAUDE_PREDEFINED_MODELS,
  CLAUDE_ULTRACODE_EFFORT,
} from './claude-models.provider.js';

// The approval deadline `TOOL_APPROVAL_TIMEOUT_MS` moved with the rest of the
// approval machinery to `approval-requests.service.ts` and is re-exported from
// there by name, so the MCP gateway still reads one value.

// How long background work is allowed to keep running after a turn ends. This drives
// two halves of the same behaviour:
//
//  1. Passed to the spawned CLI as CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, which is how
//     long it waits for still-running background *agents* before killing them.
//  2. A backstop on how long we hold the SDK's stdin open after a turn's `result`.
//     The SDK closes stdin as soon as a turn ends, and the CLI reads that EOF as
//     "print wind-down" — killing background *shells* after a short grace period,
//     which the ceiling above does not cover. Holding stdin open also lets the CLI
//     push follow-up turns (background-task completions, Monitor notifications,
//     scheduled wake-ups).
//
// The hold normally ends long before this: a turn with nothing outstanding closes
// stdin immediately, background work releases it as soon as it reports back, and a
// new turn supersedes the previous hold. This ceiling only catches background work
// that never reports at all, so an abandoned session cannot leak a CLI process
// forever. The timer resets on every message, so it measures silence, not total time.
export const BG_WAIT_CEILING_MS = 30 * 60 * 1000;

// Ultracode is a session-scoped setting rather than an SDK effort level: it pairs xhigh
// effort with standing dynamic-workflow orchestration, and the CLI only honours it when
// Workflows are enabled. The catalog offers it as an effort choice for the picker, so the
// selection is translated back into the two options the SDK actually understands here.
const ULTRACODE_SDK_EFFORT = 'xhigh';

function resolveClaudeEffort(
  model: string | null | undefined,
  effort: string | null | undefined,
  modelsDefinition: ProviderModelsDefinition = CLAUDE_PREDEFINED_MODELS,
): string | undefined {
  const selectedModel = modelsDefinition?.OPTIONS?.find((option) => option.value === model) || null;
  const allowedEfforts = selectedModel?.effort?.values
    ?.map((value) => value.value) || [];
  return typeof effort === 'string' && effort !== 'default' && allowedEfforts.includes(effort)
    ? effort
    : undefined;
}

/**
 * Writes the resolved effort choice onto the SDK options, expanding `ultracode` into the
 * xhigh effort level plus the session-scoped settings it requires.
 * @param {Object} sdkOptions - SDK options being built
 * @param {string|undefined} resolvedEffort - Catalog-validated effort selection
 */
function applyClaudeEffort(sdkOptions: AnyRecord, resolvedEffort: string | undefined): void {
  if (!resolvedEffort) {
    return;
  }

  if (resolvedEffort !== CLAUDE_ULTRACODE_EFFORT) {
    sdkOptions.effort = resolvedEffort;
    return;
  }

  sdkOptions.effort = ULTRACODE_SDK_EFFORT;
  sdkOptions.settings = {
    ...(sdkOptions.settings || {}),
    ultracode: true,
    enableWorkflows: true
  };
}

/**
 * The title a session should answer to, or null to hand the CLI none.
 *
 * The value is the session's *own* Claude Code title and deliberately not the
 * display name this app has cached on the session row. Handing the cached name
 * over would pin every process to a string the app invented, which is the
 * failure this exists to remove.
 *
 * **It has to be a title, not the reading `summary` hands back.** `summary` is
 * the SDK's ladder over the transcript — `customTitle || aiTitle ||
 * lastPrompt || summaryHint || firstPrompt` — so it answers a question nobody
 * asked here: every session has a value, because the last rung is the session's
 * first prompt verbatim. A session that has not been named yet therefore reads
 * back as something that looks like a title, gets handed to the CLI, and the CLI
 * adopts it as a `custom-title`. That is worse than handing nothing over: a
 * `custom-title` is a rung the app reads as an override, so it outranks the
 * `ai-title` and the session is frozen under its own first prompt —
 * `getSessionInfo().summary` then returns the frozen string forever, and every
 * later round re-hands it. Measured on one machine: 18 of 522 sessions in 48
 * hours had an `ai-title`; the other 504 would each have frozen their first
 * prompt.
 *
 * `customTitle` is the rung that means "this session has a title": the SDK
 * compiles it as `customTitle || aiTitle`, so it is set by a generated title and
 * by a `/rename` alike, and undefined when the ladder falls through to a prompt.
 * That is the rung `readSessionTitle` names as its authority, and it is what a
 * renamed session has too, so a human's word still travels.
 *
 * The title is passed from the *second* round onwards, never on the round that
 * creates the session, because the SDK skips automatic title generation entirely
 * when a title is handed to it: a launch that supplied one at creation would
 * leave the session with nothing to adopt. That falls out of the same gate
 * rather than needing a round counter — the round that creates a session is the
 * round a title is being generated for, so there is none to read yet. A session
 * with no provider id (brand-new, or never resumed by this app) returns before
 * touching the disk, which is every first round.
 *
 * A reading that throws is not a launch failure: a process started without a
 * title is the behaviour that shipped before this, and it is still correct.
 */
export async function resolveClaudeSessionTitle(
  providerSessionId: string | null | undefined,
  projectPath: string | null | undefined,
): Promise<string | null> {
  if (!providerSessionId || !projectPath) {
    return null;
  }

  try {
    const info = await getSessionInfo(providerSessionId, { dir: projectPath });
    const title = typeof info?.customTitle === 'string' ? info.customTitle.trim() : '';
    return title.length > 0 ? title : null;
  } catch (error) {
    console.warn('[Claude SDK] Unable to read the session title:', (error as Error)?.message ?? error);
    return null;
  }
}

export function mapCliOptionsToSDK(options: AnyRecord = {}): AnyRecord {
  const { providerSessionId, cwd, toolsSettings, permissionMode, effort, resumeAnchorId, resumeFromScratch, sessionTitle } = options;

  const sdkOptions: AnyRecord = {};

  // Forward all host env vars (e.g. ANTHROPIC_BASE_URL) to the subprocess.
  // Since SDK 0.2.113, options.env replaces process.env instead of overlaying it.
  const modelSpec = resolveModelLaunchSpec('claude', options.model);
  // The selected custom model's entry overlays the host env; its `unset` rows delete keys from the final object.
  sdkOptions.env = applyLaunchSpecEnv(
    applyLaunchSpecEnv({ ...process.env }, modelSpec),
    { env: { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: String(BG_WAIT_CEILING_MS) } },
  );

  // Resolve the executable eagerly on Windows because the SDK uses raw child_process.spawn,
  // which does not reliably follow npm's shell wrappers like cross-spawn does.
  // When nothing resolves the option stays unset on purpose: the SDK then falls back to the
  // binary it ships, which beats handing it a bare `claude` that raw spawn can never launch.
  const claudeExecutablePath = resolveClaudeCodeExecutablePath(process.env.CLAUDE_CLI_PATH);
  if (claudeExecutablePath) {
    sdkOptions.pathToClaudeCodeExecutable = claudeExecutablePath;
  }

  if (cwd) {
    sdkOptions.cwd = cwd;
  }

  if (permissionMode && permissionMode !== 'default') {
    sdkOptions.permissionMode = permissionMode;
  }

  const settings = toolsSettings || {
    allowedTools: [],
    disallowedTools: [],
    skipPermissions: false
  };

  if (settings.skipPermissions && permissionMode !== 'plan') {
    sdkOptions.permissionMode = 'bypassPermissions';
  }

  let allowedTools = [...(settings.allowedTools || [])];

  if (permissionMode === 'plan') {
    const planModeTools = ['Read', 'Task', 'exit_plan_mode', 'TodoRead', 'TodoWrite', 'WebFetch', 'WebSearch'];
    for (const tool of planModeTools) {
      if (!allowedTools.includes(tool)) {
        allowedTools.push(tool);
      }
    }
  }

  sdkOptions.allowedTools = allowedTools;

  // Use the tools preset to make all default built-in tools available (including AskUserQuestion).
  // This was introduced in SDK 0.1.57. Omitting this preserves existing behavior (all tools available),
  // but being explicit ensures forward compatibility and clarity.
  sdkOptions.tools = { type: 'preset', preset: 'claude_code' };

  sdkOptions.disallowedTools = settings.disallowedTools || [];

  sdkOptions.model = options.model || CLAUDE_PREDEFINED_MODELS.DEFAULT;

  applyClaudeEffort(sdkOptions, resolveClaudeEffort(
    sdkOptions.model,
    effort,
    options.effortModels || CLAUDE_PREDEFINED_MODELS,
  ));

  sdkOptions.systemPrompt = {
    type: 'preset',
    preset: 'claude_code'
  };

  sdkOptions.settingSources = ['project', 'user', 'local'];

  // The session's own title, handed back to the CLI so the process registers
  // under it. The CLI keeps a ladder for a process's name and reserves
  // `nameSource: "auto"` for a title it adopted rather than one a user typed, so
  // this is what makes an addressable process answer to the same phrase the
  // session already shows — instead of the directory-plus-two-characters name it
  // derives when it is given nothing.
  //
  // Only the authority is handed over, never an app-side invention: the caller
  // resolved this from the session's own transcript, and a session without a
  // title yet hands over nothing at all (see `resolveClaudeSessionTitle`).
  if (sessionTitle) {
    sdkOptions.title = sessionTitle;
  }

  // Anthropic's raw streaming events are opt-in: without this the SDK hands the
  // host only settled messages, so a reply reaches the client as one finished
  // block and nothing downstream can see it arrive. The frames are transient —
  // the normalizer turns them into `stream_delta`/`stream_end` for the wire and
  // drops everything else, and the CLI does not write them to the transcript,
  // which still lands the whole `assistant` record as its authority.
  sdkOptions.includePartialMessages = true;

  // The SDK resumes with the provider-native session id, never the app id.
  // `resumeFromScratch` is set when the very first prompt of a conversation was
  // edited: there is nothing before it to resume through, so the turn has to
  // start the conversation over instead.
  if (providerSessionId && !resumeFromScratch) {
    sdkOptions.resume = providerSessionId;

    // Editing an already-sent message re-runs the conversation truncated just
    // before it. `resumeSessionAt` is inclusive of the uuid it names, so the
    // caller resolves the last row to KEEP and passes that — never the edited
    // turn itself, which would leave the original prompt in context.
    if (resumeAnchorId) {
      sdkOptions.resumeSessionAt = resumeAnchorId;
    }
  }

  // Give every session its own capped systemd scope, so a runaway CLI or MCP server is reaped
  // alone instead of taking the server's own cgroup down with it. On a host with no usable systemd
  // user manager the factory returns undefined and the option is left unset, which keeps the
  // spawn path exactly as it is today.
  const spawnClaudeCodeProcess = createClaudeSessionScopeSpawn();
  if (spawnClaudeCodeProcess) {
    sdkOptions.spawnClaudeCodeProcess = spawnClaudeCodeProcess;
  }

  return sdkOptions;
}
