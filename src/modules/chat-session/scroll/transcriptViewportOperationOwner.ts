export type TranscriptViewportOperationKind =
  /** Browser-native scroll anchoring owns the pane; the app writes nothing. */
  | 'native'
  | 'session-open'
  | 'user-scroll'
  | 'prefetch'
  | 'explicit-page'
  | 'jump'
  | 'load-all'
  | 'bottom'
  | 'restore'
  | 'stable-anchor';

export type TranscriptViewportAnchor = {
  identity: string;
  kind: 'message' | 'work-segment-header' | 'tail' | 'bootstrap-unresolved';
  offset: number;
};

export type TranscriptViewportOperation = {
  id: number;
  sessionKey: string;
  generation: number;
  sessionGeneration: number;
  dataGeneration: number;
  inputSequence: number;
  kind: TranscriptViewportOperationKind;
  anchor: TranscriptViewportAnchor | null;
};

export type TranscriptViewportOperationOwner = {
  sessionKey: string;
  sessionGeneration: number;
  dataGeneration: number;
  generation: number;
  inputSequence: number;
  nextOperationId: number;
  active: TranscriptViewportOperation | null;
};

export type TranscriptViewportAuthorization = {
  operationId: number;
  sessionKey: string;
  sessionGeneration: number;
  dataGeneration: number;
  generation: number;
  inputSequence: number;
};

export function createTranscriptViewportOperationOwner(sessionKey: string): TranscriptViewportOperationOwner {
  return {
    sessionKey,
    sessionGeneration: 0,
    dataGeneration: 0,
    generation: 0,
    inputSequence: 0,
    nextOperationId: 1,
    active: null,
  };
}

function activate(
  owner: TranscriptViewportOperationOwner,
  input: { sessionKey: string; kind: TranscriptViewportOperationKind; anchor: TranscriptViewportAnchor | null },
): TranscriptViewportOperation {
  if (owner.sessionKey !== input.sessionKey) {
    owner.sessionKey = input.sessionKey;
    owner.sessionGeneration += 1;
    owner.inputSequence += 1;
  }
  if (input.kind === 'jump' || input.kind === 'bottom' || input.kind === 'load-all') {
    owner.dataGeneration += 1;
  }
  owner.generation += 1;
  const operation: TranscriptViewportOperation = {
    id: owner.nextOperationId++,
    sessionKey: owner.sessionKey,
    generation: owner.generation,
    sessionGeneration: owner.sessionGeneration,
    dataGeneration: owner.dataGeneration,
    inputSequence: owner.inputSequence,
    kind: input.kind,
    anchor: input.anchor,
  };
  owner.active = operation;
  return operation;
}

export const beginViewportOperation = (
  owner: TranscriptViewportOperationOwner,
  input: { sessionKey: string; kind: TranscriptViewportOperationKind; anchor: TranscriptViewportAnchor | null },
): TranscriptViewportOperation => activate(owner, input);

export const captureViewportAuthorization = (operation: TranscriptViewportOperation): TranscriptViewportAuthorization => ({
  operationId: operation.id,
  sessionKey: operation.sessionKey,
  sessionGeneration: operation.sessionGeneration,
  dataGeneration: operation.dataGeneration,
  generation: operation.generation,
  inputSequence: operation.inputSequence,
});

export function noteViewportInput(
  owner: TranscriptViewportOperationOwner,
  _inputKind: 'wheel' | 'touch' | 'key' | 'pointer',
  anchor: TranscriptViewportAnchor | null = owner.active?.anchor ?? null,
): TranscriptViewportOperation {
  owner.inputSequence += 1;
  return activate(owner, {
    sessionKey: owner.sessionKey,
    kind: 'user-scroll',
    anchor,
  });
}

export const currentViewportOwner = (owner: TranscriptViewportOperationOwner) => owner.active;

