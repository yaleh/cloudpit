/**
 * The browser-session handoff and device-authorization tables
 * (gap-shared-instance-headless-browser-session, gap-shared-instance-mcp-device-flow).
 *
 * A grant lets a user authorize an isolated headless MCP browser as their own
 * current account without copying a long-lived cookie/JWT into that profile. Only
 * the SHA-256 hash of the one-time ticket is stored, so a database read cannot
 * replay it. `role` and `session_version` are the account facts at issue time: an
 * exchange is refused when the live account no longer matches them, so a role
 * change, password change or revocation invalidates an unused grant. Timestamps
 * are integer epoch milliseconds written from the service's injected clock.
 *
 * The device-request table is the server-mediated transport that replaces the
 * loopback ticket intake: it keeps only hashes of the high-entropy device code and
 * the short human user code, the exact origin/session the runner asked for, the
 * declared (read-only default) request policy, and the approval facts bound from
 * the approving principal. `consumed_at` makes the approved grant ticket
 * single-retrieval; `approved_by`/`role`/`session_version` let the token endpoint
 * re-read the live account before it mints.
 *
 * `session_ttl_ms` on a grant is the lifetime the approving principal chose for
 * the ordinary cookie the exchange mints — 900000 (fifteen minutes) by default, or
 * 604800000 (seven days) when the user explicitly ticked "remember this browser".
 * `remembered` on a device request is that consent, recorded at decision time so
 * the unauthenticated poll can only reuse it, never choose it.
 *
 * This DDL lives here, not in `schema.ts`, because that file is a grandfathered
 * line-budget file whose pinned total may only fall.
 */
export const SHARED_INSTANCE_BROWSER_SESSION_GRANTS_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shared_instance_browser_session_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,
    session_version INTEGER NOT NULL,
    session_ttl_ms INTEGER NOT NULL DEFAULT 900000,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    consumed_at INTEGER,
    revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shared_instance_browser_grants_user
  ON shared_instance_browser_session_grants(user_id);
CREATE TABLE IF NOT EXISTS shared_instance_browser_session_device_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_code_hash TEXT NOT NULL UNIQUE,
    user_code_hash TEXT NOT NULL UNIQUE,
    origin TEXT NOT NULL,
    session_path TEXT NOT NULL,
    requested_mutations TEXT NOT NULL DEFAULT '[]',
    requested_frames TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending',
    interval_ms INTEGER NOT NULL,
    remembered INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_polled_at INTEGER,
    poll_count INTEGER NOT NULL DEFAULT 0,
    approved_by INTEGER,
    role TEXT,
    session_version INTEGER,
    decided_at INTEGER,
    consumed_at INTEGER,
    revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shared_instance_browser_device_status
  ON shared_instance_browser_session_device_requests(status, expires_at);
`;
