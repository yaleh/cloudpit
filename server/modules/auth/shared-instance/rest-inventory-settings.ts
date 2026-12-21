/**
 * Settings → API / provider / instance REST rows for shared-instance mode
 * (gap-shared-instance-settings-rest-parity).
 *
 * The main inventory is at its 260-line budget, so this family lives in its own
 * module and is composed by `rest-inventory.groups.ts`, exactly like the OAuth
 * row module. Every row precedes its mount's default-deny fallback, so a shape
 * this file does not name still falls through to the mount's `operation: null`
 * row and is refused as UNCLASSIFIED.
 *
 * Policy (one row per real route shape, no mount-wide allow):
 *   - PERSONAL, every role: the caller's own tokens/credentials/push/preferences/
 *     notification switches (`personal.*`, `personal.manage`, own row only) plus
 *     the gateway/audit reads (`metadata.read`).
 *   - PROVIDER, Writer+Owner: settings reads are `metadata.read`; writes and the
 *     real connection probes are `providers.manage`. The generic provider surface
 *     (today CodeBuddy's `models` mount) and the dsh/inference/agy profile routes
 *     are named individually, so a newly registered surface stays refused until a
 *     row is added — the settings router walk reds until then.
 *   - INSTANCE, Owner: cockpit session-start, remote access, diagnostics, system
 *     update/deploy and plugin/browser-use administration (`settings.manage`).
 *     The deploy-readiness read is server metadata. A read that would reveal a
 *     secret is never listed here as a broad read.
 *
 * Consumers: `rest-inventory.groups.ts` and, through it, `rest-inventory.ts` (the
 * runtime matcher) and the independent security audit.
 */
import type { RestInventoryRow } from './rest-inventory-oauth.js';

