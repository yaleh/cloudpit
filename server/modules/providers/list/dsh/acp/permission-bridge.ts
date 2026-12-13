import type { AnyRecord } from '@/shared/types.js';
import { isRecord } from '@/shared/utils.js';
import { readPermissionToolName } from '@/modules/providers/shared/permission-tool-names.js';

/**
 * The DSH ACP permission wire mapping (M2b).
 *
 * Measured (`docs/proposals/dsh-provider-integration.md` §3): the agent asks
 * with `session/request_permission` carrying `{sessionId, toolCall, options}`
 * where the measured option pair is `allow-once` (`allow_once`) and
 * `reject-once` (`reject_once`), and answers with
 * `{outcome:{outcome:'selected',optionId}}`.
 *
 * Two boundaries this module owns, and nothing else:
 *
 *   · ONLY the explicit once-options are selectable. `allow_always` and any
 *     permanent whitelist are `not-evaluated` (proposal §6): this module never
 *     selects such an option, and a request that offers nothing else is
 *     answered with ACP's own `cancelled` outcome rather than a fabricated
 *     selection.
 *   · The client advertises NO terminal or filesystem delegation. The measured
 *     `initialize` request carried `clientCapabilities: {}`, and the agent does
 *     not require more; widening it would hand the agent capabilities no
 *     criterion has exercised.
 *
 * Secret redaction lives here too, because the payload crosses from the agent
 * into the approval card, the notification channels and the audit records —
 * the one place where a credential in a tool input could be copied outward.
 */

/** The two option ids the measured agent offers. */
export const DSH_PERMISSION_OPTION = {
  allow: 'allow-once',
  reject: 'reject-once',
} as const;

export type DshPermissionAction = keyof typeof DSH_PERMISSION_OPTION;

/** The option kinds each action may select. `allow_always` is deliberately absent. */
export const DSH_PERMISSION_ACTION_KINDS = {
  allow: ['allow_once'],
  reject: ['reject_once'],
} as const;

/**
 * The client capabilities the ACP `initialize` request advertises.
 *
 * Frozen and empty on purpose: DSH never asked for terminal/filesystem
 * delegation, and this build does not implement it. Read by `host.ts` at
 * initialize time so there is exactly one declaration.
 */
export const DSH_CLIENT_CAPABILITIES: Readonly<Record<string, never>> = Object.freeze({});

/**
 * What this build advertises about client capabilities, stated for a criterion
 * to read directly (the wire frame is the same fact, but a frame log is a
 * test-only artifact).
 */
export const DSH_ACP_CLIENT_CAPABILITY_DECLARATION = Object.freeze({
  clientCapabilities: DSH_CLIENT_CAPABILITIES,
  terminal: 'not-advertised',
  filesystem: 'not-advertised',
  supportedPermissionKinds: ['allow_once', 'reject_once'],
  allowAlways: 'not-evaluated',
});

/**
 * Permanent authorization (`allow_always`, whitelist) is not evaluated: no
 * measurement exists (proposal §6), so no option id is ever selectable for it.
 */
export const DSH_PERMANENT_PERMISSION_SEMANTICS = 'not-evaluated' as const;

/** The placeholder a redacted value is replaced with. */
export const DSH_REDACTED_VALUE = '[redacted]';

/**
 * Keys whose values must never leave this process: credentials, tokens, env
 * blocks and the headers that carry them. Matched case-insensitively against
 * the KEY, never against content.
 */
const SECRET_KEY_RE = /(secret|token|passw|passphrase|api[-_]?key|authorization|cookie|credential|private[-_]?key)/i;

/** One offered option as the measured agent sends it. */
export type DshAcpPermissionOption = {
  optionId?: string;
  name?: string;
  kind?: string;
};

/** The server's `session/request_permission` payload, as the measured server sends it. */
export type DshAcpPermissionRequest = {
  sessionId?: string;
  toolCall?: AnyRecord;
  options?: DshAcpPermissionOption[];
  [key: string]: unknown;
};

/* -------------------------------------------------------------------------- */
/* Wire mapping                                                               */
/* -------------------------------------------------------------------------- */

const MAX_REDACTION_DEPTH = 8;
const MAX_REDACTION_ENTRIES = 200;

const isSecretKey = (key: string): boolean => SECRET_KEY_RE.test(key) || key.toLowerCase() === 'env';

