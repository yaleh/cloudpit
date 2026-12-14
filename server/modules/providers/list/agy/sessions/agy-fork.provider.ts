import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import { resolveAgyForkAnchorUserStep } from '@/modules/providers/list/agy/sessions/agy-fork-anchors.js';
import {
  type AgyPrivateStoreForkRequest,
  type AgyPrivateStoreForkResult,
  forkToNewConversation,
} from '@/modules/providers/list/agy/sessions/agy-private-store-fork.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import type { AnyRecord } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * agy's user-facing branch facet (AC-506).
 *
 * WHERE THE BRANCH COMES FROM. Not the ACP `session/fork` verb: agy's fork is
 * a split store (the child transcript keeps only the suffix while the retained
 * prefix lives in the parent's private SQLite), so a `load` of it cannot
 * rebuild the context. This facet maps the app's assistant anchor
 * (`agy-assistant-<step>`) back to the typed prompt that opened the turn and
 * hands the private-store copy to AC-505's `forkToNewConversation`. The result
 * is a NEW provider id whose store is self-contained; no ACP verb is sent.
 *
 * CAPABILITY. Mounting this facet does not itself flip `supportsSessionForking`;
 * that flag is the frontend's gate. The AC-507 real app acceptance proved the
 * whole path and flipped it on, and a direct caller can drive the provider face
 * the same way.
 *
 * FAILURE IS A REFUSAL, NOT A HALF SESSION. A source with no transcript, an
 * anchor that names no typed turn, a running source and a broken target store
 * all answer a readable error (or propagate AC-505's AppError unchanged) before
 * any app row is written.
 */

/** The injected seam: production copies the real store, tests count ACP frames. */
export type AgyForkProviderDeps = {
  forkToNewConversation?: (request: AgyPrivateStoreForkRequest) => Promise<AgyPrivateStoreForkResult>;
};

/** The non-empty JSONL rows of a transcript file; a torn line is skipped. */
async function readTranscriptRows(filePath: string): Promise<AnyRecord[]> {
  const text = await readFile(filePath, 'utf8');
  const rows: AnyRecord[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rows.push(parsed as AnyRecord);
      }
    } catch {
      // A partially written line is not a step; the fork refuses on the
      // remaining rows only when the anchor itself is unreadable.
    }
  }
  return rows;
}

export class AgyForkProvider implements IProviderFork {
  private readonly forkToNewConversation: NonNullable<AgyForkProviderDeps['forkToNewConversation']>;

  constructor(deps: AgyForkProviderDeps = {}) {
    this.forkToNewConversation = deps.forkToNewConversation ?? forkToNewConversation;
  }

  async forkSession(input: {
    providerSessionId: string;
    jsonlPath: string;
    projectPath: string;
    upToAnchorId?: string;
    title?: string;
    modelProviderId?: string | null;
    serviceProfileId?: string | null;
  }): Promise<{ providerSessionId: string; jsonlPath: string }> {
    if (!existsSync(input.jsonlPath)) {
      throw new AppError(
        `The agy transcript for conversation "${input.providerSessionId}" is missing; there is nothing to branch from.`,
        { code: 'FORK_FAILED', statusCode: 409 },
      );
    }

    const rows = await readTranscriptRows(input.jsonlPath);
    const anchorStepIndex = resolveAgyForkAnchorUserStep(rows, input.upToAnchorId);
    if (anchorStepIndex === null) {
      throw new AppError(
        `agy cannot branch at "${input.upToAnchorId ?? 'the end of the conversation'}": the anchor names no typed prompt turn in this transcript.`,
        { code: 'FORK_NOT_SUPPORTED', statusCode: 409 },
      );
    }

    let result: AgyPrivateStoreForkResult;
    try {
      result = await this.forkToNewConversation({
        sourceConversationId: input.providerSessionId,
        anchorStepIndex,
        projectPath: input.projectPath,
        serviceProfileId: input.serviceProfileId ?? null,
      });
    } catch (error) {
      // AC-505's gates are already readable AppErrors (version, running,
      // missing target); anything else is a storage failure and must still
      // reach the caller as a code rather than a bare exception.
      if (error instanceof AppError) {
        throw error;
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new AppError(`agy could not materialize the branch: ${detail}`, {
        code: 'FORK_FAILED',
        statusCode: 502,
      });
    }

    return {
      providerSessionId: result.targetConversationId,
      jsonlPath: result.targetTranscriptPath,
    };
  }
}
