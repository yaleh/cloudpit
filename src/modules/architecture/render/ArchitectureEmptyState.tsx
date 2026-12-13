import type { ReactNode } from 'react';

/**
 * The panel's empty state, for "no session selected", "no seeds found", and the
 * third state the seed-only check misses: the session DID resolve seeds, but the
 * granularity on screen has no node to draw.
 *
 * `message` is the base sentence every caller states. The optional fields describe
 * the VIEW-level cause of a seed-resolved empty canvas: `cause` is the classifier
 * tag, `primary` is the specific reading (e.g. `107 functions (5 mentioned in this
 * session)`), `actions` are the recovery buttons, and `sessionNote` is the
 * secondary, session-level note about names the analysis could not place. The
 * `action` prop remains for historical callers that pass a single trailing node.
 *
 * Used by `ArchitecturePanel` only.
 */
export function ArchitectureEmptyState({
  message,
  action,
  cause,
  primary,
  actions,
  sessionNote,
  unresolvedCount,
}: {
  message: string;
  action?: ReactNode;
  cause?: string;
  primary?: string | null;
  actions?: ReactNode;
  sessionNote?: string;
  unresolvedCount?: number;
}) {
  return (
    <div
      data-architecture-empty="true"
      data-architecture-empty-cause={cause}
      data-architecture-empty-unresolved-count={
        unresolvedCount === undefined ? undefined : String(unresolvedCount)
      }
      className="p-6 text-sm text-muted-foreground"
    >
      <p>{message}</p>
      {primary !== undefined && primary !== null && primary !== '' && (
        <p data-architecture-empty-primary="true" className="mt-1 font-medium text-foreground">
          {primary}
        </p>
      )}
      {actions !== undefined && actions !== null && (
        <div data-architecture-empty-actions="true" className="mt-3 flex flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
      {action !== undefined && <div className="mt-3">{action}</div>}
      {sessionNote !== undefined && sessionNote !== '' && (
        <p data-architecture-empty-session-note="true" className="mt-3 text-xs text-muted-foreground">
          {sessionNote}
        </p>
      )}
    </div>
  );
}
