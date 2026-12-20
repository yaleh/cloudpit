/**
 * Own-account operations every role holds (gap-shared-instance-headless-browser-session,
 * gap-shared-instance-oauth-consent-and-app-surfaces-inventory,
 * gap-shared-instance-settings-rest-parity, gap-shared-instance-app-ui-rest-parity).
 *
 * Every entry's subject is the caller's OWN account: the handoff service derives the
 * user and role from the resolved principal, and the OAuth consent/grant operations
 * read or write only the signed-in user's own consent decision and grants; the Settings
 * → API / personal operations pass the authenticated user id to every service call, so
 * a role can only ever see and change its own tokens, credentials, preferences, push
 * subscription and notification switches. A Reader therefore reaches them too, which is
 * why this is the ONE table a Reader may reach with a write-class operation. Keeping the
 * table in this leaf (no imports) keeps `contract.ts` under its line budget and keeps the
 * exception explicit: these rows are not part of the Reader BROWSE whitelist.
 *
 * Each entry declares its own `operationClass`; `selfServiceCatalogEntries()` honors it
 * instead of hardcoding `write`, so a consent/personal READ stays a read (matching its
 * REST row) while a decision/revoke is a write.
 */
export const SELF_SERVICE_OPERATIONS = {
  'browserSession.handoff-issue': { capability: 'session.handoff', surface: 'rest', operationClass: 'write' },
  'browserSession.handoff-revoke': { capability: 'session.handoff', surface: 'rest', operationClass: 'write' },
  // Device authorization (gap-shared-instance-mcp-device-flow): the page reads the
  // exact origin/session/policy it is asked to approve, then the signed-in user
  // approves or denies for their OWN account. Both are own-account operations; the
  // runner's public start/poll arms carry no identity and never reach the gate.
  'browserSession.device-read': { capability: 'session.handoff', surface: 'rest', operationClass: 'read' },
  'browserSession.device-decide': { capability: 'session.handoff', surface: 'rest', operationClass: 'write' },
  'mcp.consent.read': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'read' },
  'mcp.consent.decide': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'write' },
  'mcp.grants.read': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'read' },
  'mcp.grants.revoke': { capability: 'mcp.authorize', surface: 'rest', operationClass: 'write' },

  // Settings → API & Tokens: the caller's own PATs and GitHub credentials.
  'personal.tokens.list': { capability: 'personal.manage', surface: 'rest', operationClass: 'read' },
  'personal.tokens.issue': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.tokens.revoke': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.credentials.list': { capability: 'personal.manage', surface: 'rest', operationClass: 'read' },
  'personal.credentials.create': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.credentials.delete': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.credentials.toggle': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  // The gateway status and the tool-call audit are server metadata, not account state.
  'personal.mcpGateway.read': { capability: 'metadata.read', surface: 'rest', operationClass: 'read' },
  'personal.mcpAudit.read': { capability: 'metadata.read', surface: 'rest', operationClass: 'read' },

  // Settings → Notifications / personal preferences / onboarding / git identity.
  'notificationPreferences.write': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.preferences.read': { capability: 'personal.manage', surface: 'rest', operationClass: 'read' },
  'personal.preferences.write': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.onboarding.complete': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.gitConfig.read': { capability: 'personal.manage', surface: 'rest', operationClass: 'read' },
  'personal.gitConfig.write': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },

  // Web push: the public VAPID key is a read; the subscription is the caller's own row.
  'personal.push.key': { capability: 'personal.manage', surface: 'rest', operationClass: 'read' },
  'personal.push.subscribe': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.push.unsubscribe': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },

  // The observation surface's own-account state (gap-shared-instance-app-ui-rest-parity):
  // the seen cursor, the pin list and the caller's own view-event batch. These are the
  // signed-in user's telemetry, not shared session state, so every role holds them; the
  // handler derives the subject from the authenticated principal.
  'personal.observation.seen': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'personal.observation.watch': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
  'viewEvents.record': { capability: 'personal.manage', surface: 'rest', operationClass: 'write' },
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
