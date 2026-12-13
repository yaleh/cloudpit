/**
 * Criterion for the React-free git panel owner.
 *
 * No React import: the controller is created and mounted directly. The arm
 * pins that a mount performs exactly the repository reads the panel needs and
 * that their answers land in the snapshot the binding renders.
 *
 * Run: npx vitest run src/modules/git-panel/tests/gitPanelController.test.ts
 */
import assert from 'node:assert/strict';

import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

const status = vi.fn();
const branches = vi.fn();
const remoteStatus = vi.fn();
const fetchRemote = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    git: {
      status: (...args: unknown[]) => status(...args),
      branches: (...args: unknown[]) => branches(...args),
      remoteStatus: (...args: unknown[]) => remoteStatus(...args),
      fetch: (...args: unknown[]) => fetchRemote(...args),
    },
  },
}));

const { createGitPanelController } = await import('@/modules/git-panel/utils/gitPanelController');

const project = { projectId: 'project-1', path: '/repo', fullPath: '/repo', displayName: 'Repo' } as Project;

const settle = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  status.mockReset();
  branches.mockReset();
  remoteStatus.mockReset();
  fetchRemote.mockReset();
  status.mockResolvedValue({
    ok: true,
    json: async () => ({
      branch: 'main',
      staged: [],
      unstaged: [],
      untracked: [],
    }),
  });
  branches.mockResolvedValue({
    ok: true,
    json: async () => ({ branches: ['main'], localBranches: ['main'], remoteBranches: [] }),
  });
  remoteStatus.mockResolvedValue({
    ok: true,
    json: async () => ({ tracking: 'origin/main' }),
  });
});

test('mounting performs one status/branches/remote read and fills the snapshot', async () => {
  const controller = createGitPanelController({ selectedProject: project, activeView: 'changes' });
  const before = controller.getSnapshot();
  assert.equal(before.gitStatus, null);
  assert.equal(before.isLoading, false);

  controller.mount();
  await settle();

  const after = controller.getSnapshot();
  assert.equal(status.mock.calls.length, 1);
  assert.equal(branches.mock.calls.length, 1);
  assert.equal(remoteStatus.mock.calls.length, 1);
  assert.equal(after.currentBranch, 'main');
  assert.deepEqual(after.branches, ['main']);
  assert.equal(after.isLoading, false);
  controller.dispose();
});

test('a failed fetch writes the operation-error slot, and clearOperationError owns clearing it', async () => {
  fetchRemote.mockResolvedValue({
    ok: true,
    json: async () => ({ success: false, error: 'no remote' }),
  });
  const controller = createGitPanelController({ selectedProject: project, activeView: 'changes' });
  controller.mount();
  await settle();
  fetchRemote.mockClear();

  await controller.getSnapshot().handleFetch();
  assert.equal(fetchRemote.mock.calls.length, 1);
  assert.equal(controller.getSnapshot().operationError, 'no remote');

  controller.getSnapshot().clearOperationError();
  assert.equal(controller.getSnapshot().operationError, null);
  controller.dispose();
});
