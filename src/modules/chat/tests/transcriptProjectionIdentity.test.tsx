import assert from 'node:assert/strict';

import { test } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import { normalizedToChatMessages } from '@/modules/chat-session';

test('distinct source rows with identical projected content keep distinct viewport identities', () => {
  const shared = {
    sessionId: 'session-1',
    timestamp: '2026-10-01T12:00:00.000Z',
    provider: 'claude',
    kind: 'text',
    role: 'assistant',
    content: 'identical projected body',
  } as const;
  const rows = normalizedToChatMessages([
    { ...shared, id: 'source-a' },
    { ...shared, id: 'source-b' },
  ] as NormalizedMessage[]);
  const identities = rows.map((row) => row.transcriptViewportId);

  assert.equal(new Set(identities).size, 2);
  assert.ok(identities.every(Boolean));
});

test('task notification and result projections of one source row get distinct stable viewport identities', () => {
  const source: NormalizedMessage = {
    id: 'task-notification-1',
    sessionId: 'session-1',
    timestamp: '2026-10-01T12:00:00.000Z',
    provider: 'claude',
    kind: 'text',
    role: 'user',
    content: '<task-notification><summary>worker done</summary><result>result body</result></task-notification>',
  };

  const firstProjection = normalizedToChatMessages([source]);
  const refreshedProjection = normalizedToChatMessages([{ ...source }]);

  assert.equal(firstProjection.length, 2);
  const firstIds = firstProjection.map((row) => row.transcriptViewportId);
  assert.match(firstIds[0] ?? '', /:notification:0$/);
  assert.match(firstIds[1] ?? '', /:result:1$/);
  assert.notEqual(firstIds[0], firstIds[1]);
  assert.deepEqual(
    refreshedProjection.map((row) => row.transcriptViewportId),
    firstIds,
  );
});
