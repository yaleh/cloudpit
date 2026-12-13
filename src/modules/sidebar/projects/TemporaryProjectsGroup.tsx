import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';

export type EphemeralProjectKind = 'tmp' | 'var-tmp' | 'baseline-worktree';

export type ProjectMaintenanceInfo = {
  ephemeralKind?: EphemeralProjectKind | null;
  dirMissing?: boolean;
};

type TemporaryProject = {
  projectId: string;
  displayName: string;
  fullPath?: string;
  path?: string;
} & ProjectMaintenanceInfo;

type TemporaryProjectsGroupProps = {
  projects: TemporaryProject[];
  onSelectProject: (project: TemporaryProject) => void;
  /** Opens the cleanup center with the whole temporary set pre-found. */
  onReview: () => void;
  t: TFunction;
  defaultExpanded?: boolean;
};

/**
 * The Temporary group is collapsed by default: the sidebar's normal Projects
 * list is the user's workspace, and a thousand throw-away rows must not push it
 * off the screen. The header still reports both readings the decision needs —
 * how many rows there are and how many no longer exist on disk.
 */
export default function TemporaryProjectsGroup({
  projects,
  onSelectProject,
  onReview,
  t,
  defaultExpanded = false,
}: TemporaryProjectsGroupProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  if (projects.length === 0) return null;

  const missingOnDisk = projects.filter((project) => project.dirMissing).length;
  const counts = t('temporary.counts', {
    n: projects.length,
    missing: missingOnDisk,
    defaultValue: '{{n}} · {{missing}} missing on disk',
  });

  return (
    <div className="mx-3 my-1 rounded-lg border border-border/50" data-testid="temporary-projects-group">
      <div className="flex items-center gap-1 px-2 py-1.5">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          data-testid="temporary-projects-toggle"
        >
          {expanded ? <ChevronDown className="h-3 w-3 flex-shrink-0" /> : <ChevronRight className="h-3 w-3 flex-shrink-0" />}
          <span className="truncate text-[11px] font-medium text-muted-foreground">
            {t('temporary.title', 'Temporary')}
          </span>
          <span className="flex-shrink-0 text-[10px] tabular-nums text-muted-foreground/70" data-testid="temporary-projects-counts">
            {counts}
          </span>
        </button>
        <button
          type="button"
          className="flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          onClick={onReview}
          data-testid="temporary-projects-review"
        >
          {t('temporary.review', 'Review')}
        </button>
      </div>

      {expanded ? (
        <ul className="border-t border-border/40 px-2 py-1" data-testid="temporary-projects-list">
          {projects.map((project) => (
            <li key={project.projectId}>
              <button
                type="button"
                className={cn(
                  'flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-[12px]',
                  'text-foreground hover:bg-accent/50',
                )}
                onClick={() => onSelectProject(project)}
              >
                <span className="min-w-0 flex-1 truncate">{project.displayName}</span>
                {project.dirMissing ? (
                  <span className="flex-shrink-0 text-[10px] text-amber-600 dark:text-amber-400">
                    {t('temporary.missing', 'missing')}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
