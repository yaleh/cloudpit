import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';
import type { CockpitProject, CockpitView } from '@/modules/cockpit/contract/cockpitView';
import type { FleetReading } from '@/modules/cockpit/workspace/hooks/useCockpitFleet';

export type CockpitProjectStripProps = {
  t: TFunction;
  fleet: FleetReading;
  projects: CockpitProject[];
  view: CockpitView;
  sentProjectId: string | null;
  projectBlock: (project: CockpitProject) => { reason: string; next: string } | null;
  switchView: (next: CockpitView) => void;
  openProject: (project: CockpitProject) => void;
  loadFleet: () => Promise<void>;
};

/**
 * The project strip: the two page-local views, 「全部项目」 and the initiatives view, above one
 * row per project. A project the fleet cannot address is drawn disabled but stays
 * pointer-reachable, so a click lands a refused echo instead of nothing.
 */
export default function CockpitProjectStrip({
  t,
  fleet,
  projects,
  view,
  sentProjectId,
  projectBlock,
  switchView,
  openProject,
  loadFleet,
}: CockpitProjectStripProps) {
  return (
    <div className="relative flex w-full shrink-0 flex-col md:min-h-0 md:w-48">
      <aside
        className="flex w-full flex-row gap-1 overflow-x-auto border-b border-border/40 p-2 snap-x snap-mandatory [mask-image:linear-gradient(to_right,black_85%,transparent)] md:min-h-0 md:flex-1 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:p-3 md:snap-none md:[mask-image:none]"
        data-testid="cockpit-project-strip"
        // The strip is navigation chrome, NOT part of the stage's focus contract: the fleet
        // tiles are the declared objects, and declaring the same project twice would make
        // 「第二个」 ambiguous.
        aria-label={t('cockpit.projectStrip')}
      >
        <p className="mb-1 hidden shrink-0 text-xs uppercase tracking-wide text-muted-foreground md:block">
          {t('cockpit.projectStrip')}
        </p>
        {/*
          Two page-local views, above the project list: the observation wall (home) and
          「全部项目」 (the old fleet grid, demoted from the landing page). Each switch is a
          browser navigation, so the back button returns to the previous view.
        */}
        <button
          type="button"
          onClick={() => switchView({ type: 'wall' })}
          aria-current={view.type === 'wall' ? 'page' : undefined}
          className="min-h-11 shrink-0 snap-start rounded px-2 py-1 text-left text-xs text-foreground hover:bg-accent md:min-h-0"
          data-testid="cockpit-nav-wall"
        >
          {t('cockpit.wallView')}
        </button>
        <button
          type="button"
          onClick={() => switchView({ type: 'fleet' })}
          aria-current={view.type === 'fleet' ? 'page' : undefined}
          className="min-h-11 shrink-0 snap-start rounded px-2 py-1 text-left text-xs text-foreground hover:bg-accent md:min-h-0"
          data-testid="cockpit-nav-fleet"
        >
          {t('cockpit.fleetView')}
        </button>
        {/*
          The cross-project view: one row per initiative, with the decision queue beside it.
          It sits with the other page-local views so the browser's back button returns here.
        */}
        <button
          type="button"
          onClick={() => switchView({ type: 'initiatives' })}
          aria-current={view.type === 'initiatives' ? 'page' : undefined}
          className="min-h-11 shrink-0 snap-start rounded px-2 py-1 text-left text-xs text-foreground hover:bg-accent md:min-h-0"
          data-testid="cockpit-nav-initiatives"
        >
          {t('cockpit.initiativesView')}
        </button>
        {fleet.status === 'loading' && (
          <p className="text-xs text-muted-foreground">{t('cockpit.loading')}</p>
        )}
        {fleet.status === 'error' && (
          <button
            type="button"
            onClick={() => void loadFleet()}
            className="min-h-[44px] min-w-[44px] shrink-0 snap-start rounded border border-border/60 px-2 py-1 text-xs text-foreground hover:bg-accent md:min-h-0 md:min-w-0"
            data-testid="cockpit-fleet-retry"
          >
            {t('cockpit.retry')}
          </button>
        )}
        {projects.map((project) => {
          // A project the fleet cannot address (or whose driver is unavailable) is drawn as
          // disabled — lower contrast, `aria-disabled`, and its reason as the tooltip — but it
          // stays pointer-reachable: the click lands a refused echo instead of nothing.
          const blocked = projectBlock(project);
          return (
            <button
              key={project.projectId}
              type="button"
              onClick={() => openProject(project)}
              aria-disabled={blocked === null ? undefined : true}
              className={cn(
                // A phone gets the 44×44 touch floor on every strip item, and `snap-start`
                // lands a scrolled row on a whole chip rather than mid-name. The name is not
                // ellipsized on a phone (`md:truncate` only keeps the desktop column at 12rem):
                // the strip scrolls the ITEM in and out instead of cutting the word.
                'min-h-[44px] min-w-[44px] shrink-0 snap-start rounded px-2 py-1 text-left text-xs md:min-h-0 md:min-w-0 md:truncate',
                blocked === null
                  ? 'text-foreground hover:bg-accent'
                  : 'cursor-not-allowed text-muted-foreground',
              )}
              data-testid="cockpit-project-strip-item"
              data-project-openable={blocked === null ? 'true' : 'false'}
              data-cockpit-sent={sentProjectId === project.projectId ? 'true' : undefined}
              title={blocked === null ? project.projectPath : blocked.reason}
            >
              {project.name}
              {sentProjectId === project.projectId && (
                <span className="ml-1 text-xs text-emerald-600 dark:text-emerald-400">
                  {t('cockpit.sent')}
                </span>
              )}
            </button>
          );
        })}
      </aside>
      {/*
        THE RIGHT-EDGE FADE. A phone cannot draw a 12rem column, so the strip is one horizontal
        row; when the projects outrun the width there is no scrollbar to say so, and a name
        ending flush at the edge reads as the whole list. The fade says 「there is more」, and
        the container's mask keeps the fade honest as the row scrolls under it. Desktop keeps
        its own column and hides it.
      */}
      <div
        aria-hidden="true"
        data-testid="cockpit-project-strip-fade"
        className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent md:hidden"
      />
    </div>
  );
}
