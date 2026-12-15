/**
 * Compact JSON response contracts shared by in-process generation and offline replay.
 * These are prompt descriptions; the strict validators remain the authority.
 */
const EVIDENCE_REF = '{"taskId":<string>,"section":<string>}';

export const EXTRACTION_RESPONSE_SHAPE = [
  '{"schema":"task-history-semantic-extraction/v1","batchId":<request batchId>,"tasks":[',
  '{"taskId":<string>,"themeKeys":[<string>],"claimedStatus":<string|null>,',
  '"development":{"expectation":<string>,"interpretation":<string>,"currentBoundary":<string>,',
  `"evidenceRefs":[${EVIDENCE_REF}]},`,
  `"claims":[{"claim":<string>,"evidenceRefs":[${EVIDENCE_REF}]}],`,
  '"openItems":[{"category":"unfinished-task"|"needs-human-verification"|"unknown-verification"|"missing-history-timestamp"|"read-error"|"truncation"|"dependency-closure-only"|"unorderable-time"|"invalid-evidence-ref",',
  '"status":"open"|"pending-verification","question":<string>,"taskIds":[<string>],"reason":<string|null>,',
  `"evidenceRefs":[${EVIDENCE_REF}]}]}`,
  ']}',
].join('');

export const SYNTHESIS_RESPONSE_SHAPE = [
  '{"schema":"task-history-theme-synthesis/v1","themes":[',
  '{"key":<string>,"title":<string>,"summary":<string>,"taskIds":[<string>],"relationship":<string>,',
  '"domainCompletion":"complete"|"incomplete","domainCompletionReason":<string>,',
  '"mechanicalBasis":{"kind":"label"|"dependency-edge"|"none","value":<string|null>},',
  `"evidenceRefs":[${EVIDENCE_REF}]}`,
  '],"timeline":[',
  `{"taskId":<string>,"themeKey":<string>,"expectation":<string>,"interpretation":<string>,"currentBoundary":<string>,"evidenceRefs":[${EVIDENCE_REF}]}`,
  ']}',
].join('');

/** @param {'extraction' | 'synthesis'} pass @returns {string} */
export function responseShapeFor(pass) {
  return pass === 'extraction' ? EXTRACTION_RESPONSE_SHAPE : SYNTHESIS_RESPONSE_SHAPE;
}
