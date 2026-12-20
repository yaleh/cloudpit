import type { Dispatch, SetStateAction } from 'react';

import { useEnsureTabVisible } from '@/shared/hooks/useEnsureTabVisible';
import type { AppTab, Project } from '@/shared/types';

/**
 * The architecture tab is visible for every selected project.
 *
 * It used to be gated on the listing's `hasArchguardCache` Tier-1 reading, which
 * made a project that had never been analysed unable to reach the very tab that
 * offers the first analysis — a bootstrap deadlock. The tab now opens
 * unconditionally; the panel itself distinguishes an ABSENT cache (a normal
 * first-run state that offers a project-level analysis) from an unreadable one
 * (an analysis-data problem with a recovery path).
 *
 * Kept as a pure function so `WorkspaceMain` and its test read the same rule
 * instead of restating `Boolean(project)`.
 */
export const isArchitectureTabVisible = (project: Project | null): boolean =>
  project !== null;

/**
 * Closes the architecture tab when the selected project no longer offers it.
 *
 * Mirrors WorkspaceMain's Tasks/Browser/Quay guards: a tab that is no longer in
 * the list must not stay the active view, so a project switch — or a Tier-1
 * reading that flips to false — snaps back to chat rather than leaving an
 * unreachable pane mounted.
 */
export function useEnsureArchitectureTabVisible(
  shouldShowArchitectureTab: boolean,
  activeTab: AppTab,
  setActiveTab: Dispatch<SetStateAction<AppTab>>,
): void {
  useEnsureTabVisible(shouldShowArchitectureTab, 'architecture', activeTab, setActiveTab);
}
