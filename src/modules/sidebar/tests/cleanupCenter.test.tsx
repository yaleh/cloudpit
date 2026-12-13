import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import React from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

const apiMock = {
  projectMaintenanceSummary: vi.fn(),
  previewProjectMaintenance: vi.fn(),
  startProjectMaintenanceJob: vi.fn(),
  projectMaintenanceJob: vi.fn(),
  cancelProjectMaintenanceJob: vi.fn(),
};

vi.mock('@/shared/api', () => ({
  api: apiMock,
  readApiJson: async (response: { json: () => Promise<unknown> }) => response.json(),
}));

const { default: CleanupCenter } = await import('@/modules/sidebar/cleanup/CleanupCenter');

const t = ((key: string, options?: Record<string, unknown> | string) => {
  const template = typeof options === 'string' ? options : (options?.defaultValue as string | undefined) ?? key;
  const values = typeof options === 'object' && options !== null ? options : {};
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values[name] ?? ''));
}) as unknown as TFunction;

const json = <T,>(data: T) => ({ json: async () => ({ success: true, data }) });

const summary = {
  totalProjects: 10,
  activeProjects: 6,
  archivedProjects: 1,
  hiddenProjects: 3,
  temporaryProjects: 4,
  missingOnDisk: 2,
  totalSessions: 20,
  temporarySessions: 9,
};

const preview = {
  selectionToken: 'token-preview',
  rules: ['missing-dir', 'ephemeral-path', 'empty-project'],
  totals: { projects: 2, sessions: 1, transcripts: 3, bytes: 2048 },
  projects: [{ projectId: 'p1', path: '/tmp/a', displayName: 'a', dirMissing: true, ephemeralKind: 'tmp' }],
  sessions: [{ sessionId: 's1', provider: 'claude', projectPath: '/tmp/a' }],
  skipped: [{ kind: 'project', id: 'p2', reason: 'starred' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.projectMaintenanceSummary.mockResolvedValue(json(summary));
  apiMock.previewProjectMaintenance.mockResolvedValue(json({ preview }));
  apiMock.startProjectMaintenanceJob.mockResolvedValue(json({ jobId: 'job-1' }));
  apiMock.projectMaintenanceJob.mockResolvedValue(json({
    job: {
      jobId: 'job-1',
      mode: 'delete',
      status: 'completed',
      total: 3,
      completed: 3,
      items: [{ kind: 'project', id: 'p1', action: 'deleted', deletedFromDisk: true }],
    },
  }));
});

test('AC7: the broom entry opens a preview-first cleanup center; permanent delete is not executable before preview', async () => {
  render(<CleanupCenter onClose={() => {}} t={t} />);

  await screen.findByTestId('cleanup-summary');
  assert.equal(screen.getByTestId('cleanup-summary').textContent, '10 projects · 4 temporary · 2 missing on disk');
  assert.ok(screen.getByTestId('cleanup-requires-preview'));
  assert.equal(screen.queryByTestId('cleanup-delete'), null, 'no executable permanent delete before preview');

  fireEvent.click(screen.getByTestId('cleanup-preview'));
  await screen.findByTestId('cleanup-preview-result');

  expect(apiMock.previewProjectMaintenance).toHaveBeenCalledWith(['missing-dir', 'ephemeral-path', 'empty-project']);
  const previewText = screen.getByTestId('cleanup-preview-result').textContent ?? '';
  assert.match(previewText, /2 projects/);
  assert.match(previewText, /3 transcripts/);
  assert.match(previewText, /2\.0 KB/);
  assert.ok(screen.getByTestId('cleanup-preview-skipped'));

  // The hide arm is the primary action and only writes the flag (the job does that).
  fireEvent.click(screen.getByTestId('cleanup-hide'));
  await waitFor(() => expect(apiMock.startProjectMaintenanceJob).toHaveBeenCalledWith({
    selectionToken: 'token-preview',
    mode: 'hide',
  }));
  await waitFor(() => expect((screen.getByTestId('cleanup-delete') as HTMLButtonElement).disabled).toBe(false));

  // Delete arm: one explicit confirmation click, then the job.
  fireEvent.click(screen.getByTestId('cleanup-delete'));
  fireEvent.click(screen.getByTestId('cleanup-delete-confirm'));
  await waitFor(() => expect(apiMock.startProjectMaintenanceJob).toHaveBeenCalledWith({
    selectionToken: 'token-preview',
    mode: 'delete',
  }));
  await screen.findByTestId('cleanup-job');
  assert.match(screen.getByTestId('cleanup-job').textContent ?? '', /completed 3\/3/);
});
