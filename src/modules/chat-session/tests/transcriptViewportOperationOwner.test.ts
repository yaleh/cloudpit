import { describe, expect, it } from 'vitest';

import {
  beginViewportOperation,
  captureViewportAuthorization,
  completeViewportOperation,
  currentViewportOwner,
  isDataAuthorizationCurrent,
  isViewportAuthorizationCurrent,
  noteViewportInput,
  createTranscriptViewportOperationOwner,
} from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';

function owner() {
  return createTranscriptViewportOperationOwner('project:session-a');
}

describe('transcript viewport operation owner', () => {
  it('invalidates an old correction generation when a user input takes over', () => {
    const state = owner();
    const operation = beginViewportOperation(state, {
      sessionKey: state.sessionKey,
      kind: 'prefetch',
      anchor: { identity: 'row:middle', kind: 'message', offset: 42 },
    });
    const authorization = captureViewportAuthorization(operation);

    noteViewportInput(state, 'wheel');

    expect(isDataAuthorizationCurrent(state, authorization)).toBe(true);
    expect(isViewportAuthorizationCurrent(state, authorization)).toBe(false);
    expect(currentViewportOwner(state)).toMatchObject({ kind: 'user-scroll' });
  });

  it('rejects a stale session and an older finally cannot clear a newer owner', () => {
    const state = owner();
    const old = beginViewportOperation(state, {
      sessionKey: state.sessionKey,
      kind: 'prefetch',
      anchor: { identity: 'row:middle', kind: 'message', offset: 42 },
    });
    const oldAuthorization = captureViewportAuthorization(old);
    const next = beginViewportOperation(state, {
      sessionKey: 'project:session-b',
      kind: 'jump',
      anchor: { identity: 'row:target', kind: 'message', offset: 260 },
    });

    completeViewportOperation(state, old);

    expect(currentViewportOwner(state)).toBe(next);
    expect(isViewportAuthorizationCurrent(state, oldAuthorization)).toBe(false);
    expect(isViewportAuthorizationCurrent(state, captureViewportAuthorization(next))).toBe(true);
  });

  it('allows same-session page data policy independently from stale viewport authority', () => {
    const state = owner();
    const operation = beginViewportOperation(state, {
      sessionKey: state.sessionKey,
      kind: 'prefetch',
      anchor: { identity: 'row:middle', kind: 'message', offset: 42 },
    });
    const authorization = captureViewportAuthorization(operation);
    noteViewportInput(state, 'wheel');

    expect(isDataAuthorizationCurrent(state, authorization)).toBe(true);
    expect(isViewportAuthorizationCurrent(state, authorization)).toBe(false);
  });
});
