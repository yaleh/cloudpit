import type { ProviderCommand } from '@/shared/types.js';
import { isRecord } from '@/shared/utils.js';

/**
 * Shared readings over one ACP `session/update` body.
 *
 * WHY THIS EXISTS. `agy-acp-normalize.ts` and `codebuddy-acp-normalize.ts`
 * carried byte-identical `readContentText` / `readToolContent` /
 * `read*AvailableCommands` functions, and `agy-resident-state.ts` /
 * `codebuddy-host-session-state.ts` carried the same available-commands union —
 * all clone groups archguard reported. The ACP wire shape is provider-neutral;
 * the only per-learner differences are already carried by the caller (which
 * `rawOutput` key it reads, and which resident session owns the answer).
 */

/** The minimal frame shape the available-commands reader needs. */
export type AcpAvailableCommandsFrame = {
  sessionUpdate?: string;
  availableCommands?: unknown;
};

/**
 * The text inside an ACP content envelope (`{type:'text', text}`).
 */
export function readAcpContentText(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.type === 'text' && typeof value.text === 'string') {
    return value.text;
  }
  return null;
}

/**
 * Flattens the measured `tool_call_update.content[]` shapes into readable text.
 *
 * Two measured shapes carry text: a nested `{content:{type:'text',text}}` and a
 * `{type:'diff', newText}` entry. Anything else contributes nothing rather than
 * being stringified.
 */
export function readAcpToolContent(value: unknown): string | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const parts: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const nested = isRecord(entry.content) ? readAcpContentText(entry.content) : null;
    if (nested) {
      parts.push(nested);
      continue;
    }
    if (entry.type === 'diff' && typeof entry.newText === 'string') {
      parts.push(`--- ${String(entry.path ?? '')}\n${entry.newText}`);
    }
  }
  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Reads the slash commands an ACP `available_commands_update` advertises.
 *
 * The frame arrives right after `session/new` — before any turn exists — so it
 * cannot ride the transcript normalization: the driver reads it from its
 * `onUpdate` handler BEFORE its "no turn in flight" early return. `null` means
 * "this is not that frame"; an empty array means the frame carried no usable
 * entries.
 */
export function readAcpAvailableCommands(
  update: AcpAvailableCommandsFrame,
): ProviderCommand[] | null {
  if (update.sessionUpdate !== 'available_commands_update') {
    return null;
  }
  const raw = update.availableCommands;
  if (!Array.isArray(raw)) {
    return [];
  }
  const commands: ProviderCommand[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const name = typeof entry.name === 'string' && entry.name ? entry.name : null;
    if (!name) continue;
    const description = typeof entry.description === 'string' && entry.description
      ? entry.description
      : null;
    commands.push(description ? { name, description } : { name });
  }
  return commands;
}

/**
 * Merges the commands every resident session advertised into one slash-menu
 * list, optionally narrowed to one app session.
 *
 * Commands are de-duplicated by `name` with the first resident session winning,
 * because the same runtime command (agy's `swarm` is advertised by three skill
 * directories) must appear once in the composer. A session with no reading yet
 * contributes nothing rather than hiding another session's answer.
 */
export function mergeAcpAvailableCommands(
  readings: ReadonlyArray<{ appSessionId: string; commands: ProviderCommand[] | null }>,
  sessionId?: string,
): ProviderCommand[] {
  const seen = new Map<string, ProviderCommand>();
  for (const reading of readings) {
    if (sessionId && reading.appSessionId !== sessionId) {
      continue;
    }
    for (const command of reading.commands ?? []) {
      if (!seen.has(command.name)) {
        seen.set(command.name, command);
      }
    }
  }
  return [...seen.values()];
}
