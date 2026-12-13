/**
 * The working-tree command half of the git panel owner: discarding, deleting
 * an untracked file, and staging/unstaging the selected paths.
 *
 * Composed by `gitPanelController.ts`; one write path per command:
 *   discardChanges/deleteUntrackedFile -> gitStatus, gitDiff (via fetchGitStatus)
 *   stageFiles/unstageFiles -> gitStatus, gitDiff, operationError
 */
import { api } from '@/shared/api';
import { readJson } from '@/modules/git-panel/utils/gitPanelStatusController';
import type { ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { GitOperationResponse, Project } from '@/shared/types';

export type GitPanelChangesArgs = {
  hooks: ReactFreeHooks;
  selectedProject: Project | null;
  setOperationError: (error: string | null) => void;
  fetchGitStatus: () => Promise<void>;
};

export type GitPanelChangesRuntime = {
  discardChanges: (filePath: string) => Promise<void>;
  deleteUntrackedFile: (filePath: string) => Promise<void>;
  stageFiles: (files: string[]) => Promise<boolean>;
  unstageFiles: (files: string[]) => Promise<boolean>;
};

export function createGitPanelChanges(args: GitPanelChangesArgs): GitPanelChangesRuntime {
  const { hooks, selectedProject, setOperationError, fetchGitStatus } = args;

  const discardChanges = hooks.useCallback(
    async (filePath: string) => {
      if (!selectedProject) {
        return;
      }

      try {
        const response = await api.git.discard(selectedProject.projectId, filePath);

        const data = await readJson<GitOperationResponse>(response);
        if (data.success) {
          void fetchGitStatus();
          return;
        }

        console.error('Discard failed:', data.error);
      } catch (error) {
        console.error('Error discarding changes:', error);
      }
    },
    [fetchGitStatus, selectedProject],
  );

  const deleteUntrackedFile = hooks.useCallback(
    async (filePath: string) => {
      if (!selectedProject) {
        return;
      }

      try {
        const response = await api.git.deleteUntracked(selectedProject.projectId, filePath);

        const data = await readJson<GitOperationResponse>(response);
        if (data.success) {
          void fetchGitStatus();
          return;
        }

        console.error('Delete failed:', data.error);
      } catch (error) {
        console.error('Error deleting untracked file:', error);
      }
    },
    [fetchGitStatus, selectedProject],
  );

  const stageFiles = hooks.useCallback(
    async (files: string[]) => {
      if (!selectedProject || files.length === 0) {
        return false;
      }

      try {
        const response = await api.git.stage(selectedProject.projectId, files);

        const data = await readJson<GitOperationResponse>(response);
        if (!data.success) {
          setOperationError(data.error ?? 'Stage failed');
          return false;
        }

        // Refresh so the Staged section re-syncs from the real index.
        await fetchGitStatus();
        return true;
      } catch (error) {
        setOperationError(error instanceof Error ? error.message : 'Stage failed');
        return false;
      }
    },
    [fetchGitStatus, selectedProject, setOperationError],
  );

  const unstageFiles = hooks.useCallback(
    async (files: string[]) => {
      if (!selectedProject || files.length === 0) {
        return false;
      }

      try {
        const response = await api.git.unstage(selectedProject.projectId, files);

        const data = await readJson<GitOperationResponse>(response);
        if (!data.success) {
          setOperationError(data.error ?? 'Unstage failed');
          return false;
        }

        await fetchGitStatus();
        return true;
      } catch (error) {
        setOperationError(error instanceof Error ? error.message : 'Unstage failed');
        return false;
      }
    },
    [fetchGitStatus, selectedProject, setOperationError],
  );

  return { discardChanges, deleteUntrackedFile, stageFiles, unstageFiles };
}