/** The settings/personal/provider/instance shapes; each precedes its mount fallback. */
export const SETTINGS_PARITY_ROWS: readonly RestInventoryRow[] = [
  // Personal: Settings → API & Tokens, Notifications and push (own account only).
  ['/api/settings', 'GET', '/access-tokens', 'read', 'personal.tokens.list'],
  ['/api/settings', 'POST', '/access-tokens', 'write', 'personal.tokens.issue'],
  ['/api/settings', 'DELETE', '/access-tokens/:tokenId', 'write', 'personal.tokens.revoke'],
  ['/api/settings', 'GET', '/credentials', 'read', 'personal.credentials.list'],
  ['/api/settings', 'POST', '/credentials', 'write', 'personal.credentials.create'],
  ['/api/settings', 'DELETE', '/credentials/:credentialId', 'write', 'personal.credentials.delete'],
  ['/api/settings', 'PATCH', '/credentials/:credentialId/toggle', 'write', 'personal.credentials.toggle'],
  ['/api/settings', 'GET', '/push/vapid-public-key', 'read', 'personal.push.key'],
  ['/api/settings', 'POST', '/push/subscribe', 'write', 'personal.push.subscribe'],
  ['/api/settings', 'POST', '/push/unsubscribe', 'write', 'personal.push.unsubscribe'],
  ['/api/settings', 'GET', '/mcp-gateway', 'read', 'personal.mcpGateway.read'],
  ['/api/settings', 'GET', '/mcp-audit', 'read', 'personal.mcpAudit.read'],
  // Process-wide command-receipt retention readings (counts/timestamps, never a payload): a read.
  ['/api/settings', 'GET', '/command-receipts', 'read', 'metadata.read'],

  // Provider settings: reads are metadata; writes and probes are Writer operations.
  ['/api/settings', 'GET', '/codex/model-providers/import', 'read', 'metadata.read'],
  ['/api/settings', 'POST', '/codex/model-providers/import', 'write', 'providers.manage'],
  ['/api/settings', 'GET', '/codex/model-providers', 'read', 'metadata.read'],
  ['/api/settings', 'POST', '/codex/model-providers/test', 'write', 'providers.manage'],
  ['/api/settings', 'PUT', '/codex/model-providers', 'write', 'providers.manage'],
  ['/api/settings', 'GET', '/agy/custom-endpoint', 'read', 'metadata.read'],
  ['/api/settings', 'POST', '/agy/custom-endpoint/test', 'write', 'providers.manage'],
  ['/api/settings', 'PUT', '/agy/custom-endpoint', 'write', 'providers.manage'],
  // CodeBuddy's user-level `models.json` is the one registered generic surface today.
  ['/api/settings', 'GET', '/codebuddy/models', 'read', 'metadata.read'],
  ['/api/settings', 'PUT', '/codebuddy/models', 'write', 'providers.manage'],
  ['/api/settings', 'POST', '/codebuddy/models/test', 'write', 'providers.manage'],
  ['/api/settings', 'GET', '/agy/service-profiles', 'read', 'metadata.read'],
  ['/api/settings', 'PUT', '/agy/service-profiles', 'write', 'providers.manage'],
  ['/api/settings', 'GET', '/dsh/profile', 'read', 'metadata.read'],
  ['/api/settings', 'PUT', '/dsh/profile', 'write', 'providers.manage'],
  ['/api/settings', 'GET', '/inference', 'read', 'metadata.read'],
  ['/api/settings', 'PUT', '/inference', 'write', 'providers.manage'],
  ['/api/settings', 'POST', '/inference/test', 'write', 'providers.manage'],

  // Instance settings (Owner): cockpit launch selection.
  ['/api/settings', 'GET', '/cockpit/session-start', 'write', 'settings.manage'],
  ['/api/settings', 'PUT', '/cockpit/session-start', 'write', 'settings.manage'],
  ['/api/settings', 'PATCH', '/cockpit/session-start', 'write', 'settings.manage'],

  // Personal account rows outside `/api/settings` (own account only).
  ['/api/user', 'GET', '/preferences', 'read', 'personal.preferences.read'],
  ['/api/user', 'PATCH', '/preferences', 'write', 'personal.preferences.write'],
  ['/api/user', 'GET', '/onboarding-status', 'read', 'personal.preferences.read'],
  ['/api/user', 'POST', '/complete-onboarding', 'write', 'personal.onboarding.complete'],
  ['/api/user', 'GET', '/git-config', 'read', 'personal.gitConfig.read'],
  ['/api/user', 'POST', '/git-config', 'write', 'personal.gitConfig.write'],

  // Instance settings (Owner): remote access hub.
  ['/api/remote-access', 'GET', '/status', 'write', 'settings.manage'],
  ['/api/remote-access', 'GET', '/config', 'write', 'settings.manage'],
  ['/api/remote-access', 'POST', '/config/test', 'write', 'settings.manage'],
  ['/api/remote-access', 'PUT', '/config', 'write', 'settings.manage'],
  ['/api/remote-access', 'POST', '/connect', 'write', 'settings.manage'],
  ['/api/remote-access', 'POST', '/poll', 'write', 'settings.manage'],
  ['/api/remote-access', 'POST', '/disconnect', 'write', 'settings.manage'],

  // Instance settings (Owner): diagnostics. These can carry logs and a support bundle.
  ['/api/diagnostics', 'GET', '/features', 'write', 'settings.manage'],
  ['/api/diagnostics', 'GET', '/recent-failures', 'write', 'settings.manage'],
  ['/api/diagnostics', 'GET', '/bundle', 'write', 'settings.manage'],
  ['/api/diagnostics', 'GET', '/logs/sources', 'write', 'settings.manage'],
  ['/api/diagnostics', 'GET', '/logs', 'write', 'settings.manage'],

  // Instance settings (Owner): system update/deploy; readiness is server metadata.
  ['/api/system', 'GET', '/deploy-readiness', 'read', 'metadata.read'],
  ['/api/system', 'POST', '/update', 'write', 'settings.manage'],
  ['/api/system', 'POST', '/deploy', 'write', 'settings.manage'],

  // Instance settings (Owner): plugin administration and browser-use runtime.
  ['/api/plugins', 'POST', '/install', 'write', 'settings.manage'],
  ['/api/plugins', 'POST', '/:name/update', 'write', 'settings.manage'],
  ['/api/plugins', 'PUT', '/:name/enable', 'write', 'settings.manage'],
  ['/api/plugins', 'DELETE', '/:name', 'write', 'settings.manage'],
  ['/api/browser-use', 'GET', '/status', 'read', 'metadata.read'],
  ['/api/browser-use', 'GET', '/settings', 'write', 'settings.manage'],
  ['/api/browser-use', 'PUT', '/settings', 'write', 'settings.manage'],
  ['/api/browser-use', 'POST', '/runtime/install', 'write', 'settings.manage'],
];
