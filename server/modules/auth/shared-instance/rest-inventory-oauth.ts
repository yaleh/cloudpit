/**
 * OAuth consent and connected-app REST rows for shared-instance mode
 * (gap-shared-instance-oauth-consent-and-app-surfaces-inventory).
 *
 * These rows live in their own module so the main inventory stays under its
 * 260-line budget and later settings/app parity tasks can add a sibling module
 * instead of growing `rest-inventory.ts`. `rest-inventory.groups.ts` composes the
 * row modules and `rest-inventory.ts` spreads the composed table into `compile()`,
 * so the runtime matcher and the independent audit read the same source.
 *
 * Least privilege, not a public surface:
 *   - the consent context/decision are authenticated self-service for EVERY role
 *     (`mcp.consent.*`, capability `mcp.authorize`, own account only);
 *   - the caller's own connected-app grants/tokens are self-service (`mcp.grants.*`);
 *   - OAuth client administration (list/disable/register) stays Owner-only
 *     (`settings.manage`, capability `account.manage`), and is write-class.
 * An unlisted method or path still falls through to its mount's default-deny row.
 *
 * Consumers: `rest-inventory.groups.ts` (composition) and, through it,
 * `rest-inventory.ts` (the runtime matcher) and the independent security audit.
 */
import type { OperationClass, Surface } from './contract.js';

/** One inventory tuple, structurally identical to `rest-inventory.ts`'s `Row`. */
export type RestInventoryRow = [
  mount: string,
  method: string,
  pattern: string,
  operationClass: OperationClass,
  operation: string | null,
  guard?: 'public' | 'authorize',
  surface?: Surface,
];

/** The consent and connected-app shapes; each precedes its mount's fallback row. */
export const OAUTH_CONSENT_ROWS: readonly RestInventoryRow[] = [
  ['/api/oauth/authorize', 'GET', '/context', 'read', 'mcp.consent.read'],
  ['/api/oauth/authorize', 'POST', '/decision', 'write', 'mcp.consent.decide'],
  ['/api/settings', 'GET', '/oauth-tokens', 'read', 'mcp.grants.read'],
  ['/api/settings', 'GET', '/oauth-grants', 'read', 'mcp.grants.read'],
  ['/api/settings', 'DELETE', '/oauth-grants/:grantId', 'write', 'mcp.grants.revoke'],
  ['/api/settings', 'GET', '/oauth-clients', 'write', 'settings.manage'],
  ['/api/settings', 'PATCH', '/oauth-clients/:clientId/disable', 'write', 'settings.manage'],
  ['/api/oauth/clients', 'POST', '/', 'write', 'settings.manage'],
];
