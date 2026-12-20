/**
 * Row-module composition for the shared-instance REST inventory
 * (gap-shared-instance-oauth-consent-and-app-surfaces-inventory,
 * gap-shared-instance-settings-rest-parity, gap-shared-instance-app-ui-rest-parity).
 *
 * `rest-inventory.ts` is at its 260-line ceiling, so row families live in their
 * own modules and are composed here. The main file spreads `REST_ROUTE_ROW_GROUPS`
 * into `compile([...])`; the independent audit derives its row source from this
 * same module list, so a dropped import surfaces as missing rows instead of a
 * silent default-deny.
 *
 * ORDER IS POLICY. Equal-mount rows are tried in composition order, and the app-UI
 * family is composed BEFORE the settings family because this task re-decided two of
 * those shapes (browser-use `GET /settings` is a metadata read, not an Owner read).
 * Putting the later decision first keeps the composed table readable as "newest
 * decision wins"; an unlisted shape still falls through to the mount's default-deny
 * row, and no mount is opened wholesale.
 *
 * Consumers: `rest-inventory.ts` (runtime) and `scripts/shared-instance/security-audit.mjs`.
 */
import type { RestInventoryRow } from './rest-inventory-oauth.js';
import { OAUTH_CONSENT_ROWS } from './rest-inventory-oauth.js';
import { APP_UI_ROWS } from './rest-inventory-app.js';
import { SETTINGS_PARITY_ROWS } from './rest-inventory-settings.js';

/** Every row module, in the order they are spread into the inventory. */
export const REST_ROUTE_ROW_GROUPS: readonly RestInventoryRow[] = [
  ...OAUTH_CONSENT_ROWS,
  // The app-UI family comes before the settings family so its browser-use re-decision
  // (metadata read) is the row the matcher returns.
  ...APP_UI_ROWS,
  ...SETTINGS_PARITY_ROWS,
];
