export type TranscriptSemanticAnchorKind = 'message' | 'work-segment-header';

export type TranscriptSemanticAnchor = {
  kind: TranscriptSemanticAnchorKind;
  identity: string;
  offset: number;
};

export type ResolvedTranscriptSemanticAnchor = {
  status: 'resolved';
  element: HTMLElement;
  offset: number;
};

export type UnresolvedTranscriptSemanticAnchor = {
  status: 'unresolved';
  reason: 'identity-not-rendered';
};

export type TranscriptSemanticAnchorResolution =
  | ResolvedTranscriptSemanticAnchor
  | UnresolvedTranscriptSemanticAnchor;

const parseMembers = (value: string | undefined): string[] => {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((member): member is string => typeof member === 'string') : [];
  } catch {
    return value.split(/\s+/).filter(Boolean);
  }
};

function rowWrappers(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'));
}

/** Capture the first permanent row wrapper intersecting the pane's top edge. */
function anchorForElement(element: HTMLElement, paneTop: number, groupMemberIndex: 'first' | 'last'): TranscriptSemanticAnchor | null {
  const members = parseMembers(element.dataset.transcriptAnchorMembers);
  if (members.length > 0) {
    return {
      kind: 'work-segment-header',
      identity: groupMemberIndex === 'last' ? members[members.length - 1]! : members[0]!,
      offset: element.getBoundingClientRect().top - paneTop,
    };
  }

  const identity = element.dataset.transcriptViewportId;
  if (!identity) return null;
  return { kind: 'message', identity, offset: element.getBoundingClientRect().top - paneTop };
}

export function captureTranscriptSemanticAnchor(container: HTMLElement): TranscriptSemanticAnchor | null {
  const paneTop = container.getBoundingClientRect().top;
  const selected = rowWrappers(container)
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.bottom >= paneTop)
    .sort((left, right) => left.rect.top - right.rect.top)[0];
  return selected ? anchorForElement(selected.element, paneTop, 'first') : null;
}

/** Resolve the initial/explicit tail target to the last visible transcript wrapper. */
export function captureLatestTranscriptSemanticAnchor(container: HTMLElement): TranscriptSemanticAnchor | null {
  const wrappers = rowWrappers(container);
  const paneTop = container.getBoundingClientRect().top;
  const paneBottom = container.getBoundingClientRect().bottom;
  const visible = wrappers.filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > paneTop && rect.top < paneBottom;
  });
  const selected = visible[visible.length - 1] ?? wrappers[wrappers.length - 1];
  return selected ? anchorForElement(selected, paneTop, 'last') : null;
}

/** Resolve a semantic anchor after a React commit, remount, or group-key change. */
export function resolveTranscriptSemanticAnchor(
  container: HTMLElement,
  anchor: TranscriptSemanticAnchor,
): TranscriptSemanticAnchorResolution {
  const wrappers = rowWrappers(container);
  const element = wrappers.find((candidate) => {
    if (anchor.kind === 'message') {
      return candidate.dataset.transcriptViewportId === anchor.identity;
    }
    return parseMembers(candidate.dataset.transcriptAnchorMembers).includes(anchor.identity);
  });
  return element
    ? { status: 'resolved', element, offset: anchor.offset }
    : { status: 'unresolved', reason: 'identity-not-rendered' };
}
