/**
 * React binding for the git panel owner.
 *
 * Every rule lives in `createGitPanelController` (React-free); this hook only
 * subscribes the panel to its snapshot. See `gitPanelController.ts`.
 */
import {
  createGitPanelController,
  type GitPanelController,
  type UseGitPanelControllerOptions,
} from '@/modules/git-panel/utils/gitPanelController';
import { useController } from '@/shared/hooks/useController';

export type { GitPanelController, UseGitPanelControllerOptions };

export function useGitPanelController(options: UseGitPanelControllerOptions): GitPanelController {
  return useController(createGitPanelController, options);
}
