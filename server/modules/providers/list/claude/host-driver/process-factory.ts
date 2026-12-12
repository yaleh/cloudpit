import type { Writable } from 'node:stream';

import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SpawnOptions as SdkSpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';

import { readVoiceRulesPort } from '@/shared/ports/voice-rules.port.js';
import type { AnyRecord, DeliveryEntry } from '@/shared/types.js';
import {
  readLaunchedRemoteControlSettings,
  type ClaudeRemoteControlFlags,
} from '../lifecycle/resident-settings.js';
import { buildResidentSdkOptions } from '../lifecycle/resident-launch.js';
import {
  ClaudeResidentProcess,
  ClaudeResidentPermissions,
  ClaudeResidentProcessSeams,
  ClaudeResidentQuery,
} from '../lifecycle/resident-process.types.js';
import {
  ClaudeResidentProcessHandle,
  spawnResidentCli,
} from '../lifecycle/resident-ledger-runtime.js';
import { residentSessionRegistries } from '../lifecycle/resident-deliveries.js';
import { notifyActivityChange } from '../runtime/index.js';
import { mapCliOptionsToSDK } from '../runtime/index.js';

import type { ClaudeResidentQueryFactory } from './host-types.js';

/** The real SDK, at the one boundary where its wide type meets this module's narrow one. */
const sdkResidentQuery: ClaudeResidentQueryFactory = (input) =>
  query(input as unknown as Parameters<typeof query>[0]) as unknown as ClaudeResidentQuery;

