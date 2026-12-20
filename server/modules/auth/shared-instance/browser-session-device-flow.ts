/**
 * Server-mediated Device Authorization Grant for the isolated headless MCP browser
 * (gap-shared-instance-mcp-device-flow).
 *
 * The runner POSTs the public HTTPS origin it will poll, the exact session path it
 * wants, and its declared request/frame opt-ins (empty is the read-only default).
 * It receives a high-entropy device code (kept only as a SHA-256 hash) and a short
 * human user code that the user types on the same-origin authorization page. The
 * approving principal is whichever shared-instance session the browser already has;
 * no request field can name another account or role. On approval the runner's next
 * poll retrieves ONE existing short-lived role-bound handoff ticket, which the
 * runner exchanges itself for an ordinary HttpOnly cookie. The plaintext ticket is
 * never persisted, and the device codes are hash-only.
 *
 * FAIL CLOSED: an unknown/expired/revoked/denied/consumed request, a disabled
 * account, or a role/session-version change since approval answers a stable
 * refusal. Approval and ticket retrieval are single conditional UPDATEs.
 */
import { randomBytes } from 'node:crypto';

import { AppError } from '@/shared/utils.js';

import type { AccountService } from './accounts.js';
import {
  BROWSER_SESSION_REMEMBERED_TTL_MS,
  BROWSER_SESSION_STANDARD_TTL_MS,
  type BrowserSessionHandoff,
} from './browser-session-handoff.js';
import {
  sharedInstanceDeviceRequestsDb,
  type DeviceRequestRow,
  type DeviceRequestStore,
} from './browser-session-device-requests.store.js';
import {
  DEVICE_POLL_INTERVAL_MS,
  DEVICE_REQUEST_TTL_MS,
  deviceError,
  formatDeviceUserCode,
  generateDeviceUserCode,
  hashDeviceSecret,
  normalizeDeviceFrames,
  normalizeDeviceMutations,
  normalizeDeviceOrigin,
  normalizeDeviceSessionPath,
  normalizeDeviceUserCode,
  parseDeviceList,
  type DeviceRequestView,
  type DevicePollResult,
} from './browser-session-device-contract.js';
import type { Principal, Role } from './contract.js';
import { authorize } from './gate.js';

export type BrowserSessionDeviceFlow = ReturnType<typeof createBrowserSessionDeviceFlow>;

/** A fixed-window attempt limiter; instances live inside the service closure. */
function createAttemptLimiter(now: () => number, max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    allow(key: string): boolean {
      const at = now();
      const recent = (hits.get(key) ?? []).filter((time) => at - time < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(at);
      hits.set(key, recent);
      return true;
    },
  };
}

