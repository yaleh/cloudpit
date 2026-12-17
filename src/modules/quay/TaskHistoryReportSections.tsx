import type {
  TaskHistoryReportEvidenceRef,
  TaskHistoryReportJudgment,
  TaskHistoryReportReading,
} from '@/modules/quay/taskHistoryReportModel';
import { taskEvidenceBoardPath, taskEvidenceQuayUri } from '@/modules/quay/taskHistoryReportModel';

/**
 * The report's semantic body, and the ONE evidence control it reuses.
 *
 * An evidence ref becomes a button that focuses the task when the project's board already
 * declares that task in its rail, and a link to the project board otherwise. Both carry the
 * explicit task id and (when the fleet registers the project) the canonical
 * `quay://<project>/task/<id>` address. Nothing here mints an address from a session.
 */

type EvidenceLinkProps = {
  taskId: string;
  fleetProjectId: string | null;
  projectId: string;
  focusableUris?: ReadonlySet<string>;
  onFocusTask?: (uri: string) => void;
};

type SectionProps = Omit<EvidenceLinkProps, 'taskId'>;

export function EvidenceLink({ taskId, fleetProjectId, projectId, focusableUris, onFocusTask }: EvidenceLinkProps) {
  const uri = taskEvidenceQuayUri(fleetProjectId, taskId);
  const focusable = uri !== null && focusableUris?.has(uri) === true && onFocusTask !== undefined;
  const shared = {
    'data-testid': 'task-history-evidence',
    'data-task-id': taskId,
    'data-quay-task-uri': uri ?? undefined,
    'data-focusable': focusable ? 'true' : undefined,
  } as const;
  const className = 'rounded border border-border/60 px-1.5 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted';
  return focusable ? (
    <button type="button" onClick={() => onFocusTask(uri)} className={className} {...shared}>
      {taskId}
    </button>
  ) : (
    <a
      href={taskEvidenceBoardPath(projectId)}
      title="Open this task on the project's Quay board"
      className={className}
      {...shared}
    >
      {taskId}
    </a>
  );
}

function EvidenceList({ refs, ...link }: { refs: readonly TaskHistoryReportEvidenceRef[] } & SectionProps) {
  const seen = new Set<string>();
  const unique = refs.filter((ref) => {
    const key = `${ref.taskId}:${ref.section ?? ''}:${ref.startLine ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (unique.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1" data-testid="task-history-evidence-list">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Evidence</span>
      {unique.map((ref) => (
        <EvidenceLink key={`${ref.taskId}:${ref.section ?? ''}:${ref.startLine ?? ''}`} taskId={ref.taskId} {...link} />
      ))}
    </div>
  );
}

function JudgmentRow({ judgment, ...link }: { judgment: TaskHistoryReportJudgment } & SectionProps) {
  return (
    <li
      className="rounded border border-amber-500/30 bg-amber-500/5 p-2"
      data-testid="task-history-judgment"
      data-judgment-id={judgment.judgmentId}
    >
      <p className="text-xs font-semibold text-foreground">{judgment.question}</p>
      <p className="mt-0.5 text-[10px] uppercase tracking-wide text-amber-700 dark:text-amber-300">
        Open human judgment · {judgment.triggerKind}
      </p>
      <ul className="mt-1 space-y-1">
        {judgment.candidateInterpretations.map((candidate) => (
          <li key={candidate.id} className="text-[11px] text-muted-foreground" data-testid="task-history-judgment-candidate">
            <span className="text-foreground">Candidate:</span> {candidate.interpretation}
            <EvidenceList refs={[...candidate.evidenceFor, ...candidate.evidenceAgainst]} {...link} />
          </li>
        ))}
      </ul>
      <EvidenceList refs={[...judgment.negativeEvidence, ...judgment.positiveEvidence]} {...link} />
    </li>
  );
}

/** The served reading's two clearly separated groups: Quay facts, then model interpretation. */
export function TaskHistoryReportReadingBody({ reading, ...link }: { reading: TaskHistoryReportReading } & SectionProps) {
  const statusCounts = Object.entries(reading.mechanical.statusCounts).sort(([left], [right]) => left.localeCompare(right));
  return (
    <div className="space-y-3">
      <p className="text-[11px] text-muted-foreground" data-testid="task-history-provenance">
        Model interpretation from <span className="font-medium text-foreground">{reading.run.model}</span>
        {' '}({reading.run.providerId}) · prompt {reading.run.promptVersion} · schema {reading.run.schemaVersion}
        {' '}· snapshot <span className="font-mono">{reading.run.snapshotHash.slice(0, 18)}…</span>
      </p>

      <section className="rounded border border-border/60 p-2" data-testid="task-history-mechanical" data-source="quay-authority">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-foreground">Mechanical facts · Quay authority</h4>
        <p className="mt-1 text-[11px] text-muted-foreground" data-testid="task-history-mechanical-counts">
          {reading.mechanical.taskCount} frozen tasks
          {statusCounts.length === 0 ? '' : ` · ${statusCounts.map(([status, count]) => `${status} ${count}`).join(' · ')}`}
        </p>
        <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
          facts {reading.mechanical.mechanicalFactsHash.slice(0, 18)}…
        </p>
      </section>

      <section data-testid="task-history-semantic" data-source="model-interpretation">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-foreground">Recent developments · model interpretation</h4>
        {reading.developments.length === 0 ? (
          <p className="text-xs text-muted-foreground">No developments in this report.</p>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {reading.developments.slice(0, 5).map((development) => (
              <li key={development.id} className="rounded border border-border/50 p-2 text-xs" data-testid="task-history-development">
                <p className="font-semibold text-foreground">{development.themeTitle ?? development.themeId}</p>
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  {development.at ?? 'no timestamp'} · <span className="font-mono">{development.taskId}</span>
                </p>
                <p className="mt-1">{development.expectation}</p>
                <p className="mt-0.5 text-muted-foreground">→ {development.interpretation}</p>
                <p className="mt-0.5 text-[11px]">Boundary: {development.currentBoundary}</p>
                <EvidenceList refs={development.evidence} {...link} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section data-testid="task-history-open-items">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-foreground">Open items</h4>
        {reading.openItems.length === 0 ? (
          <p className="text-xs text-muted-foreground">No open items.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {reading.openItems.map((item) => (
              <li key={item.id} className="rounded border border-border/50 p-2 text-xs" data-testid="task-history-open-item">
                <p className="font-medium text-foreground">{item.question}</p>
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  {item.category} · {item.status} · <span className="font-mono">{item.source}</span>
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {item.taskIds.map((taskId) => (
                    <EvidenceLink key={taskId} taskId={taskId} {...link} />
                  ))}
                </div>
                <EvidenceList refs={item.evidence} {...link} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section data-testid="task-history-judgments">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-foreground">Open judgments · need a human ruling</h4>
        {reading.judgments.length === 0 ? (
          <p className="text-xs text-muted-foreground">No open judgments.</p>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {reading.judgments.map((judgment) => (
              <JudgmentRow key={judgment.judgmentId} judgment={judgment} {...link} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
