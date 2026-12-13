/**
 * The read half of the git panel owner: the repository snapshot (status plus
 * per-file diffs) and the branch/remote listings. It runs on the same shared
 * hook runtime as `gitPanelController.ts`, which composes it, so the
 * command -> write path stays one entry per state slot:
 *   fetchGitStatus -> gitStatus, currentBranch, isLoading (+ one fetchFileDiff per changed file)
 *   fetchFileDiff -> gitDiff
 *   fetchBranches -> branches, localBranches, remoteBranches
 *   fetchRemoteStatus -> remoteStatus
 */
import { api } from '@/shared/api';
import { getAllChangedFiles } from '@/modules/git-panel/utils/gitPanelUtils';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type {
  GitApiErrorResponse,
  GitDiffMap,
  GitRemoteStatus,
  GitStatusResponse,
  Project,
} from '@/shared/types';

export type GitDiffResponse = GitApiErrorResponse & {
  diff?: string;
};

export type GitBranchesResponse = GitApiErrorResponse & {
  branches?: string[];
  localBranches?: string[];
  remoteBranches?: string[];
};

export const GIT_DEFAULT_BRANCH = 'main';

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export async function readJson<T>(response: Response, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    throw new DOMException('Request aborted', 'AbortError');
  }

  const data = (await response.json()) as T;

  if (signal?.aborted) {
    throw new DOMException('Request aborted', 'AbortError');
  }

  return data;
}

export type GitPanelStatusArgs = {
  hooks: ReactFreeHooks;
  selectedProject: Project | null;
};

export type GitPanelStatusRuntime = {
  gitStatus: GitStatusResponse | null;
  gitDiff: GitDiffMap;
  isLoading: boolean;
  currentBranch: string;
  branches: string[];
  localBranches: string[];
  remoteBranches: string[];
  remoteStatus: GitRemoteStatus | null;
  selectedProjectIdRef: MutableRef<string | null>;
  setCurrentBranch: (branch: string) => void;
  resetStatus: () => void;
  fetchFileDiff: (filePath: string, signal?: AbortSignal) => Promise<void>;
  fetchGitStatus: (signal?: AbortSignal) => Promise<void>;
  fetchBranches: () => Promise<void>;
  fetchRemoteStatus: () => Promise<void>;
};

export function createGitPanelStatus(args: GitPanelStatusArgs): GitPanelStatusRuntime {
  const { hooks, selectedProject } = args;
  const [gitStatus, setGitStatus] = hooks.useState<GitStatusResponse | null>(null);
  const [gitDiff, setGitDiff] = hooks.useState<GitDiffMap>({});
  const [isLoading, setIsLoading] = hooks.useState(false);
  const [currentBranch, setCurrentBranch] = hooks.useState('');
  const [branches, setBranches] = hooks.useState<string[]>([]);
  const [remoteStatus, setRemoteStatus] = hooks.useState<GitRemoteStatus | null>(null);
  const [localBranches, setLocalBranches] = hooks.useState<string[]>([]);
  const [remoteBranches, setRemoteBranches] = hooks.useState<string[]>([]);

  // Tracks the DB projectId so async requests can detect stale responses when
  // the user switches projects mid-flight.
  const selectedProjectIdRef = hooks.useRef<string | null>(selectedProject?.projectId ?? null);
  hooks.useEffect(() => {
    selectedProjectIdRef.current = selectedProject?.projectId ?? null;
  }, [selectedProject]);

  // The project-change reset owns every repository-scoped slot this body holds.
  const resetStatus = hooks.useCallback(() => {
    setCurrentBranch('');
    setBranches([]);
    setLocalBranches([]);
    setRemoteBranches([]);
    setGitStatus(null);
    setRemoteStatus(null);
    setGitDiff({});
    setIsLoading(false);
  }, []);

  const fetchFileDiff = hooks.useCallback(
    async (filePath: string, signal?: AbortSignal) => {
      if (!selectedProject) {
        return;
      }

      // Git endpoints receive the DB projectId via the `project` query param.
      const projectId = selectedProject.projectId;

      try {
        const response = await api.git.diff(projectId, filePath, { signal });
        const data = await readJson<GitDiffResponse>(response, signal);

        if (signal?.aborted || selectedProjectIdRef.current !== projectId) {
          return;
        }

        if (!data.error && data.diff) {
          setGitDiff((previous) => ({
            ...previous,
            [filePath]: data.diff as string,
          }));
        }
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          return;
        }

        console.error('Error fetching file diff:', error);
      }
    },
    [selectedProject],
  );

  const fetchGitStatus = hooks.useCallback(async (signal?: AbortSignal) => {
    if (!selectedProject) {
      return;
    }

    // `project` query param carries the DB projectId everywhere now.
    const projectId = selectedProject.projectId;

    setIsLoading(true);
    try {
      const response = await api.git.status(projectId, { signal });
      const data = await readJson<GitStatusResponse>(response, signal);

      if (signal?.aborted || selectedProjectIdRef.current !== projectId) {
        return;
      }

      if (data.error) {
        // A missing repository is an expected state, not an error.
        if (!data.notGitRepository) {
          console.error('Git status error:', data.error);
        }
        setGitStatus({
          error: data.error,
          details: data.details,
          notGitRepository: data.notGitRepository,
        });
        setCurrentBranch('');
        return;
      }

      setGitStatus(data);
      setCurrentBranch(data.branch || GIT_DEFAULT_BRANCH);

      const changedFiles = getAllChangedFiles(data);
      changedFiles.forEach((filePath) => {
        void fetchFileDiff(filePath, signal);
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        return;
      }

      if (selectedProjectIdRef.current !== projectId) {
        return;
      }

      console.error('Error fetching git status:', error);
      setGitStatus({ error: 'Git operation failed', details: String(error) });
      setCurrentBranch('');
    } finally {
      setIsLoading(false);
    }
  }, [fetchFileDiff, selectedProject]);

  const fetchBranches = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    try {
      const response = await api.git.branches(selectedProject.projectId);
      const data = await readJson<GitBranchesResponse>(response);

      if (!data.error && data.branches) {
        setBranches(data.branches);
        setLocalBranches(data.localBranches ?? data.branches);
        setRemoteBranches(data.remoteBranches ?? []);
        return;
      }

      setBranches([]);
      setLocalBranches([]);
      setRemoteBranches([]);
    } catch (error) {
      console.error('Error fetching branches:', error);
      setBranches([]);
      setLocalBranches([]);
      setRemoteBranches([]);
    }
  }, [selectedProject]);

  const fetchRemoteStatus = hooks.useCallback(async () => {
    if (!selectedProject) {
      return;
    }

    try {
      const response = await api.git.remoteStatus(selectedProject.projectId);
      const data = await readJson<GitRemoteStatus | GitApiErrorResponse>(response);

      if (!data.error) {
        setRemoteStatus(data as GitRemoteStatus);
        return;
      }

      setRemoteStatus(null);
    } catch (error) {
      console.error('Error fetching remote status:', error);
      setRemoteStatus(null);
    }
  }, [selectedProject]);

  return {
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
    fetchFileDiff,
    fetchGitStatus,
    fetchBranches,
    fetchRemoteStatus,
  };
}
