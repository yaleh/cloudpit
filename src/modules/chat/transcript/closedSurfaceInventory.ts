/**
 * The transcript's closed-state disclosures, and how each one makes "closed"
 * mean "the body is not in the text".
 *
 * The rule this file exists to make checkable:
 *
 *   A closed disclosure in the transcript carries no body text. Not "is painted
 *   at zero height", not "sits under `data-state=closed`" — the body is not in
 *   the document, so `textContent`, a snapshot and a screen reader cannot read
 *   a word the user has folded away.
 *
 * Every entry names the implementation that satisfies the rule, so a reader can
 * follow the claim to source; `closedSurfaceUnmountInvariant.test.tsx` reads the
 * same entries, checks each file still contains the unmount evidence, and fails
 * when a transcript component grows a disclosure signal that no entry names.
 *
 * Two categories of closed text are deliberately NOT bodies and are recorded on
 * the entry instead:
 *
 *   - the always-visible header/preview a row shows while folded (a Bash
 *     command, a tool-error preview, a work-segment title). That text is the
 *     row, not hidden content, and it is meant to be readable;
 *   - a native `<details>` header (`summary`), which is likewise the visible
 *     row.
 *
 * What no entry may do is keep the folded body mounted and hide it with a
 * zero-height utility: that is the bypass the prior defect shipped, and it is
 * what the static scan rejects (`grid-rows-[0fr]` / `max-h-0` outside the one
 * registered primitive).
 */

export type ClosedSurfaceStrategy =
  /** Delegates to the shared `CollapsibleContent`, which renders children only while open. */
  | 'shared-primitive-unmount'
  /** The component itself renders its body only in the open branch. */
  | 'conditional-render'
  /** A native `<details>` whose body is conditionally mounted while open. */
  | 'native-details-controlled';

export type TranscriptClosedSurface = {
  id: string;
  /** The component that owns the disclosure. */
  component: string;
  /** Every source file that implements it, repo-relative. */
  files: string[];
  strategy: ClosedSurfaceStrategy;
  /**
   * Source fragments the static test requires to still be present. Each is a
   * piece of the unmount branch, not a free-form description.
   */
  unmountEvidence: string[];
  /**
   * What the closed state still carries. This is visible header/preview text,
   * never hidden body text; the empty string means the closed state carries no
   * text of its own.
   */
  closedHeader: string;
};

export const TRANSCRIPT_CLOSED_SURFACES: TranscriptClosedSurface[] = [
  {
    id: 'shared-collapsible-content',
    component: 'CollapsibleContent',
    files: ['src/shared/ui/Collapsible.tsx'],
    strategy: 'shared-primitive-unmount',
    unmountEvidence: ['open ? children : null'],
    closedHeader: '',
  },
  {
    id: 'reasoning-content',
    component: 'ReasoningContent',
    files: ['src/modules/chat/transcript/content/Reasoning.tsx'],
    strategy: 'shared-primitive-unmount',
    unmountEvidence: ['<CollapsibleContent'],
    closedHeader: 'the reasoning trigger line (thinking / duration), never the reasoning body',
  },
  {
    id: 'work-segment-record',
    component: 'WorkSegmentRecord',
    files: ['src/modules/chat/transcript/WorkSegmentRecord.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['{expanded && ('],
    closedHeader: 'the run title: action, tool preview, count and elapsed span',
  },
  {
    id: 'tool-group-container',
    component: 'ToolGroupContainer',
    files: ['src/modules/chat/transcript/rows/ToolGroupContainer.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['{showChildren && ('],
    closedHeader: 'the group header: tool label, count and diff totals',
  },
  {
    id: 'collapsible-section',
    component: 'CollapsibleSection',
    files: ['src/modules/chat/tools/CollapsibleSection.tsx'],
    strategy: 'shared-primitive-unmount',
    unmountEvidence: ['<CollapsibleContent>'],
    closedHeader: 'the section title / tool name row',
  },
  {
    id: 'collapsible-display',
    component: 'CollapsibleDisplay',
    files: ['src/modules/chat/tools/CollapsibleDisplay.tsx'],
    strategy: 'shared-primitive-unmount',
    unmountEvidence: ['<CollapsibleSection', '<CollapsibleContent>'],
    closedHeader: 'the tool section header and, when enabled, the nested raw-params trigger',
  },
  {
    id: 'plan-display',
    component: 'PlanDisplay',
    files: ['src/modules/chat/tools/PlanDisplay.tsx'],
    strategy: 'shared-primitive-unmount',
    unmountEvidence: ['<CollapsibleContent>'],
    closedHeader: 'the plan title row',
  },
  {
    id: 'subagent-panel',
    component: 'SubagentPanel',
    files: ['src/modules/chat/tools/SubagentPanel.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['{showTimeline && ('],
    closedHeader: 'the agent header: type, description, status and tool count',
  },
  {
    id: 'bash-command-display',
    component: 'BashCommandDisplay',
    files: ['src/modules/chat/tools/BashCommandDisplay.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['{open && hasOutput && (', '{open && !hasOutput && !isExporting && ('],
    closedHeader:
      'the command line, its description and the output line count; the output body and the waiting/empty status body are open-only',
  },
  {
    id: 'tool-error-display',
    component: 'ToolErrorDisplay',
    files: ['src/modules/chat/tools/ToolErrorDisplay.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['{open && hasContent && (', 'data-tool-error-body'],
    closedHeader: 'the one-line truncated error preview (the same sentence the opened body expands)',
  },
  {
    id: 'memory-citations',
    component: 'MemoryCitations',
    files: ['src/modules/chat/transcript/content/MemoryCitations.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['{isOpen && ('],
    closedHeader: 'the "Used N memories" summary',
  },
  {
    id: 'resident-session-badge',
    component: 'ResidentSessionBadge',
    files: ['src/modules/chat/transcript/ResidentSessionBadge.tsx'],
    strategy: 'conditional-render',
    unmountEvidence: ['open && anchor'],
    closedHeader: 'the badge pill itself (resident state word)',
  },
  {
    id: 'resident-diagnostic-identifiers',
    component: 'ResidentStatusBar',
    files: ['src/modules/chat/transcript/ResidentStatusBar.tsx'],
    strategy: 'native-details-controlled',
    unmountEvidence: ['<details', '{diagnosticsOpen ? ('],
    closedHeader: 'the "Diagnostic identifiers" `<summary>` line; the rows are technical ids, never a body preview',
  },
  {
    id: 'transcript-details',
    component: 'TranscriptDetails',
    files: ['src/modules/chat/transcript/content/TranscriptDetails.tsx'],
    strategy: 'native-details-controlled',
    unmountEvidence: ['isOpen ? children : null'],
    closedHeader: 'the `<summary>` line',
  },
  {
    id: 'message-component-native-folds',
    component: 'MessageComponent (compaction summary, Monitor events, error details)',
    files: ['src/modules/chat/transcript/rows/MessageComponent.tsx'],
    strategy: 'native-details-controlled',
    unmountEvidence: ['<TranscriptDetails'],
    closedHeader: 'the `<summary>` line of each fold (full summary / Monitor events / error code)',
  },
];
