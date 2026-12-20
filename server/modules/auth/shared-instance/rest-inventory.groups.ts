/**
 * Row-module composition for the shared-instance REST inventory
 * (gap-shared-instance-oauth-consent-and-app-surfaces-inventory,
 * gap-shared-instance-settings-rest-parity).
 *
 * `rest-inventory.ts` is at its 260-line ceiling, so row families live in their
 * own modules and are composed here. The main file spreads `REST_ROUTE_ROW_GROUPS`
 * into `compile([...])`; the independent audit derives its row source from this
 * same module list, so a dropped import surfaces as missing rows instead of a
 * silent default-deny.
 *
 * Consumers: `rest-inventory.ts` (runtime) and `scripts/shared-instance/security-audit.mjs`.
 */
import type { RestInventoryRow } from './rest-inventory-oauth.js';
import { OAUTH_CONSENT_ROWS } from './rest-inventory-oauth.js';
import { SETTINGS_PARITY_ROWS } from './rest-inventory-settings.js';

/** Every row module, in the order they are spread into the inventory. */
export const REST_ROUTE_ROW_GROUPS: readonly RestInventoryRow[] = [
  ...OAUTH_CONSENT_ROWS,
  ...SETTINGS_PARITY_ROWS,
];
