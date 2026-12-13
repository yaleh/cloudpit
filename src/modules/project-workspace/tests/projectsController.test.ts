/**
 * Criterion for the React-free project workspace owner.
 *
 * No React import: the owner is created directly and mounted. The arm pins the
 * one load the workspace owes on mount and the snapshot it leaves behind; the
 * selection command then moves the pointer the workspace header renders.
 *
 * Run: npx vitest run src/modules/project-workspace/tests/projectsController.test.ts
 */
import assert from 'node:assert/strict';

import { beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

const projects = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    projects: (...args: unknown[]) => projects(...args),
    projectSessions: async () => ({ ok: true, json: async () => ({ sessions: [] }) }),
    projectTaskmaster: async () => ({ ok: true, json: async () => ({}) }),
    sessionDetails: async () => ({ ok: true, json: async () => ({}) }),
  },
}));

const { createProjectsController } = await import('@/modules/project-workspace/hooks/projectsController');

const project = {
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  sessions: [],
  sessionMeta: { total: 0, hasMore: false },
} as unknown as Project;

const settle = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  projects.mockReset();
  projects.mockResolvedValue({ ok: true, json: async () => [project] });
});

test('mounting reads the project list once and exposes it', async () => {
  const controller = createProjectsController({
    navigate: vi.fn(),
    subscribe: () => () => undefined,
    isMobile: false,
    isSessionProcessing: () => false,
  });
  assert.deepEqual(controller.getSnapshot().projects, []);

  controller.mount();
  await settle();

  assert.equal(projects.mock.calls.length, 1);
  assert.deepEqual(controller.getSnapshot().projects.map((row) => row.projectId), ['project-1']);
  controller.dispose();
});

test('selecting a project writes the selected copy without re-reading the list', async () => {
  const controller = createProjectsController({
    navigate: vi.fn(),
    subscribe: () => () => undefined,
    isMobile: false,
    isSessionProcessing: () => false,
  });
  controller.mount();
  await settle();

  controller.getSnapshot().handleProjectSelect(project);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.selectedProject?.projectId, 'project-1');
  assert.equal(snapshot.activeTab, 'chat');
  assert.equal(projects.mock.calls.length, 1, 'selection is a client write, not a refetch');
  controller.dispose();
});
