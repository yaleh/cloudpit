/**
 * The shared-instance approval/operation ledger's table DDL (GOAL-067 / MU-09).
 *
 * Kept beside `schema.ts` rather than inside it so the schema module's line
 * budget is unchanged; `migrations.ts` executes this constant on every startup.
 *
 * Every approval decision (REST, WebSocket `chat.permission-response`, MCP
 * `approval_answer`) and every account-management action lands here as one
 * APPEND-ONLY row: actor, role, capability, target, decision, result and the
 * idempotency key that made a repeated submission collapse onto the first.
 *
 * APPEND-ONLY IS ENFORCED BY THE DATABASE, not by convention: `BEFORE UPDATE`
 * and `BEFORE DELETE` triggers `RAISE(ABORT)`, so a caller cannot rewrite or
 * erase history even with a raw connection. `idempotency_key` is UNIQUE, which
 * is what makes two concurrent submissions apply exactly once — the second
 * `INSERT` is ignored and reads the first row back.
 *
 * The row deliberately stores NO request payload: the target is the approval
 * request id (or an account id), never the tool input / message / answers a
 * decision may have carried, so an export cannot leak a secret.
 * `CREATE TABLE IF NOT EXISTS` / `CREATE TRIGGER IF NOT EXISTS` make a second
 * startup a no-op over an existing install.
 */
export const SHARED_INSTANCE_APPROVAL_LEDGER_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shared_instance_approval_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor_user_id TEXT,
  actor_role TEXT,
  capability TEXT,
  surface TEXT NOT NULL,
  operation TEXT NOT NULL,
  target TEXT NOT NULL,
  decision TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT,
  idempotency_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_shared_instance_approval_ledger_actor
  ON shared_instance_approval_ledger(actor_user_id);
CREATE INDEX IF NOT EXISTS idx_shared_instance_approval_ledger_target
  ON shared_instance_approval_ledger(target);
CREATE INDEX IF NOT EXISTS idx_shared_instance_approval_ledger_at
  ON shared_instance_approval_ledger(at);
CREATE TRIGGER IF NOT EXISTS shared_instance_approval_ledger_no_update
BEFORE UPDATE ON shared_instance_approval_ledger
BEGIN
  SELECT RAISE(ABORT, 'shared-instance approval ledger is append-only: UPDATE is refused');
END;
CREATE TRIGGER IF NOT EXISTS shared_instance_approval_ledger_no_delete
BEFORE DELETE ON shared_instance_approval_ledger
BEGIN
  SELECT RAISE(ABORT, 'shared-instance approval ledger is append-only: DELETE is refused');
END;
`;
