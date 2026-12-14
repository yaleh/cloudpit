import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

import TaskHistoryReport from '@/modules/quay/TaskHistoryReport';
import type {
  TaskHistoryReportReading,
  TaskHistoryReportSummary,
} from '@/modules/quay/taskHistoryReport';

/**
 * The cockpit project view's report surface (THSR-004).
 *
 * The cases assert the product's promises, not its markup: mechanical facts and model
 * interpretation are separate groups with provenance; evidence addresses are explicit; a failed
 * refresh keeps the last successful report beside its failure; stale and absent states are said
 * out loud; and the published declaration a scenario reads matches what is drawn.
 */

const apiMock = vi.hoisted(() => ({ quayTaskHistoryReport: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { quayTaskHistoryReport: apiMock.quayTaskHistoryReport } }));

const PROJECT_ID = 'cloudpit-project-uuid';
const FLEET_PROJECT_ID = 'cloudpit';
const NOW = '2026-12-14T12:00:00.000Z';

function reading(overrides: Partial<TaskHistoryReportReading> = {}): TaskHistoryReportReading {
  return {
    ok: true,
    state: 'fresh',
    projectId: PROJECT_ID,
    runId: 'run-2026-12-14',
    generatedAt: '2026-12-14T00:00:00.000Z',
    freshness: { maxAgeMs: 7 * 24 * 3_600_000, ageMs: 3_600_000, stale: false },
    run: {
      runId: 'run-2026-12-14',
      generatedAt: '2026-12-14T00:00:00.000Z',
      providerId: 'recorded-fixture',
      providerKind: 'command',
      model: 'fixture:task-history-semantic-v1',
      promptVersion: 'task-history-semantic-prompt/v1',
      schemaVersion: '1.0.0',
      snapshotHash: 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      inputHash: 'sha256:iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii',
      reportHash: 'sha256:rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr',
    },
    mechanical: {
      snapshotHash: 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      mechanicalFactsHash: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
      taskCount: 3,
      statusCounts: { done: 2, 'needs-human': 1 },
      tasks: [
        { taskId: 'task-a', status: 'needs-human', labels: ['gap'] },
        { taskId: 'task-b', status: 'done', labels: ['gap'] },
      ],
    },
    developments: [
      {
        id: 'dev-1',
        themeId: 'theme-1',
        themeTitle: 'Theme One',
        taskId: 'task-b',
        at: '2026-12-12T00:00:00.000Z',
        expectation: 'Old behaviour.',
        interpretation: 'New behaviour landed.',
        currentBoundary: 'Only the first half shipped.',
        evidence: [
          { taskId: 'task-b', section: 'evidence', startLine: 4, endLine: 9, excerptHash: 'sha256:e1' },
        ],
      },
    ],
    totalDevelopments: 1,
    openItems: [
      {
        id: 'open-1',
        category: 'needs-human-verification',
        status: 'pending-verification',
        source: 'mechanical',
        question: 'Is task-a verified?',
        reason: 'pending',
        taskIds: ['task-a'],
        evidence: [],
      },
    ],
    judgments: [
      {
        judgmentId: 'judgment-open',
        question: 'Which reading is right?',
        status: 'open',
        createdAt: NOW,
        triggerKind: 'uncertain-input',
        candidateInterpretations: [
          {
            id: 'candidate-1',
            interpretation: 'It is genuinely unknown.',
            evidenceFor: [{ taskId: 'task-a', section: null, startLine: null, endLine: null, excerptHash: null, kind: 'model', detail: 'x' }],
            evidenceAgainst: [{ taskId: 'task-b', section: null, startLine: null, endLine: null, excerptHash: null, kind: 'mechanical', detail: 'y' }],
          },
          {
            id: 'candidate-2',
            interpretation: 'It was resolved outside the window.',
            evidenceFor: [],
            evidenceAgainst: [],
          },
        ],
        positiveEvidence: [],
        negativeEvidence: [],
      },
    ],
    failure: null,
    authority: { surface: 'quay-board', projectId: PROJECT_ID },
    readErrors: [],
    ...overrides,
  };
}

function answer(body: unknown, status = 200): Response {
  return { status, json: async () => body } as unknown as Response;
}

function publish(container: HTMLElement): TaskHistoryReportSummary {
  const node = container.querySelector('[data-testid="cockpit-task-history-report"]');
  assert.ok(node !== null);
  return JSON.parse(node.getAttribute('data-cockpit-task-history-report') ?? '{}') as TaskHistoryReportSummary;
}

beforeEach(() => {
  apiMock.quayTaskHistoryReport.mockReset();
});