export function createSdkResidentProcess(
  input: {
    prompt: AsyncIterable<AnyRecord>;
    options: AnyRecord;
    seams?: ClaudeResidentProcessSeams;
    permissions?: ClaudeResidentPermissions;
    remoteControlFlags?: ClaudeRemoteControlFlags;
  },
  launchSeams: { createQuery?: ClaudeResidentQueryFactory } = {},
): ClaudeResidentProcess {
  const sdkOptions = buildResidentSdkOptions(input, mapCliOptionsToSDK);
  const installedSpawn = sdkOptions.spawnClaudeCodeProcess as
    | ((options: SdkSpawnOptions) => SpawnedProcess)
    | undefined;
  let pid: number | null = null;
  let stdin: Writable | null = null;

  // The `Stop` hook, appended to whatever `hooks` the launch builder produced —
  // the same way the spawn hook below wraps whatever hook it found — so nothing
  // the builder set is replaced. The callback returns an empty object, which is
  // the hook contract's "no decision": a hook that answered anything else here
  // would change the turn it is only supposed to be read from.
  //
  // The write goes through a record view because `hooks` is not part of the
  // builder's declared return; it is still the same object that is handed to
  // `query`, which reads `hooks` off it at runtime like any other option.
  const launchOptions = sdkOptions as unknown as Record<string, unknown>;

  // Raw CLI flags, carried through from the caller's option bag.
  //
  // The shared launch builder maps options field by field and has no passthrough
  // for `extraArgs`, which is deliberate: it is the builder every per-run turn
  // goes through, and a per-run turn has no launch-time address to state. The
  // resident factory is where that gap belongs, because it is the factory that
  // owns what a *resident* process is launched with — so the flag is copied here
  // rather than taught to the shared builder.
  const extraArgs = (input.options as AnyRecord)?.extraArgs;
  if (extraArgs && typeof extraArgs === 'object') {
    launchOptions.extraArgs = extraArgs;
  }

  const onStop = input.seams?.onStop;
  if (onStop) {
    const installedHooks = (launchOptions.hooks ?? {}) as Record<string, unknown>;
    const installedStop = Array.isArray(installedHooks.Stop) ? installedHooks.Stop : [];
    launchOptions.hooks = {
      ...installedHooks,
      Stop: [
        ...installedStop,
        {
          hooks: [
            async (hookInput: AnyRecord) => {
              onStop(hookInput);
              return {};
            },
          ],
        },
      ],
    };
  }

  // THE LIVE VOICE RULES HOOK — a `UserPromptSubmit` CALLBACK appended to the SDK's `hooks` bag, the
  // same way the `Stop` callback above is: a spread of what was already there, never a replacement.
  //
  // WHY A CALLBACK AND NOT A COMMAND IN `settings`. The `hooks` option bag is the SDK's IN-PROCESS
  // channel: `query()` walks each matcher's `hooks` array, registers every entry under a generated
  // `hookCallbackId`, and later INVOKES it — so an entry has to be a callback function. A
  // `{ type: 'command', command }` object put there is never run: handed to the CLI's callback dispatch
  // as a callee, it reports `Error in hook callback hook_0: … n is not a function` while the command
  // never fires (measured). The command form is the CLI's SETTINGS schema, and that is exactly what
  // this replaces — a command in the settings layer runs in a SEPARATE PROCESS, so every prompt
  // spawned a node process purely to decide whether to print seven lines.
  //
  // GATED BY THE RELAY'S OWN STATE, NOT BY A FILE. The callback asks the process-level registry
  // (`voice-realtime-active.ts`) whether THIS session has a Live Voice connection at this instant. The
  // relay marks a session as a connection is handled and clears it on every path that ends one, so "in
  // voice" is a fact about live memory rather than about a file a killed relay could leave behind —
  // which is what the start-up sweep the file gate needed was papering over. A session with no
  // connection returns `{}`, the hook contract's "no decision", and reads byte-for-byte as it did
  // before this hook existed.
  //
  // WHY THIS READS A PORT INSTEAD OF IMPORTING THE VOICE MODULE. A static import of the
  // voice-realtime barrel from this module closes an initialization cycle —
  // `voice-realtime/index` → `voice-realtime-live-executor` → `mcp-gateway/index` → `providers/index`
  // → `provider.registry` → this file — and the module that closes it throws
  // `ReferenceError: Cannot access 'ClaudeResidentHostDriver' before initialization` before the server
  // can start at all (measured). The previous fix moved the same edge inside the submit callback as a
  // dynamic `import()`, which avoided the start-up TDZ but left the dependency in place: the
  // voice-realtime module and this one still constrained each other's initialization. The port removes
  // the edge outright. `voice-realtime/index.ts` installs `isVoiceSessionActive` / `rulesFor` into
  // `@/shared/ports/voice-rules.port.js` while it evaluates, and `server/index.ts` names the same
  // installation in the composition root; this callback reads what was installed. The shared port
  // imports nothing, so it cannot close a loop of its own.
  //
  // A process that never loads the voice-realtime barrel (a focused resident-launch criterion) reads
  // null, which is treated exactly like an inactive session: `{}`, the hook contract's "no decision".
  // That is the same reading the callback had before any connection was marked.
  //
  // THE TWO EXPERIMENTAL SWITCHES STAY. `VOICE_MODE_HOOK_FORCE=1` injects regardless of the registry and
  // `VOICE_MODE_RULES_VARIANT` selects the rules arm; both are read HERE, at submit time, so a launch's
  // arm is a property of the environment the process runs under.
  const launchHooks = (launchOptions.hooks ?? {}) as Record<string, unknown>;
  const installedUserPromptSubmit = Array.isArray(launchHooks.UserPromptSubmit)
    ? launchHooks.UserPromptSubmit
    : [];
  launchOptions.hooks = {
    ...launchHooks,
    UserPromptSubmit: [
      ...installedUserPromptSubmit,
      {
        hooks: [
          async (hookInput: AnyRecord): Promise<AnyRecord> => {
            const voiceRules = readVoiceRulesPort();
            const sessionId = typeof hookInput.session_id === 'string' ? hookInput.session_id : '';
            const forced = process.env.VOICE_MODE_HOOK_FORCE === '1';
            if (voiceRules === null) {
              return {};
            }
            if (!forced && !voiceRules.isSessionActive(sessionId)) {
              return {};
            }
            return {
              hookSpecificOutput: {
                hookEventName: 'UserPromptSubmit',
                additionalContext: voiceRules.rulesFor(process.env.VOICE_MODE_RULES_VARIANT),
              },
            };
          },
        ],
      },
    ],
  };

  sdkOptions.spawnClaudeCodeProcess = (spawnOptions: SdkSpawnOptions): SpawnedProcess => {
    const child = installedSpawn
      ? (installedSpawn(spawnOptions) as ClaudeResidentProcessHandle)
      : spawnResidentCli(spawnOptions);
    if (typeof child?.pid === 'number') {
      pid = child.pid;
    }
    // The stdin the SDK writes its own prompt messages to. Kept because a
    // control frame the SDK's `Query` has no verb for has to be written to the
    // same stream by hand (see `ClaudeResidentProcess.writeRaw`). Both writers
    // go through one `Writable`, which preserves write order and writes each
    // chunk whole — a JSON line is far inside the pipe's atomic-write bound.
    if (child?.stdin) {
      stdin = child.stdin;
    }
    return child;
  };

  const stream = (launchSeams.createQuery ?? sdkResidentQuery)({
    prompt: input.prompt,
    options: sdkOptions,
  });

  return {
    query: stream,
    get pid() {
      return pid;
    },
    writeRaw(frame: AnyRecord): void {
      if (!stdin || stdin.destroyed) {
        return;
      }
      stdin.write(`${JSON.stringify(frame)}\n`);
    },
    // Read off the bag that was just handed to `query`, not off the request: the
    // point of reporting it is that it is the SDK's copy of the fact rather than
    // the driver's, and the two are only the same number when the launch really
    // stated what it was asked to state.
    launchSettings: readLaunchedRemoteControlSettings(sdkOptions.settings),
  };
}

/**
 * Publishes one session's delivery reading and announces a real change.
 *
 * Called from the driver's own ledger-mutating sites through
 * `ClaudeResidentHostDriver.publishDeliveries`; it registers into the
 * process-wide {@link residentSessionRegistries} instance the driver also holds.
 * The tick is `notifyActivityChange`, which is the *existing*
 * `setActivityChangeNotifier` seam the composition root installs — the same one a
 * task or schedule change already uses — so there is one announcement path, not a
 * second one built beside it.
 */
export function publishSessionDeliveries(
  sessionId: string,
  reading: () => DeliveryEntry[],
  signature: string,
): void {
  if (residentSessionRegistries.registerDeliveries(sessionId, reading, signature)) {
    notifyActivityChange(sessionId);
  }
}
