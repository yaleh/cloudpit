/**
 * React-free owner of one git panel's state.
 *
 * The body below was the component hook; it now runs on the shared hook
 * runtime, so the repository state machine and every command can be driven
 * from a plain test (see `gitPanelController.test.ts`). The React binding is
 * only `useGitPanelController`, which subscribes to this controller's snapshot.
 *
 * The read slots (status/diff/branch/remote listings) are owned by
 * `gitPanelStatusController.ts`, and the branch/remote commands by
 * `gitPanelWorktreeController.ts`; this body composes them and owns the
 * changes/history/commit commands.
 *
 * Command -> write path (one entry per state slot it writes):
 *   fetchGitStatus/fetchFileDiff -> gitStatus, gitDiff, isLoading, currentBranch (status controller)
 *   fetchBranches/fetchRemoteStatus -> branches, localBranches, remoteBranches, remoteStatus (status controller)
 *   switchBranch/createBranch/deleteBranch/handleFetch/handlePull/handlePush/handlePublish -> worktree controller
 *   fetchRecentCommits -> recentCommits, isLoadingCommits, hasLoadedCommits
 *   fetchCommitDiff -> commitDiffs
 *   stageFiles/unstageFiles/discardChanges/deleteUntrackedFile -> gitStatus, gitDiff
 *   generateCommitMessage -> (reads only)
 *   commitChanges/createInitialCommit/initRepository -> recentCommits, gitStatus, operationError
 *   openFile/discardChanges -> (reads only; delegates to the file handler)
 */
import { readSelectedProvider } from '@/shared/settings/selectedProvider';
import { subscribeToUserPreferences } from '@/shared/settings/userSettings';
import { api } from '@/shared/api';
import type { FileOpenHandler, GitApiErrorResponse, GitCommitSummary, GitDiffMap, GitOperationResponse, GitPanelView, GitRemoteStatus, LLMProvider, Project } from '@/shared/types';
import {
  createControllerRuntime,
  type ControllerRuntime,
  type ReactFreeHooks,
} from '@/shared/hooks/hookRuntime';
import {
  createGitPanelStatus,
  readJson,
  type GitDiffResponse,
} from '@/modules/git-panel/utils/gitPanelStatusController';
import { createGitPanelWorktree } from '@/modules/git-panel/utils/gitPanelWorktreeController';
import { createGitPanelChanges } from '@/modules/git-panel/utils/gitPanelChangesController';
import type { GitStatusResponse } from '@/shared/types';

// High enough for the commit graph to show meaningful branch structure.
const RECENT_COMMITS_LIMIT = 50;

export type UseGitPanelControllerOptions = {
  selectedProject: Project | null;
  activeView: GitPanelView;
  onFileOpen?: FileOpenHandler;
};

export type GitPanelController = {
  gitStatus: GitStatusResponse | null;
  gitDiff: GitDiffMap;
  isLoading: boolean;
  isLoadingCommits: boolean;
  currentBranch: string;
  branches: string[];
  localBranches: string[];
  remoteBranches: string[];
  recentCommits: GitCommitSummary[];
  commitDiffs: GitDiffMap;
  remoteStatus: GitRemoteStatus | null;
  isCreatingBranch: boolean;
  isFetching: boolean;
  isPulling: boolean;
  isPushing: boolean;
  isPublishing: boolean;
  isCreatingInitialCommit: boolean;
  isInitializingRepository: boolean;
  operationError: string | null;
  clearOperationError: () => void;
  refreshAll: () => void;
  switchBranch: (branchName: string) => Promise<boolean>;
  createBranch: (branchName: string) => Promise<boolean>;
  deleteBranch: (branchName: string, force?: boolean) => Promise<boolean>;
  handleFetch: () => Promise<void>;
  handlePull: () => Promise<void>;
  handlePush: () => Promise<void>;
  handlePublish: () => Promise<void>;
  discardChanges: (filePath: string) => Promise<void>;
  deleteUntrackedFile: (filePath: string) => Promise<void>;
  stageFiles: (files: string[]) => Promise<boolean>;
  unstageFiles: (files: string[]) => Promise<boolean>;
  fetchCommitDiff: (commitHash: string) => Promise<void>;
  generateCommitMessage: (files: string[]) => Promise<string | null>;
  commitChanges: (message: string, files: string[]) => Promise<boolean>;
  createInitialCommit: () => Promise<boolean>;
  initRepository: () => Promise<boolean>;
  openFile: (filePath: string) => Promise<void>;
};

type GitCommitsResponse = GitApiErrorResponse & {  commits?: GitCommitSummary[];
};

