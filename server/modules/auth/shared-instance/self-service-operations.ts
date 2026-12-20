/**
 * The two own-account identity operations every role holds
 * (gap-shared-instance-headless-browser-session).
 *
 * They are writes — issuing and withdrawing a handoff grant creates/tombstones a
 * row — but their only subject is the caller's OWN account: the handoff service
 * derives the user and role from the resolved principal and the request cannot
 * name another account. They are therefore allowed for Reader too, and are the one
 * write-class table a Reader may reach. Keeping the table in this leaf (no imports)
 * keeps `contract.ts` under its line budget and keeps the exception explicit: it
 * is not part of the Reader BROWSE whitelist.
 *
 * `contract.ts` adds these to the single operation catalog as
 * `operationClass: 'write', readerWhitelisted: true`.
 */
export const SELF_SERVICE_OPERATIONS = {
  'browserSession.handoff-issue': { capability: 'session.handoff', surface: 'rest' },
  'browserSession.handoff-revoke': { capability: 'session.handoff', surface: 'rest' },
} as const;

/** The catalog rows: own-account writes a Reader may reach. */
export function selfServiceCatalogEntries() {
  return Object.entries(SELF_SERVICE_OPERATIONS).map(([name, entry]) => [
    name,
    { ...entry, operationClass: 'write' as const, readerWhitelisted: true as const },
  ] as const);
}

/** The capabilities the own-account table contributes to every role. */
export function selfServiceCapabilities() {
  return Object.values(SELF_SERVICE_OPERATIONS).map((entry) => entry.capability);
}