/**
 * Whether the browser owns the pane's scroll anchoring right now.
 *
 * `native` is the explicit idle mode: the app wrote nothing and must not
 * correct ordinary layout changes. A `user-scroll` owner is treated as native
 * too — a gesture is the reader moving the pane, and native anchoring is what
 * holds the reading position as rows above re-measure. Only an explicit
 * operation (prepend/restore, load earlier/all, jump, bottom, first open) takes
 * the pane back.
 */
export function isNativeViewportOwner(
  owner: TranscriptViewportOperation | null | undefined,
): owner is (TranscriptViewportOperation & { kind: 'native' | 'user-scroll' }) | null | undefined {
  return owner === null || owner === undefined || owner.kind === 'native' || owner.kind === 'user-scroll';
}

export function updateViewportOperationAnchor(
  owner: TranscriptViewportOperationOwner,
  anchor: TranscriptViewportAnchor | null,
): TranscriptViewportOperation | null {
  const active = owner.active;
  if (!active || active.kind !== 'user-scroll') return null;
  owner.generation += 1;
  const next = {
    ...active,
    id: owner.nextOperationId++,
    generation: owner.generation,
    anchor,
  };
  owner.active = next;
  return next;
}

/** Release a finite operation while retaining its concrete semantic anchor. */
export function settleViewportAuthorization(
  owner: TranscriptViewportOperationOwner,
  authorization: TranscriptViewportAuthorization,
  anchor: TranscriptViewportAnchor | null,
): TranscriptViewportOperation | null {
  if (!isViewportAuthorizationCurrent(owner, authorization) || !owner.active) return null;
  return settleViewportOperation(owner, owner.active, anchor);
}

/** Release a finite operation while retaining its concrete semantic anchor. */
export function settleViewportOperation(
  owner: TranscriptViewportOperationOwner,
  operation: TranscriptViewportOperation,
  anchor: TranscriptViewportAnchor | null,
): TranscriptViewportOperation | null {
  if (owner.active?.id !== operation.id || owner.generation !== operation.generation) return null;
  return activate(owner, {
    sessionKey: operation.sessionKey,
    kind: 'stable-anchor',
    anchor,
  });
}

/**
 * Hands the pane back to browser-native anchoring.
 *
 * Called when an explicit operation has settled (an older-page prepend, a
 * restore, a jump, an explicit bottom) and the reading position must be held
 * by the browser again instead of by a correction hold that would write the
 * pane on every later layout change.
 */
export function settleViewportOperationToNative(
  owner: TranscriptViewportOperationOwner,
  operation: TranscriptViewportOperation,
): TranscriptViewportOperation | null {
  if (owner.active?.id !== operation.id || owner.generation !== operation.generation) return null;
  return activate(owner, {
    sessionKey: operation.sessionKey,
    kind: 'native',
    anchor: null,
  });
}

export function isDataAuthorizationCurrent(
  owner: TranscriptViewportOperationOwner,
  authorization: TranscriptViewportAuthorization,
): boolean {
  return owner.sessionKey === authorization.sessionKey
    && owner.sessionGeneration === authorization.sessionGeneration
    && owner.dataGeneration === authorization.dataGeneration;
}

export function isViewportAuthorizationCurrent(
  owner: TranscriptViewportOperationOwner,
  authorization: TranscriptViewportAuthorization,
  viewportId = owner.sessionKey,
): boolean {
  return isDataAuthorizationCurrent(owner, authorization)
    && viewportId === authorization.sessionKey
    && owner.generation === authorization.generation
    && owner.inputSequence === authorization.inputSequence
    && owner.active?.id === authorization.operationId;
}

export function completeViewportOperation(
  owner: TranscriptViewportOperationOwner,
  operation: TranscriptViewportOperation,
): boolean {
  if (owner.active?.id !== operation.id || owner.generation !== operation.generation) return false;
  owner.generation += 1;
  owner.active = null;
  return true;
}
