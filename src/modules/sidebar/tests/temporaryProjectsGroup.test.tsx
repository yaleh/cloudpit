import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import React from 'react';
import { test, vi } from 'vitest';

import TemporaryProjectsGroup from '@/modules/sidebar/projects/TemporaryProjectsGroup';

const t = ((key: string, options?: Record<string, unknown> | string) => {
  const template = typeof options === 'string' ? options : (options?.defaultValue as string | undefined) ?? key;
  const values = typeof options === 'object' && options !== null ? options : {};
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values[name] ?? ''));
}) as unknown as TFunction;

const projects = [
  { projectId: 'p1', displayName: 'tmp-one', fullPath: '/tmp/one', ephemeralKind: 'tmp' as const, dirMissing: true },
  { projectId: 'p2', displayName: 'tmp-two', fullPath: '/var/tmp/two', ephemeralKind: 'var-tmp' as const, dirMissing: true },
  { projectId: 'p3', displayName: 'baseline', fullPath: '/w/.baseline-x', ephemeralKind: 'baseline-worktree' as const, dirMissing: false },
];

test('AC6: renders a default-collapsed Temporary group with N · M missing on disk and a Review action', () => {
  const onReview = vi.fn();
  const onSelectProject = vi.fn();
  render(<TemporaryProjectsGroup projects={projects} onReview={onReview} onSelectProject={onSelectProject} t={t} />);

  assert.equal(screen.queryByTestId('temporary-projects-list'), null, 'collapsed by default');
  assert.equal(screen.getByTestId('temporary-projects-counts').textContent, '3 · 2 missing on disk');

  fireEvent.click(screen.getByTestId('temporary-projects-toggle'));
  assert.ok(screen.getByTestId('temporary-projects-list'));
  assert.equal(screen.getAllByText('missing').length, 2);

  fireEvent.click(screen.getByTestId('temporary-projects-review'));
  assert.equal(onReview.mock.calls.length, 1);

  fireEvent.click(screen.getByText('tmp-one'));
  assert.equal(onSelectProject.mock.calls[0][0].projectId, 'p1');
});

test('an empty temporary set renders nothing (the normal project list is unchanged)', () => {
  const { container } = render(
    <TemporaryProjectsGroup projects={[]} onReview={() => {}} onSelectProject={() => {}} t={t} />,
  );
  assert.equal(container.querySelector('[data-testid="temporary-projects-group"]'), null);
});
