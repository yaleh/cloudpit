/**
 * Parameter readers shared by the cockpit's built-in content executors.
 *
 * The two executors (`session.send` / `session.start`) read their params and translate a
 * control-service refusal to an HTTP status in exactly the same way; only the executor id
 * that prefixes an invalid-parameter message differs. These two functions are that shared
 * meaning: one reader for a required non-empty string, one map from a refusal code to the
 * status the confirmation route answers. They live beside the executors (not in the cards
 * barrel) because they are internal to the two of them — nothing else declares an executor.
 *
 * `AppError` is the shared server error type, so this file adds no out-edge beyond
 * `server/shared/**` and stays inside the cockpit leaf (AC-394).
 */
import { AppError } from '@/shared/utils.js';

/**
 * Reads a non-empty string parameter, or states why it cannot.
 *
 * `action` is the executor id (`session.send` / `session.start`), so the message names the
 * operation that refused the request while the caller's field name is quoted verbatim.
 */
export function requiredString(
  params: Record<string, unknown>,
  field: string,
  action: string,
): string {
  const value = params[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(`${action} requires a non-empty \`${field}\``, {
      code: 'INVALID_REQUEST',
      statusCode: 400,
    });
  }
  return value;
}

/**
 * The HTTP status a control-service refusal maps to. The code is preserved verbatim by the
 * caller; only the status is chosen here, so every executor answers one stable vocabulary.
 */
export function refusalStatus(code: string): number {
  switch (code) {
    case 'SESSION_NOT_FOUND':
      return 404;
    case 'RUN_IN_PROGRESS':
      return 409;
    case 'FORBIDDEN':
      return 403;
    case 'UNSUPPORTED_PROVIDER':
      return 400;
    default:
      return 502;
  }
}