/**
 * Copies one payload with secret-bearing values replaced.
 *
 * The copy is what the approval card, the notifications and the resolutions
 * carry; the original request is never mutated, so the ACP reply still answers
 * the frame the agent sent. Depth and entry count are bounded because this runs
 * on a remote-controlled payload.
 */
export function redactDshPermissionPayload(value: unknown, depth = 0): unknown {
  if (depth > MAX_REDACTION_DEPTH) return DSH_REDACTED_VALUE;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_REDACTION_ENTRIES).map((entry) => redactDshPermissionPayload(entry, depth + 1));
  }
  if (!isRecord(value)) return value;

  const redacted: Record<string, unknown> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (count >= MAX_REDACTION_ENTRIES) break;
    count += 1;
    redacted[key] = isSecretKey(key)
      ? DSH_REDACTED_VALUE
      : redactDshPermissionPayload(entry, depth + 1);
  }
  return redacted;
}

/** The `toolCall` body of one request, or an empty record when it is absent. */
function readToolCall(request: DshAcpPermissionRequest): AnyRecord {
  return isRecord(request.toolCall) ? request.toolCall : {};
}

/**
 * The `permission_request` frame's `toolName` for one request.
 *
 * The measured request names only `toolCallId`; `name`/`title`/`kind` are the
 * honest fallbacks a future build may add. The reading is shared
 * (`shared/permission-tool-names.ts`); DSH's only difference is the placeholder
 * used when nothing is named.
 */
export function dshPermissionToolName(request: DshAcpPermissionRequest): string {
  return readPermissionToolName(request, 'dsh_tool');
}

/** The tool call id a criterion pairs the permission with the transcript rows. */
export function dshPermissionToolCallId(request: DshAcpPermissionRequest): string | null {
  const toolCallId = readToolCall(request).toolCallId;
  return typeof toolCallId === 'string' && toolCallId ? toolCallId : null;
}

/** The redacted input shown in the approval card: what the agent would do. */
export function dshPermissionInput(request: DshAcpPermissionRequest): unknown {
  const toolCall = readToolCall(request);
  const payload = toolCall.rawInput ?? toolCall.args ?? toolCall.input ?? toolCall;
  return redactDshPermissionPayload(payload);
}

/** The option ids one request offers, verbatim and in wire order. */
export function dshPermissionOptionIds(request: DshAcpPermissionRequest): string[] {
  const options = Array.isArray(request.options) ? request.options : [];
  const ids: string[] = [];
  for (const option of options) {
    if (!isRecord(option)) continue;
    if (typeof option.optionId === 'string' && option.optionId) {
      ids.push(option.optionId);
    }
  }
  return ids;
}

/**
 * The option id one decision selects, copied from the request.
 *
 * Options are matched by the once-kind first (`allow_once`/`reject_once` are
 * the measured kinds) and then by the measured option id. `allow_always` and
 * `reject_always` are never selected — permanent authorization is
 * not-evaluated — so a request offering only those answers `null`, which the
 * caller turns into ACP's `cancelled` outcome rather than a widened grant.
 */
export function dshPermissionOptionId(
  request: DshAcpPermissionRequest,
  action: DshPermissionAction,
): string | null {
  const options = Array.isArray(request.options) ? request.options : [];
  const kinds: readonly string[] = DSH_PERMISSION_ACTION_KINDS[action];
  for (const option of options) {
    if (!isRecord(option)) continue;
    if (
      typeof option.kind === 'string'
      && kinds.includes(option.kind)
      && typeof option.optionId === 'string'
      && option.optionId
    ) {
      return option.optionId;
    }
  }
  for (const option of options) {
    if (!isRecord(option)) continue;
    if (option.optionId === DSH_PERMISSION_OPTION[action]) {
      return option.optionId;
    }
  }
  return null;
}

/** The JSON-RPC result for one once-decision. */
export function buildDshPermissionResult(
  request: DshAcpPermissionRequest,
  action: DshPermissionAction,
): AnyRecord {
  const optionId = dshPermissionOptionId(request, action);
  if (!optionId) {
    return { outcome: { outcome: 'cancelled' } };
  }
  return { outcome: { outcome: 'selected', optionId } };
}

/** The JSON-RPC result for a cancelled request: ACP's own cancelled outcome. */
export function buildDshPermissionCancelledResult(): AnyRecord {
  return { outcome: { outcome: 'cancelled' } };
}
