/**
 * The write half of the git panel owner that touches the repository's refs and
 * the remote: switching/creating/deleting branches and fetch/pull/push/publish.
 *
 * Composed by `gitPanelController.ts`; one write path per command:
 *   switchBranch -> currentBranch (+ fetchGitStatus)
 *   createBranch -> currentBranch, branches, localBranches, isCreatingBranch (+ status)
 *   deleteBranch -> branches, localBranches, operationError
 *   handleFetch -> isFetching (+ status/branches/remoteStatus)
 *   handlePull/handlePush -> isPulling/isPushing (+ status/remoteStatus)
 *   handlePublish -> isPublishing
 */
import { api } from '@/shared/api';
import { readJson } from '@/modules/git-panel/utils/gitPanelStatusController';
import type { ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { GitOperationResponse, Project } from '@/shared/types';

export type GitPanelWorktreeArgs = {
  hooks: ReactFreeHooks;
  selectedProject: Project | null;
  currentBranch: string;
  setCurrentBranch: (branch: string) => void;
  setOperationError: (error: string | null) => void;
  fetchGitStatus: () => Promise<void>;
  fetchBranches: () => Promise<void>;
  fetchRemoteStatus: () => Promise<void>;
};

export type GitPanelWorktreeRuntime = {
  isCreatingBranch: boolean;
  isFetching: boolean;
  isPulling: boolean;
  isPushing: boolean;
  isPublishing: boolean;
  switchBranch: (branchName: string) => Promise<boolean>;
  createBranch: (branchName: string) => Promise<boolean>;
  deleteBranch: (branchName: string, force?: boolean) => Promise<boolean>;
  handleFetch: () => Promise<void>;
  handlePull: () => Promise<void>;
  handlePush: () => Promise<void>;
  handlePublish: () => Promise<void>;
};

export function createGitPanelWorktree(args: GitPanelWorktreeArgs): GitPanelWorktreeRuntime {
  const {
    hooks,
    selectedProject,
    currentBranch,
    setCurrentBranch,
    setOperationError,
    fetchGitStatus,
    fetchBranches,
    fetchRemoteStatus,
  } = args;

  const [isCreatingBranch, setIsCreatingBranch] = hooks.useState(false);
  const [isFetching, setIsFetching] = hooks.useState(false);
  const [isPulling, setIsPulling] = hooks.useState(false);
  const [isPushing, setIsPushing] = hooks.useState(false);
  const [isPublishing, setIsPublishing] = hooks.useState(false);

  const switchBranch = hooks.useCallback(
    async (branchName: string) => {
      if (!selectedProject) {
        return false;
      }

      try {
        const response = await api.git.checkout(selectedProject.projectId, branchName);

        const data = await readJson<GitOperationResponse>(response);
        if (!data.success) {
          console.error('Failed to switch branch:', data.error);
          return false;
        }

        setCurrentBranch(branchName);
        void fetchGitStatus();
        return true;
      } catch (error) {
        console.error('Error switching branch:', error);
        return false;
      }
    },
    [fetchGitStatus, selectedProject, setCurrentBranch],
  );

  const createBranch = hooks.useCallback(
    async (branchName: string) => {
      const trimmedBranchName = branchName.trim();
      if (!selectedProject || !trimmedBranchName) {
        return false;
      }

      setIsCreatingBranch(true);
      try {
        const response = await api.git.createBranch(selectedProject.projectId, trimmedBranchName);

        const data = await readJson<GitOperationResponse>(response);
        if (!data.success) {
          console.error('Failed to create branch:', data.error);
          return false;
        }

        setCurrentBranch(trimmedBranchName);
        void fetchBranches();
        void fetchGitStatus();
        return true;
      } catch (error) {
        console.error('Error creating branch:', error);
        return false;
      } finally {
        setIsCreatingBranch(false);
      }
    },
    [fetchBranches, fetchGitStatus, selectedProject, setCurrentBranch],
  );

  const deleteBranch = hooks.useCallback(
    async (branchName: string, force = false) => {
      if (!selectedProject) return false;

      try {
        const response = await api.git.deleteBranch(selectedProject.projectId, branchName, force);

        const data = await readJson<GitOperationResponse>(response);
        if (!data.success) {
          setOperationError(data.error ?? 'Delete branch failed');
          return false;
        }

        void fetchBranches();
        return true;
      } catch (error) {
        setOperationError(error instanceof Error ? error.message : 'Delete branch failed');
        return false;
      }
    },
    [fetchBranches, selectedProject, setOperationError],
  );

  const handleFetch = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    setIsFetching(true);
    try {
      const response = await api.git.fetch(selectedProject.projectId);

      const data = await readJson<GitOperationResponse>(response);
      if (data.success) {
        void fetchGitStatus();
        void fetchRemoteStatus();
        void fetchBranches();
        return;
      }

      setOperationError(data.error ?? 'Fetch failed');
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Fetch failed');
    } finally {
      setIsFetching(false);
    }
  }, [fetchBranches, fetchGitStatus, fetchRemoteStatus, selectedProject, setOperationError]);

  const handlePull = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    setIsPulling(true);
    try {
      const response = await api.git.pull(selectedProject.projectId);

      const data = await readJson<GitOperationResponse>(response);
      if (data.success) {
        void fetchGitStatus();
        void fetchRemoteStatus();
        return;
      }

      setOperationError(data.error ?? 'Pull failed');
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Pull failed');
    } finally {
      setIsPulling(false);
    }
  }, [fetchGitStatus, fetchRemoteStatus, selectedProject, setOperationError]);

  const handlePush = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    setIsPushing(true);
    try {
      const response = await api.git.push(selectedProject.projectId);

      const data = await readJson<GitOperationResponse>(response);
      if (data.success) {
        void fetchGitStatus();
        void fetchRemoteStatus();
        return;
      }

      setOperationError(data.error ?? 'Push failed');
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Push failed');
    } finally {
      setIsPushing(false);
    }
  }, [fetchGitStatus, fetchRemoteStatus, selectedProject, setOperationError]);

  const handlePublish = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    setIsPublishing(true);
    try {
      const response = await api.git.publish(selectedProject.projectId, currentBranch);

      const data = await readJson<GitOperationResponse>(response);
      if (data.success) {
        void fetchGitStatus();
        void fetchRemoteStatus();
        return;
      }

      console.error('Publish failed:', data.error);
    } catch (error) {
      console.error('Error publishing branch:', error);
    } finally {
      setIsPublishing(false);
    }
  }, [currentBranch, fetchGitStatus, fetchRemoteStatus, selectedProject]);

  return {
    isCreatingBranch,
    isFetching,
    isPulling,
    isPushing,
    isPublishing,
    switchBranch,
    createBranch,
    deleteBranch,
    handleFetch,
    handlePull,
    handlePush,
    handlePublish,
  };
}
