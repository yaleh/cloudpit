import { isRecord } from '@/shared/utils.js';

/**
 * Shared naming of the tool a `session/request_permission` asks about.
 *
 * The measured ACP dialects carry the tool's identity on the request's
 * `toolCall` body. agy names it (`run_command`); CodeBuddy/DSH builds may name
 * only `toolCallId`, so `name` → `title` → `kind` is the honest fallback chain
 * every provider uses. The only provider difference is the placeholder returned
 * when the body names nothing — passed in by the caller, which is what keeps
 * the approval card attributable to the provider that produced it.
 */

/** The tool name one permission request reports, or `fallback` when it names none. */
export function readPermissionToolName(
  request: { toolCall?: unknown },
  fallback: string,
): string {
  const toolCall: Record<string, unknown> = isRecord(request.toolCall) ? request.toolCall : {};
  for (const key of ['name', 'title', 'kind'] as const) {
    const value = toolCall[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return fallback;
}