type GitGenerateMessageResponse = GitApiErrorResponse & {
  message?: string;
};

type GitFileWithDiffResponse = GitApiErrorResponse & {
  oldContent?: string;
  currentContent?: string;
  isDeleted?: boolean;
  isUntracked?: boolean;
};

function gitPanelBody(
  hooks: ReactFreeHooks,
  inputs: UseGitPanelControllerOptions,
): GitPanelController {
  const { selectedProject, activeView, onFileOpen, } = inputs;
  const status = createGitPanelStatus({ hooks, selectedProject });
  const {
    gitStatus,
    gitDiff,
    isLoading,
    currentBranch,
    branches,
    localBranches,
    remoteBranches,
    remoteStatus,
    selectedProjectIdRef,
    setCurrentBranch,
    resetStatus,
    fetchGitStatus,
    fetchBranches,
    fetchRemoteStatus,
  } = status;

  const [recentCommits, setRecentCommits] = hooks.useState<GitCommitSummary[]>([]);
  // Separate from `isLoading` (status) so History never flashes "No commits
  // found" while the commits request is still in flight.
  const [isLoadingCommits, setIsLoadingCommits] = hooks.useState(false);
  const [hasLoadedCommits, setHasLoadedCommits] = hooks.useState(false);
  const [commitDiffs, setCommitDiffs] = hooks.useState<GitDiffMap>({});
  const [isCreatingInitialCommit, setIsCreatingInitialCommit] = hooks.useState(false);
  const [isInitializingRepository, setIsInitializingRepository] = hooks.useState(false);
  const [operationError, setOperationError] = hooks.useState<string | null>(null);

  const clearOperationError = hooks.useCallback(() => setOperationError(null), []);

  // Mirror the stored selection (and follow changes made in any tab/device) so a
  // generated commit message is attributed to the provider the person chose.
  const [provider, setProvider] = hooks.useState<LLMProvider>(readSelectedProvider);
  hooks.useEffect(() => subscribeToUserPreferences(() => {
    setProvider(readSelectedProvider());
  }), []);

  const worktree = createGitPanelWorktree({
    hooks,
    selectedProject,
    currentBranch,
    setCurrentBranch,
    setOperationError,
    fetchGitStatus,
    fetchBranches,
    fetchRemoteStatus,
  });

  const changes = createGitPanelChanges({
    hooks,
    selectedProject,
    setOperationError,
    fetchGitStatus,
  });

  const fetchRecentCommits = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    const projectId = selectedProject.projectId;

    setIsLoadingCommits(true);
    try {
      const response = await api.git.commits(projectId, { limit: RECENT_COMMITS_LIMIT });
      const data = await readJson<GitCommitsResponse>(response);

      if (selectedProjectIdRef.current !== projectId) {
        return;
      }

      if (!data.error && data.commits) {
        setRecentCommits(data.commits);
      }
    } catch (error) {
      console.error('Error fetching commits:', error);
    } finally {
      if (selectedProjectIdRef.current === projectId) {
        setIsLoadingCommits(false);
        setHasLoadedCommits(true);
      }
    }
  }, [selectedProject]);

  const fetchCommitDiff = hooks.useCallback(
    async (commitHash: string) => {
      if (!selectedProject) {
        return;
      }

      try {
        const response = await api.git.commitDiff(selectedProject.projectId, commitHash);
        const data = await readJson<GitDiffResponse>(response);

        if (!data.error && data.diff) {
          setCommitDiffs((previous) => ({
            ...previous,
            [commitHash]: data.diff as string,
          }));
        }
      } catch (error) {
        console.error('Error fetching commit diff:', error);
      }
    },
    [selectedProject],
  );

  const generateCommitMessage = hooks.useCallback(
    async (files: string[]) => {
      if (!selectedProject || files.length === 0) {
        return null;
      }

      try {
        const response = await api.git.generateCommitMessage(
          selectedProject.projectId,
          files,
          provider,
        );

        const data = await readJson<GitGenerateMessageResponse>(response);
        if (data.message) {
          return data.message;
        }

        console.error('Failed to generate commit message:', data.error);
        return null;
      } catch (error) {
        console.error('Error generating commit message:', error);
        return null;
      }
    },
    [provider, selectedProject],
  );

  const commitChanges = hooks.useCallback(
    async (message: string, files: string[]) => {
      if (!selectedProject || !message.trim() || files.length === 0) {
        return false;
      }

      try {
        const response = await api.git.commit(selectedProject.projectId, message, files);

        const data = await readJson<GitOperationResponse>(response);
        if (data.success) {
          void fetchGitStatus();
          void fetchRemoteStatus();
          return true;
        }

        console.error('Commit failed:', data.error);
        return false;
      } catch (error) {
        console.error('Error committing changes:', error);
        return false;
      }
    },
    [fetchGitStatus, fetchRemoteStatus, selectedProject],
  );

  const createInitialCommit = hooks.useCallback(async () => {
    if (!selectedProject) {
      throw new Error('No project selected');
    }

    setIsCreatingInitialCommit(true);
    try {
      const response = await api.git.initialCommit(selectedProject.projectId);

      const data = await readJson<GitOperationResponse>(response);
      if (data.success) {
        void fetchGitStatus();
        void fetchRemoteStatus();
        return true;
      }

      throw new Error(data.error || 'Failed to create initial commit');
    } catch (error) {
      console.error('Error creating initial commit:', error);
      throw error;
    } finally {
      setIsCreatingInitialCommit(false);
    }
  }, [fetchGitStatus, fetchRemoteStatus, selectedProject]);

  const initRepository = hooks.useCallback(async () => {
    if (!selectedProject) {
      return false;
    }
    const projectId = selectedProject.projectId;

    setIsInitializingRepository(true);
    try {
      const response = await api.git.init(projectId);

      const data = await readJson<GitOperationResponse>(response);
      if (selectedProjectIdRef.current !== projectId) {
        return false;
      }
      if (!data.success) {
        setOperationError(data.error ?? 'Failed to initialize repository');
        return false;
      }

      void fetchGitStatus();
      void fetchBranches();
      void fetchRemoteStatus();
      return true;
    } catch (error) {
      if (selectedProjectIdRef.current === projectId) {
        setOperationError(error instanceof Error ? error.message : 'Failed to initialize repository');
      }
      return false;
    } finally {
      setIsInitializingRepository(false);
    }
  }, [fetchBranches, fetchGitStatus, fetchRemoteStatus, selectedProject]);

  const openFile = hooks.useCallback(
    async (filePath: string) => {
      if (!onFileOpen) {
        return;
      }

      if (!selectedProject) {
        onFileOpen(filePath);
        return;
      }

      try {
        const response = await api.git.fileWithDiff(selectedProject.projectId, filePath);
        const data = await readJson<GitFileWithDiffResponse>(response);

        if (data.error) {
          console.error('Error fetching file with diff:', data.error);
          onFileOpen(filePath);
          return;
        }

        onFileOpen(filePath, {
          old_string: data.oldContent || '',
          new_string: data.currentContent || '',
        });
      } catch (error) {
        console.error('Error opening file:', error);
        onFileOpen(filePath);
      }
    },
    [onFileOpen, selectedProject],
  );

  const refreshAll = hooks.useCallback(() => {
    void fetchGitStatus();
    void fetchBranches();
    void fetchRemoteStatus();
  }, [fetchBranches, fetchGitStatus, fetchRemoteStatus]);

  hooks.useEffect(() => {
    const controller = new AbortController();

    // Reset repository-scoped state when project changes to avoid stale UI.
    resetStatus();
    setRecentCommits([]);
    setCommitDiffs({});
    setIsLoadingCommits(false);
    setHasLoadedCommits(false);
    setOperationError(null);

    if (!selectedProject) {
      return () => {
        controller.abort();
      };
    }

    void fetchGitStatus(controller.signal);
    void fetchBranches();
    void fetchRemoteStatus();

    return () => {
      controller.abort();
    };
  }, [fetchBranches, fetchGitStatus, fetchRemoteStatus, resetStatus, selectedProject]);

  return {
    gitStatus,
    gitDiff,
    isLoading,
    // History is "loading" until the first commits response for this project
    // lands, so an empty list never renders before the data exists.
    isLoadingCommits: isLoadingCommits || !hasLoadedCommits,
    currentBranch,
    branches,
    localBranches,
    remoteBranches,
    recentCommits,
    commitDiffs,
    remoteStatus,
    ...worktree,
    ...changes,
    isCreatingInitialCommit,
    isInitializingRepository,
    operationError,
    clearOperationError,
    refreshAll,
    fetchCommitDiff,
    generateCommitMessage,
    commitChanges,
    createInitialCommit,
    initRepository,
    openFile,
  };
}

export type GitPanelControllerRuntime = ControllerRuntime<UseGitPanelControllerOptions, GitPanelController>;

export function createGitPanelController(
  inputs: UseGitPanelControllerOptions,
): GitPanelControllerRuntime {
  return createControllerRuntime(gitPanelBody, inputs);
}