export function createBrowserSessionDeviceFlow(dependencies: {
  accounts: AccountService;
  handoff: BrowserSessionHandoff;
  requests?: DeviceRequestStore;
  now?: () => number;
  startLimit?: number;
  decisionLimit?: number;
}) {
  const requests = dependencies.requests ?? sharedInstanceDeviceRequestsDb;
  const now = dependencies.now ?? Date.now;
  const starts = createAttemptLimiter(now, dependencies.startLimit ?? 5, 60_000);
  const decisions = createAttemptLimiter(now, dependencies.decisionLimit ?? 20, 60_000);

  function requireAllowed(principal: unknown, operation: string): Principal {
    const decision = authorize(principal, { operation });
    if (!decision.allowed) {
      throw new AppError('Shared-instance device approval not allowed', {
        code: 'SHARED_INSTANCE_FORBIDDEN',
        statusCode: 403,
        details: { reason: decision.reason },
      });
    }
    return principal as Principal;
  }

  function requireDecisionAttempt(key: string): void {
    if (!decisions.allow(key)) throw deviceError('SHARED_INSTANCE_DEVICE_RATE_LIMITED', 429, 'Too many device attempts');
  }

  function view(row: DeviceRequestRow, role: Role): DeviceRequestView {
    return {
      status: row.status === 'denied' ? 'denied' : row.status === 'approved' ? 'approved' : 'pending',
      origin: row.origin,
      sessionPath: row.session_path,
      requestedMutations: parseDeviceList(row.requested_mutations),
      requestedFrames: parseDeviceList(row.requested_frames),
      readOnlyDefault: true,
      role,
      sessionLifetimes: {
        standardSeconds: BROWSER_SESSION_STANDARD_TTL_MS / 1000,
        rememberedSeconds: BROWSER_SESSION_REMEMBERED_TTL_MS / 1000,
      },
      remembered: row.remembered === 1,
      expiresAt: row.expires_at,
      expiresIn: Math.max(0, Math.ceil((row.expires_at - now()) / 1000)),
    };
  }

  function liveRow(userCode: unknown): DeviceRequestRow {
    const code = normalizeDeviceUserCode(userCode);
    const row = code === null ? undefined : requests.findByUserHash(hashDeviceSecret(code));
    if (row === undefined) throw deviceError('SHARED_INSTANCE_DEVICE_CODE_INVALID', 404, 'Unknown user code');
    if (row.revoked_at !== null) throw deviceError('SHARED_INSTANCE_DEVICE_EXPIRED', 410, 'Device request is no longer live');
    if (row.status === 'expired' || row.expires_at <= now()) {
      requests.expire(row.id);
      throw deviceError('SHARED_INSTANCE_DEVICE_EXPIRED', 410, 'Device request expired');
    }
    return row;
  }

  return {
    /** Starts a request for one exact origin/session and returns the codes ONCE. */
    start(input: { origin?: unknown; sessionPath?: unknown; requestedMutations?: unknown; requestedFrames?: unknown }, sourceKey: string) {
      if (!starts.allow(sourceKey)) throw deviceError('SHARED_INSTANCE_DEVICE_RATE_LIMITED', 429, 'Too many device requests');
      const origin = normalizeDeviceOrigin(input.origin);
      const sessionPath = normalizeDeviceSessionPath(input.sessionPath);
      const requestedMutations = normalizeDeviceMutations(input.requestedMutations);
      const requestedFrames = normalizeDeviceFrames(input.requestedFrames);
      const deviceCode = randomBytes(32).toString('base64url');
      const userCode = generateDeviceUserCode();
      const createdAt = now();
      const expiresAt = createdAt + DEVICE_REQUEST_TTL_MS;
      requests.insert({
        deviceCodeHash: hashDeviceSecret(deviceCode),
        userCodeHash: hashDeviceSecret(userCode),
        origin,
        sessionPath,
        requestedMutations,
        requestedFrames,
        intervalMs: DEVICE_POLL_INTERVAL_MS,
        expiresAt,
        createdAt,
      });
      return {
        deviceCode,
        userCode: formatDeviceUserCode(userCode),
        verificationUri: `${origin}/device?user-code=${formatDeviceUserCode(userCode)}`,
        expiresIn: Math.ceil(DEVICE_REQUEST_TTL_MS / 1000),
        interval: Math.ceil(DEVICE_POLL_INTERVAL_MS / 1000),
      };
    },

    /** The authorization page's read: exactly the origin/session/policy + this principal. */
    lookup(principalValue: unknown, userCode: unknown, sourceKey: string): DeviceRequestView {
      const principal = requireAllowed(principalValue, 'browserSession.device-read');
      requireDecisionAttempt(sourceKey);
      const row = liveRow(userCode);
      if (row.status === 'approved' && String(row.approved_by) !== principal.userId) {
        throw deviceError('SHARED_INSTANCE_DEVICE_WRONG_USER', 403, 'Another account already decided this request');
      }
      if (row.status === 'denied') throw deviceError('SHARED_INSTANCE_DEVICE_ALREADY_DECIDED', 409, 'Device request was denied');
      return view(row, row.role === null ? principal.role : (row.role as Role));
    },

    /** Explicit approve or deny; the identity/role come ONLY from the live principal. */
    decide(
      principalValue: unknown,
      input: { userCode?: unknown; decision?: unknown; remember?: unknown },
      sourceKey: string,
    ): DeviceRequestView {
      const principal = requireAllowed(principalValue, 'browserSession.device-decide');
      requireDecisionAttempt(sourceKey);
      if (input.decision !== 'approve' && input.decision !== 'deny') {
        throw deviceError('SHARED_INSTANCE_DEVICE_DECISION_INVALID', 400, 'decision must be approve or deny');
      }
      if (input.remember !== undefined && typeof input.remember !== 'boolean') {
        throw deviceError('SHARED_INSTANCE_DEVICE_DECISION_INVALID', 400, 'remember must be a boolean');
      }
      const row = liveRow(input.userCode);
      if (row.status === 'approved' && String(row.approved_by) !== principal.userId) {
        throw deviceError('SHARED_INSTANCE_DEVICE_WRONG_USER', 403, 'Another account already decided this request');
      }
      const account = dependencies.accounts.getAccount(Number(principal.userId));
      if (account === null || account.status !== 'active') throw deviceError('SHARED_INSTANCE_UNAUTHENTICATED', 401, 'No active account');
      const approved = input.decision === 'approve';
      // The consent is recorded now, on the server-side decision, together with the
      // identity facts; the unauthenticated poll only reuses it.
      const remembered = approved && input.remember === true ? 1 : 0;
      const changed = requests.decide(row.id, {
        status: approved ? 'approved' : 'denied',
        approvedBy: approved ? account.id : null,
        role: approved ? account.role : null,
        sessionVersion: approved ? account.sessionVersion : null,
        remembered,
        decidedAt: now(),
      }, now());
      if (!changed) {
        const current = requests.findById(row.id);
        if (current?.approved_by != null && current.approved_by !== account.id) {
          throw deviceError('SHARED_INSTANCE_DEVICE_WRONG_USER', 403, 'Another account already decided this request');
        }
        throw deviceError('SHARED_INSTANCE_DEVICE_ALREADY_DECIDED', 409, 'Device request is no longer pending');
      }
      return view({ ...row, status: approved ? 'approved' : 'denied', role: approved ? account.role : null, remembered }, account.role);
    },

    /** The runner's poll: pending/slow_down until exactly one approved ticket. */
    poll(deviceCode: unknown): DevicePollResult {
      if (typeof deviceCode !== 'string' || deviceCode.length < 16) return { status: 'invalid_grant' };
      const row = requests.findByDeviceHash(hashDeviceSecret(deviceCode));
      if (row === undefined) return { status: 'invalid_grant' };
      if (row.revoked_at !== null || row.status === 'denied') return { status: 'access_denied' };
      // One retrieval only: a consumed request never answers a second ticket, even
      // when the poll arrives inside the interval.
      if (row.consumed_at !== null) return { status: 'access_denied' };
      if (row.status === 'expired' || row.expires_at <= now()) {
        requests.expire(row.id);
        return { status: 'expired_token' };
      }
      const at = now();
      if (row.last_polled_at !== null && at - row.last_polled_at < row.interval_ms) {
        const intervalMs = row.interval_ms + 5_000 <= 60_000 ? row.interval_ms + 5_000 : 60_000;
        requests.recordPoll(row.id, at, intervalMs);
        return { status: 'slow_down', intervalMs };
      }
      requests.recordPoll(row.id, at, row.interval_ms);
      if (row.status === 'pending') return { status: 'pending', intervalMs: row.interval_ms };
      const account = row.approved_by === null ? null : dependencies.accounts.getAccount(row.approved_by);
      if (account === null || account.status !== 'active') return { status: 'access_denied' };
      if (account.role !== row.role || account.sessionVersion !== row.session_version) return { status: 'access_denied' };
      if (!requests.consume(row.id, at)) return { status: 'access_denied' };
      const issued = dependencies.handoff.issue(
        { userId: String(account.id), role: account.role, authMethod: 'session' },
        { lifetime: row.remembered === 1 ? 'remembered' : 'standard' },
      );
      return { status: 'approved', ticket: issued.ticket, role: issued.role, expiresAt: issued.expiresAt };
    },

    /** The runner can cancel a request it no longer needs; true when it changed one. */
    revoke(deviceCode: unknown): boolean {
      if (typeof deviceCode !== 'string' || deviceCode.length < 16) return false;
      const row = requests.findByDeviceHash(hashDeviceSecret(deviceCode));
      return row === undefined ? false : requests.revoke(row.id, now());
    },

    /** Test/audit seam: the live row for a device code, never exposed by a route. */
    inspect(deviceCode: string): DeviceRequestRow | null {
      return requests.findByDeviceHash(hashDeviceSecret(deviceCode)) ?? null;
    },
  };
}
