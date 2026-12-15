import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The step identity a turn's live block key is anchored to.
 *
 * WHY THIS IS ITS OWN FILE. The router's turn key and the transcript reader's
 * turn identity must be the SAME number — agy's `step_index` for the row that
 * opened the turn — or a reply resumed into a fresh driver process is drawn
 * twice. The reader derives it from the persisted row it is reading; the live
 * driver must derive it BEFORE the prompt exists, from the same transcript
 * file. This module is the live half.
 *
 * WHY IT SITS IN `acp/`. It is imported by the host router, and the host cannot
 * import the sessions reader without closing a host↔sessions import cycle. The
 * ACP seam is where the provider's step id already lives (`messageId:"step-<n>"`
 * on `agent_message_chunk`), and `acp/` imports nothing from `host/` or
 * `sessions/`, so this module stays a leaf in the provider's import graph.
 *
 * The transcript layout below mirrors `resolveAgyDataRoots` /
 * `resolveAgyTranscriptPath` (`sessions/agy-summaries-db.ts`), which this layer
 * may not import; the two must stay in step.
 */

/** agy's conversation tree under the user's HOME (mirrors the sessions reader). */
export function agyTranscriptPathUnderHome(homeDir: string, conversationId: string): string {
  return path.join(
    homeDir,
    '.gemini',
    'antigravity-cli',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
}

/** How much of a transcript's tail is read before falling back to a full pass. */
const AGY_ANCHOR_TAIL_BYTES = 256 * 1024;

/** The measured row types whose `step_index` this anchor reads (read-only table). */
const AGY_STEP_ROW_TYPES: readonly string[] = [
  'USER_INPUT', 'PLANNER_RESPONSE', 'GENERIC', 'SYSTEM_MESSAGE',
];

/**
 * The last `step_index` a transcript file ends on, or null when it has none.
 *
 * Step indices are the transcript's monotonic row counter (`step_count` is
 * `maxStep + 1`, enforced by `agy-session-history-edit.gate.ts`), so the LAST
 * row names the highest step; the tail read is enough for an ordinary
 * conversation. A partial final line (a write in flight) is skipped, and a tail
 * that parses nothing falls back to the whole file rather than guessing.
 */
function readLastAgyStepIndex(filePath: string): number | null {
  const lastStepIn = (text: string): number | null => {
    // The first line is partial when the window starts mid-row; it simply
    // fails to parse and is skipped like a torn final line.
    const lines = text.split('\n');
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index].trim();
      if (!line) {
        continue;
      }
      try {
        const row = JSON.parse(line) as Record<string, unknown> | null;
        if (
          row
          && typeof row.type === 'string'
          && AGY_STEP_ROW_TYPES.includes(row.type)
          && typeof row.step_index === 'number'
        ) {
          return row.step_index;
        }
      } catch {
        // A torn row cannot name the last step; keep scanning backwards.
      }
    }
    return null;
  };

  try {
    const fd = fsSync.openSync(filePath, 'r');
    try {
      const size = fsSync.fstatSync(fd).size;
      if (size === 0) {
        return null;
      }
      const length = Math.min(size, AGY_ANCHOR_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      fsSync.readSync(fd, buffer, 0, length, size - length);
      const tail = lastStepIn(buffer.toString('utf8'));
      if (tail !== null) {
        return tail;
      }
    } finally {
      fsSync.closeSync(fd);
    }
    // A tail with no parsable row means the window was one enormous row or the
    // file holds only a torn write. Read the whole file once rather than fall
    // back to an in-memory counter that would restart at one.
    return lastStepIn(fsSync.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The durable turn anchor the live driver mints for a conversation's NEXT turn,
 * or null when no durable anchor can be read.
 *
 * The value is agy's `step_index` for the row the prompt about to be sent will
 * occupy: the transcript's last step + 1 (`step_count` is `maxStep + 1`), and 0
 * for a conversation that has written no transcript yet. This is the same
 * number the history read stamps as the turn half — the step index of the
 * turn-opening row — so a reply streamed by a FRESH driver process (the
 * conversation resumed via `session/load`) shares the persisted row's turn
 * identity instead of colliding with an earlier turn's ordinal.
 *
 * Provenance: the step counter is conversation-durable, not a process counter.
 * The measured real CLI continues it across independent processes (0–2 → 3–5,
 * `docs/proposals/agy-provider-integration.md` §2.x), and the real 1.5.28 ACP
 * frames name the same step in `messageId: "step-<n>"` on `agent_message_chunk`
 * (`docs/evidence/agy-token-usage/09-acp-session-load-resume.jsonl`).
 *
 * `homeDir` exists so a criterion can point the reading at a fixture; production
 * omits it.
 */
export function resolveAgyLiveTurnAnchor(
  providerSessionId: string | null | undefined,
  homeDir: string = os.homedir(),
): number | null {
  const sessionId = typeof providerSessionId === 'string' ? providerSessionId.trim() : '';
  if (!sessionId) {
    return null;
  }
  const transcriptPath = agyTranscriptPathUnderHome(homeDir, sessionId);
  if (!fsSync.existsSync(transcriptPath)) {
    // No transcript yet: this conversation's first row will be step 0.
    return 0;
  }
  const lastStep = readLastAgyStepIndex(transcriptPath);
  // An existing file with no readable row still has no step to anchor on; the
  // caller keeps its in-memory serial rather than minting a colliding zero.
  return lastStep === null ? null : lastStep + 1;
}

/**
 * Mints one driver instance's turn keys: `agy-<appSession>-<durable anchor>`.
 *
 * The anchor survives a driver restart because it comes from the conversation's
 * transcript; the resident session's `turnSerial` restarts at one in every fresh
 * driver process, which is the restart collision this replaces. The serial is
 * kept only as the documented fallback for a conversation whose transcript
 * cannot be read, and it still advances so the turn lease keeps a unique id.
 *
 * The minted anchors are also kept MONOTONIC per app session: a transcript that
 * has not yet flushed the previous turn's rows must never hand two different
 * turns one identity.
 */
export function createAgyTurnKeyMinter(): (session: {
  appSessionId: string;
  sessionId: string | null;
  turnSerial: number;
}) => string {
  const lastTurnAnchors = new Map<string, number>();
  return (session): string => {
    session.turnSerial += 1;
    const appSessionId = session.appSessionId;
    const fileAnchor = resolveAgyLiveTurnAnchor(session.sessionId);
    const previous = lastTurnAnchors.get(appSessionId) ?? null;
    const anchor = fileAnchor === null
      ? null
      : previous === null
        ? fileAnchor
        : Math.max(fileAnchor, previous + 1);
    if (anchor === null) {
      return `agy-${appSessionId}-${session.turnSerial}`;
    }
    lastTurnAnchors.set(appSessionId, anchor);
    return `agy-${appSessionId}-${anchor}`;
  };
}
