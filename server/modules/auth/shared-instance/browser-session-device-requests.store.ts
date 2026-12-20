/**
 * Persistence for server-mediated device-authorization requests
 * (gap-shared-instance-mcp-device-flow).
 *
 * A row never holds a plaintext device code or user code: the runner's code and
 * the human-entered code each travel once and only their SHA-256 digests are
 * stored. The origin/session path are the exact target the runner asked for, and
 * `requested_mutations`/`requested_frames` are the declared opt-ins (empty is the
 * read-only default) the approving page displays.
 *
 * `decide`, `consume` and `revoke` are single conditional UPDATEs, so the database
 * decides first-approval / single-retrieval / cancellation exactly once even when
 * two requests race; the caller only believes a `true` answer. TTL, account
 * re-read and ticket minting belong to `browser-session-device-flow.ts`.
 */

import { getConnection } from '@/modules/database/index.js';

/** Lifecycle of one device request. `expired` is written when a poll observes it. */
export type DeviceRequestStatus = 'pending' | 'approved' | 'denied' | 'expired';

/** A stored request exactly as it comes back from SQLite (snake_case columns). */
export type DeviceRequestRow = {
  id: number;
  device_code_hash: string;
  user_code_hash: string;
  origin: string;
  session_path: string;
  requested_mutations: string;
  requested_frames: string;
  status: DeviceRequestStatus;
  interval_ms: number;
  remembered: number;
  expires_at: number;
  created_at: number;
  last_polled_at: number | null;
  poll_count: number;
  approved_by: number | null;
  role: string | null;
  session_version: number | null;
  decided_at: number | null;
  consumed_at: number | null;
  revoked_at: number | null;
};

export type InsertDeviceRequestInput = {
  deviceCodeHash: string;
  userCodeHash: string;
  origin: string;
  sessionPath: string;
  requestedMutations: readonly string[];
  requestedFrames: readonly string[];
  intervalMs: number;
  expiresAt: number;
  createdAt: number;
};

export type DecideDeviceRequestInput = {
  status: 'approved' | 'denied';
  approvedBy: number | null;
  role: string | null;
  sessionVersion: number | null;
  /** The approving user's explicit "remember this browser" consent (0 or 1). */
  remembered: number;
  decidedAt: number;
};

/** The port the device-flow service resolves, decides and consumes requests through. */
export type DeviceRequestStore = {
  insert(input: InsertDeviceRequestInput): number;
  findById(id: number): DeviceRequestRow | undefined;
  findByDeviceHash(deviceCodeHash: string): DeviceRequestRow | undefined;
  findByUserHash(userCodeHash: string): DeviceRequestRow | undefined;
  /** Records one poll and the current interval; true when the row still exists. */
  recordPoll(id: number, polledAt: number, intervalMs: number): boolean;
  /** Approves or denies a still-pending, unexpired, unrevoked request; true only once. */
  decide(id: number, input: DecideDeviceRequestInput, now: number): boolean;
  /** Marks an expired still-pending request; true only for the winning call. */
  expire(id: number): boolean;
  /** Marks an approved request's ticket retrieved; true only for the winning call. */
  consume(id: number, consumedAt: number): boolean;
  /** Cancels a request that has not been consumed; true when this call changed it. */
  revoke(id: number, revokedAt: number): boolean;
};

const COLUMNS = 'id, device_code_hash, user_code_hash, origin, session_path, requested_mutations, '
  + 'requested_frames, status, interval_ms, remembered, expires_at, created_at, last_polled_at, poll_count, '
  + 'approved_by, role, session_version, decided_at, consumed_at, revoked_at';

export const sharedInstanceDeviceRequestsDb: DeviceRequestStore = {
  insert(input: InsertDeviceRequestInput): number {
    const result = getConnection()
      .prepare(
        `INSERT INTO shared_instance_browser_session_device_requests
           (device_code_hash, user_code_hash, origin, session_path, requested_mutations, requested_frames,
            interval_ms, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.deviceCodeHash,
        input.userCodeHash,
        input.origin,
        input.sessionPath,
        JSON.stringify(input.requestedMutations),
        JSON.stringify(input.requestedFrames),
        input.intervalMs,
        input.expiresAt,
        input.createdAt,
      );
    return Number(result.lastInsertRowid);
  },

  findById(id: number): DeviceRequestRow | undefined {
    return getConnection()
      .prepare(`SELECT ${COLUMNS} FROM shared_instance_browser_session_device_requests WHERE id = ?`)
      .get(id) as DeviceRequestRow | undefined;
  },

  findByDeviceHash(deviceCodeHash: string): DeviceRequestRow | undefined {
    return getConnection()
      .prepare(`SELECT ${COLUMNS} FROM shared_instance_browser_session_device_requests WHERE device_code_hash = ?`)
      .get(deviceCodeHash) as DeviceRequestRow | undefined;
  },

  findByUserHash(userCodeHash: string): DeviceRequestRow | undefined {
    return getConnection()
      .prepare(`SELECT ${COLUMNS} FROM shared_instance_browser_session_device_requests WHERE user_code_hash = ?`)
      .get(userCodeHash) as DeviceRequestRow | undefined;
  },

  recordPoll(id: number, polledAt: number, intervalMs: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_device_requests
            SET last_polled_at = ?, poll_count = poll_count + 1, interval_ms = ?
          WHERE id = ?`,
      )
      .run(polledAt, intervalMs, id);
    return result.changes > 0;
  },

  decide(id: number, input: DecideDeviceRequestInput, now: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_device_requests
            SET status = ?, approved_by = ?, role = ?, session_version = ?, remembered = ?, decided_at = ?
          WHERE id = ? AND status = 'pending' AND consumed_at IS NULL
            AND revoked_at IS NULL AND expires_at > ?`,
      )
      .run(input.status, input.approvedBy, input.role, input.sessionVersion, input.remembered, input.decidedAt, id, now);
    return result.changes > 0;
  },

  expire(id: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_device_requests
            SET status = 'expired'
          WHERE id = ? AND status = 'pending' AND consumed_at IS NULL AND revoked_at IS NULL`,
      )
      .run(id);
    return result.changes > 0;
  },

  consume(id: number, consumedAt: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_device_requests
            SET consumed_at = ?
          WHERE id = ? AND status = 'approved' AND consumed_at IS NULL AND revoked_at IS NULL`,
      )
      .run(consumedAt, id);
    return result.changes > 0;
  },

  revoke(id: number, revokedAt: number): boolean {
    const result = getConnection()
      .prepare(
        `UPDATE shared_instance_browser_session_device_requests
            SET revoked_at = ?
          WHERE id = ? AND consumed_at IS NULL AND revoked_at IS NULL`,
      )
      .run(revokedAt, id);
    return result.changes > 0;
  },
};
