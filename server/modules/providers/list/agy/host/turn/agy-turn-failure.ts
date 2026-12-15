/**
 * Projects a caught failure onto a turn's structured error field, and from
 * there onto the driver's `kind: error` frame and stderr log line.
 *
 * An `AppError` already carries the stable `code`, HTTP `statusCode` and
 * structured `details` (for a timeout: mode/elapsed/last-update/in-flight
 * tools). Reading only `message` flattens those to one sentence; keeping the
 * machine-readable half is what lets a client tell the three ACP timeout
 * instruments apart. This module holds the failure shape's projections only —
 * no process, no connection, no driver — so evaluating it stays a leaf.
 */
import type { AgyTurnFailure } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import { AppError } from '@/shared/utils.js';

/** Projects a caught failure onto the turn's structured error field. */
export function agyTurnFailure(error: unknown): AgyTurnFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof AppError) {
    return { message, code: error.code, statusCode: error.statusCode, details: error.details };
  }
  return { message };
}

/**
 * The frame's optional machine-readable fields: a plain failure (no
 * code/status/details) spreads `{}` instead of growing null-valued keys.
 */
export function agyFailureFrameExtras(failure: AgyTurnFailure): {
  code?: string;
  statusCode?: number;
  details?: unknown;
} {
  const extras: { code?: string; statusCode?: number; details?: unknown } = {};
  if (failure.code !== undefined) extras.code = failure.code;
  if (failure.statusCode !== undefined) extras.statusCode = failure.statusCode;
  if (failure.details !== undefined) extras.details = failure.details;
  return extras;
}

/** One operator-readable line for `server.log` (the driver's stderr). */
export function formatAgyPromptFailure(failure: AgyTurnFailure): string {
  return (
    `[agy] ACP prompt failed code=${failure.code ?? 'unknown'} `
    + `statusCode=${failure.statusCode ?? 'unknown'} `
    + `details=${JSON.stringify(failure.details ?? null)} :: ${failure.message}`
  );
}
