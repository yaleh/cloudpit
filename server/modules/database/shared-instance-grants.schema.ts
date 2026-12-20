/**
 * The browser-session handoff grant table
 * (gap-shared-instance-headless-browser-session).
 *
 * A grant lets a user authorize an isolated headless MCP browser as their own
 * current account without copying a long-lived cookie/JWT into that profile. Only
 * the SHA-256 hash of the one-time ticket is stored, so a database read cannot
 * replay it. `role` and `session_version` are the account facts at issue time: an
 * exchange is refused when the live account no longer matches them, so a role
 * change, password change or revocation invalidates an unused grant. Timestamps
 * are integer epoch milliseconds written from the service's injected clock.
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
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    consumed_at INTEGER,
    revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_shared_instance_browser_grants_user
  ON shared_instance_browser_session_grants(user_id);
`;