test('a fresh report separates Quay mechanical facts from model interpretation and exposes provenance', async () => {
  apiMock.quayTaskHistoryReport.mockResolvedValue(answer(reading()));
  const { container, getByTestId, getAllByTestId } = render(
    <TaskHistoryReport projectId={PROJECT_ID} fleetProjectId={FLEET_PROJECT_ID} />,
  );

  await waitFor(() => assert.ok(getByTestId('task-history-mechanical')));
  const mechanical = getByTestId('task-history-mechanical');
  assert.equal(mechanical.getAttribute('data-source'), 'quay-authority');
  assert.match(mechanical.textContent ?? '', /Mechanical facts · Quay authority/);
  assert.match(mechanical.textContent ?? '', /3 frozen tasks/);
  assert.match(mechanical.textContent ?? '', /done 2/);

  const semantic = getByTestId('task-history-semantic');
  assert.equal(semantic.getAttribute('data-source'), 'model-interpretation');
  assert.match(semantic.textContent ?? '', /New behaviour landed\./);

  const provenance = getByTestId('task-history-provenance').textContent ?? '';
  assert.match(provenance, /fixture:task-history-semantic-v1/);
  assert.match(provenance, /task-history-semantic-prompt\/v1/);
  assert.match(provenance, /1\.0\.0/);

  // Open judgment visibility: the question and BOTH candidate readings are drawn.
  assert.match(getByTestId('task-history-judgments').textContent ?? '', /Which reading is right\?/);
  assert.equal(getAllByTestId('task-history-judgment-candidate').length, 2);

  const summary = publish(container);
  assert.equal(summary.state, 'fresh');
  assert.deepEqual(summary.developmentIds, ['dev-1']);
  assert.deepEqual(summary.openItemIds, ['open-1']);
  assert.deepEqual(summary.judgmentIds, ['judgment-open']);
  assert.equal(summary.judgmentCandidateCount, 2);
  assert.deepEqual(summary.evidenceTaskIds, ['task-a', 'task-b']);
  assert.equal(summary.provenance?.model, 'fixture:task-history-semantic-v1');
  assert.equal(JSON.stringify(summary).includes('session'), false);
});

test('evidence references carry an explicit task address; a focusable one focuses, the rest link to the board', async () => {
  apiMock.quayTaskHistoryReport.mockResolvedValue(answer(reading()));
  const onFocusTask = vi.fn();
  const { getAllByTestId } = render(
    <TaskHistoryReport
      projectId={PROJECT_ID}
      fleetProjectId={FLEET_PROJECT_ID}
      focusableUris={new Set(['quay://cloudpit/task/task-b'])}
      onFocusTask={onFocusTask}
    />,
  );

  await waitFor(() => assert.ok(getAllByTestId('task-history-evidence').length > 0));
  const links = getAllByTestId('task-history-evidence') as HTMLElement[];
  const focusable = links.find((link) => link.getAttribute('data-task-id') === 'task-b');
  const linked = links.find((link) => link.getAttribute('data-task-id') === 'task-a');
  assert.ok(focusable !== undefined && linked !== undefined);
  assert.equal(focusable.getAttribute('data-quay-task-uri'), 'quay://cloudpit/task/task-b');
  assert.equal(focusable.getAttribute('data-focusable'), 'true');
  assert.equal(linked.getAttribute('data-quay-task-uri'), 'quay://cloudpit/task/task-a');
  assert.equal(linked.tagName, 'A');
  assert.match(linked.getAttribute('href') ?? '', /view=board/);

  fireEvent.click(focusable);
  assert.deepEqual(onFocusTask.mock.calls, [['quay://cloudpit/task/task-b']]);
});

test('a failed refresh keeps the last successful report and names the failure', async () => {
  apiMock.quayTaskHistoryReport.mockResolvedValue(answer(reading({
    failure: { runId: 'run-failed', at: '2026-12-14T06:00:00.000Z', code: 'provider-429', message: 'rate limited' },
  })));
  const { container, getByTestId } = render(
    <TaskHistoryReport projectId={PROJECT_ID} fleetProjectId={FLEET_PROJECT_ID} />,
  );

  await waitFor(() => assert.ok(getByTestId('task-history-failure')));
  const failure = getByTestId('task-history-failure').textContent ?? '';
  assert.match(failure, /showing the last successful report/i);
  assert.match(failure, /provider-429/);
  assert.match(failure, /rate limited/);
  // The preserved report still renders its semantic body.
  assert.ok(getByTestId('task-history-development'));
  assert.equal(publish(container).state, 'failed');
});

test('a stale report is labelled stale while its content stays visible', async () => {
  apiMock.quayTaskHistoryReport.mockResolvedValue(answer(reading({
    state: 'stale',
    freshness: { maxAgeMs: 24 * 3_600_000, ageMs: 10 * 24 * 3_600_000, stale: true },
  })));
  const { container, getByTestId } = render(
    <TaskHistoryReport projectId={PROJECT_ID} fleetProjectId={FLEET_PROJECT_ID} />,
  );

  await waitFor(() => assert.ok(getByTestId('task-history-stale')));
  assert.match(getByTestId('task-history-stale').textContent ?? '', /Stale report/);
  assert.ok(getByTestId('task-history-development'));
  const summary = publish(container);
  assert.equal(summary.state, 'stale');
  assert.equal(summary.stale, true);
});

test('no successful run answers none without inventing a report', async () => {
  apiMock.quayTaskHistoryReport.mockResolvedValue(answer({
    ok: false,
    state: 'none',
    projectId: PROJECT_ID,
    reason: 'no-report-run',
    readErrors: [],
  }));
  const { container, getByTestId, queryByTestId } = render(
    <TaskHistoryReport projectId={PROJECT_ID} fleetProjectId={FLEET_PROJECT_ID} />,
  );

  await waitFor(() => assert.ok(getByTestId('task-history-unavailable')));
  assert.match(getByTestId('task-history-unavailable').textContent ?? '', /No report run/);
  assert.equal(queryByTestId('task-history-mechanical'), null);
  assert.equal(publish(container).state, 'none');
});

test('a failed transport read is an error, not a fabricated empty report', async () => {
  apiMock.quayTaskHistoryReport.mockResolvedValue(answer(null, 503));
  const { container, getByTestId } = render(
    <TaskHistoryReport projectId={PROJECT_ID} fleetProjectId={FLEET_PROJECT_ID} />,
  );

  await waitFor(() => assert.ok(getByTestId('task-history-placeholder')));
  assert.match(getByTestId('task-history-placeholder').textContent ?? '', /Report unavailable: http-503/);
  assert.equal(publish(container).state, 'error');
});
