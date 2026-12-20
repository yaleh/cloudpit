// authRoutes: used by the server entrypoint to mount public authentication endpoints.
export { authRoutes } from './auth.module.js';
// credentialVerifier: the assembled non-throwing credential check the OAuth
// consent page authenticates its browser user with. Consumers: server/index.ts,
// which injects it into the AC-268 OAuth mount.
export { credentialVerifier } from './auth.module.js';

// createCredentialVerifier: the non-throwing credential-check narrow port the
// OAuth consent page (AC-260, oauth module) authenticates its browser user
// with, and the contract its criterion exercises. Wraps authService.login.
export { createCredentialVerifier } from './credential-verifier.js';
export type {
  CredentialVerificationResult,
  CredentialVerifier,
} from './credential-verifier.js';

// authenticateToken: used by the server entrypoint to protect authenticated API modules.
export { authenticateToken } from './auth.middleware.js';
// authenticateWebSocket: used by WebSocket setup to verify connection tokens.
export { authenticateWebSocket } from './auth.middleware.js';
// validateApiKey: used by the server entrypoint for optional API-wide key validation.
export { validateApiKey } from './auth.middleware.js';

// createAuthRequestLogger: used by the server entrypoint, which mounts it on
// `/api/auth` ahead of the auth router so every request — including one the
// middleware refuses — leaves one secret-free line.
export { createAuthRequestLogger } from './auth-request-log.service.js';

// The shared-instance approval/operation ledger (MU-09). Re-exported through the
// module barrel because every approval surface (REST, WebSocket, MCP) lives
// outside `modules/auth` and the boundaries rule forbids deep cross-module
// imports.
export { approvalLedger, createApprovalLedger, APPROVAL_OPERATIONS } from './shared-instance/approval-ledger.js';
export type {
  ApprovalDecideInput,
  ApprovalDecideOutcome,
  ApprovalLedgerEntry,
  ApprovalLedgerQuery,
  ApprovalLedgerStore,
  ApprovalResult,
  ApprovalSurface,
} from './shared-instance/approval-ledger.js';
// The shared-instance services (GOAL-067). The composition root that turns the mode
// on builds ONE set of these (login route, REST middleware, WebSocket gate), and the
// WebSocket criterion drives the same services over a real temp database — so they
// are published here like every other cross-module consumer's entry point.
export { createAccountService } from './shared-instance/accounts.js';
export type { AccountService, PublicAccount } from './shared-instance/accounts.js';
export {
  SHARED_CSRF_HEADER,
  SHARED_SESSION_COOKIE,
  createSessionService,
  createWebSocketAuthorizer,
} from './shared-instance/sessions.js';
export {
  classifyFileTreeRequest,
  createSharedInstanceSurfaceGate,
} from './shared-instance/entry-gate.js';
export type { ResolvedSession, SessionService } from './shared-instance/sessions.js';
export { createTokenService } from './shared-instance/tokens.js';
export type { TokenService } from './shared-instance/tokens.js';
// The password-change use cases (PW-02) and their principal vocabulary. The CLI
// composition root builds these over the same SQLite stores so `cloudpit passwd`
// reuses the Web/API verification, hashing and `session_version` write instead of
// a second implementation.
export { createAccountCredentials } from './shared-instance/credentials.js';
export type { AccountCredentials } from './shared-instance/credentials.js';
export { createPasswordChangeService } from './shared-instance/password-change.service.js';
export type { PasswordChangeService } from './shared-instance/password-change.service.js';
export type { Principal } from './shared-instance/contract.js';
// The WebSocket authorization gate (MU-05): frame classification + the
// connection-bound principal, consumed by the transport's upgrade check and the
// chat gateway.
export { WS_FRAME_OPERATIONS, classifyWsFrame, createWsGate } from './shared-instance/ws-gate.js';
export type {
  WsBoundConnection,
  WsFrameAuthorization,
  WsGate,
  WsGateOptions,
  WsGateRecord,
  WsUpgradeHeaders,
} from './shared-instance/ws-gate.js';
// The REST inventory (GOAL-067 / MU-04): the runtime matcher other modules' criteria
// resolve a Settings/provider/instance shape through. Re-exported from the barrel so a
// cross-module test (settings route-coverage) does not deep-import this module's files.
export { REST_ROUTE_RULES, matchRestRoute } from './shared-instance/rest-inventory.js';
export type { RestRouteRule } from './shared-instance/rest-inventory.js';
