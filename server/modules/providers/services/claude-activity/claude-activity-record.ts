/**
 * The package-local record guard — narrows an unknown SDK frame, part or block to
 * a plain object.
 *
 * This lives in a zero-import leaf rather than in `@/shared/utils.js` on purpose:
 * that module pulls in `node:fs`/`express`, and the schedule tracker, turn
 * tracker and task reducer in this package are required to stay free of
 * filesystem, process and network imports so their criteria prove the table or
 * phase is built from frames and not from the host. The three services read SDK
 * frames the same way, so the guard is defined exactly once here.
 */
export function readRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}
