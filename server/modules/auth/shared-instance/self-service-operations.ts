/**
 * Own-account operations every role holds (gap-shared-instance-headless-browser-session,
 * gap-shared-instance-oauth-consent-and-app-surfaces-inventory).
 *
 * Every entry's subject is the caller's OWN account: the handoff service derives the
 * user and role from the resolved principal, and the OAuth consent/grant operations
 * read or write only the signed-in user's own consent decision and grants. A Reader
 * therefore reaches them too, which is why this is the ONE table a Reader may reach
 * with a write-class operation. Keeping the table in this leaf (no imports) keeps
 * `contract.ts` under its line budget and keeps the exception explicit: these rows are
 * not part of the Reader BROWSE whitelist.
 *
 * Each entry declares its own `operationClass`; `selfServiceCatalogEntries()` honors it
 * instead of hardcoding `write`, so a consent READ stays a read (matching its REST row)
 * while a decision/revoke is a write.
 */
export const SELF_SERVICE_OPERATIONS = {
  'browserSession.handoff-issue': { capability: 'session.handoff', surface: 'rest', operationClass: 'write' },
  'browserSession.handoff-revoke': { capability: 'session.handoff', surface: 'rest', operationClass: 'write' },
  'mcp.consent.read': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'read' },
  'mcp.consent.decide': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'write' },
  'mcp.grants.read': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'read' },
  'mcp.grants.revoke': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'write' },
} as const;

/** The catalog rows: own-account operations a Reader may reach, each with its own class. */
export function selfServiceCatalogEntries() {
  return Object.entries(SELF_SERVICE_OPERATIONS).map(([name, { capability, surface, operationClass }]) => [
    name,
    { capability, surface, operationClass, readerWhitelisted: true as const },
  ] as const);
}

/** The capabilities the own-account table contributes to every role. */
export function selfServiceCapabilities() {
  return Object.values(SELF_SERVICE_OPERATIONS).map((entry) => entry.capability);
}
