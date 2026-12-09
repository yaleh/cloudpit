import * as React from 'react';

import { useIsExportingTranscript } from '@/modules/chat-session';

export type TranscriptDetailsProps = {
  /** The always-visible header line of the disclosure. */
  summary: React.ReactNode;
  summaryClassName?: string;
  children: React.ReactNode;
  className?: string;
  /** Sets `data-error-details` on the root (the machine-readable error block's marker). */
  dataErrorDetails?: boolean;
};

/**
 * The transcript's `<details>` disclosure, with "closed" meaning "not mounted".
 *
 * A native `<details>` hides its closed content with the UA's own style, but the
 * content stays in the document: `textContent`, a DOM snapshot and every text
 * extractor still read the folded monitor event list, the compaction summary or
 * the error-detail block while the fold is shut. The transcript's invariant is
 * that a closed fold carries no body text at all — the same rule the shared
 * `CollapsibleContent` holds — so this wrapper renders its children only while
 * the fold is open.
 *
 * The native `<details>`/`<summary>` markup and its toggle semantics are kept;
 * only the body's mount follows the open state. An export has no one to click,
 * so `useIsExportingTranscript` forces the fold open, exactly as the other
 * transcript disclosures do.
 *
 * Rendered by chat's MessageComponent for the compaction summary, the Monitor
 * event list and the error row's machine-readable half.
 */
export function TranscriptDetails({
  summary,
  summaryClassName = 'cursor-pointer text-xs text-gray-500 hover:text-foreground dark:text-gray-400',
  children,
  className,
  dataErrorDetails = false,
}: TranscriptDetailsProps) {
  const isExporting = useIsExportingTranscript();
  const [open, setOpen] = React.useState(false);
  const isOpen = open || isExporting;

  return (
    <details
      className={className}
      open={isOpen}
      data-transcript-details="true"
      {...(dataErrorDetails ? { 'data-error-details': 'true' } : {})}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className={summaryClassName}>{summary}</summary>
      {isOpen ? children : null}
    </details>
  );
}

TranscriptDetails.displayName = 'TranscriptDetails';
