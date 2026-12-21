/**
 * Shared-instance startup preflight (ADR-008 §4).
 *
 * A multi-user instance has no public "first account becomes Owner" route — the
 * account is created out of band with `scripts/shared-instance/provision-accounts.mjs`
 * — so an instance that reaches `listen` without a readable `users` table and at
 * least one `role='owner' AND status='active'` row would accept logins it can never
 * grant anyone the right to administer. This module is the fail-closed check the
 * production boot path runs after migrations and before the port binds.
 *
 * It is deliberately NOT part of `createSharedInstanceServices()`: the shipped
 * shared-instance criteria mount the REST surface before seeding accounts with a
 * synthetic bootstrap principal, so a factory-level check would refuse the very
 * fixtures those tests use. The boot path is the only caller that must be closed.
 *
 * Two halves, so each can be driven without a database:
 *   · `evaluateOwnerPreflight` is the pure decision over already-read rows;
 *   · `runOwnerPreflight` is the adapter over the shipped SQLite connection, which
 *     turns a missing table / unreadable file into the same not-ok result rather
 *     than throwing past the boot path.
 */
import fs from 'node:fs';

import { getConnection, getDatabasePath } from '@/modules/database/index.js';

import { isSharedInstanceEnabled } from './mode.js';

/** One row as the preflight reads it: only the two columns the decision needs. */
export type OwnerPreflightRow = {
  readonly role: unknown;
  readonly status: unknown;
};

/** Why the preflight refused to let the shared instance serve. */
export type OwnerPreflightFailureReason = 'database-unreadable' | 'no-active-owner';

/** The operator's out-of-band remedy, named in the startup error. */
export const PROVISION_ACCOUNTS_SCRIPT = 'scripts/shared-instance/provision-accounts.mjs';

/**
 * The exact command an operator runs to satisfy the preflight. The password and
 * username are placeholders: the real values are the operator's, and nothing here
 * may guess or print a credential.
 */
export function provisionOwnerCommand(databasePath: string = '<DATABASE_PATH>'): string {
  return (
    `node ${PROVISION_ACCOUNTS_SCRIPT} --database ${databasePath} `
    + '--password \'<initial-password>\' --account owner:<username>'
  );
}

export type OwnerPreflightResult =
  | {
      readonly ok: true;
      readonly activeOwners: number;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly reason: OwnerPreflightFailureReason;
      readonly activeOwners: number;
      /** The full operator-facing text, including the provisioning command. */
      readonly message: string;
    };

/** The one message every refusal carries, so the remedy cannot drift between arms. */
function refusalMessage(
  reason: OwnerPreflightFailureReason,
  cause: string,
  activeOwners: number,
  databasePath: string,
): string {
  const lead =
    reason === 'database-unreadable'
      ? `Shared-instance startup preflight failed: the users table could not be read (${cause}).`
      : `Shared-instance startup preflight failed: the database has no active Owner account (${activeOwners} found).`;
  return (
    `${lead}\n`
    + 'A multi-user instance cannot start without an active Owner: there is no public bootstrap route,\n'
    + 'and this process will not bind its port. Provision the account out of band, then start again:\n'
    + `  ${provisionOwnerCommand(databasePath)}\n`
    + 'A single-user install that does not want multi-user mode can start with SHARED_INSTANCE=0.'
  );
}

/**
 * The pure decision: at least one active Owner passes, everything else refuses.
 *
 * More than one active Owner is allowed (ADR-008 says "at least one"); an empty
 * table, only Writers/Readers, and a disabled Owner all refuse. The database path
 * is only carried into the remedy text, so the decision reads no ambient state.
 */
export function evaluateOwnerPreflight(
  rows: ReadonlyArray<OwnerPreflightRow>,
  databasePath: string = '<DATABASE_PATH>',
): OwnerPreflightResult {
  const activeOwners = rows.filter((row) => row.role === 'owner' && row.status === 'active').length;
  if (activeOwners >= 1) {
    return {
      ok: true,
      activeOwners,
      message: `Shared-instance startup preflight passed: ${activeOwners} active Owner account(s).`,
    };
  }
  return {
    ok: false,
    reason: 'no-active-owner',
    activeOwners,
    message: refusalMessage('no-active-owner', '', activeOwners, databasePath),
  };
}

/** The persistence seam the adapter reads through; injected so a test can simulate a missing table. */
export type OwnerPreflightStore = {
  listUserRoleStatus(): ReadonlyArray<OwnerPreflightRow>;
};

/** Runs the pure decision over an injected store; an unreadable store is a refusal, never a throw. */
export function runOwnerPreflight(
  store: OwnerPreflightStore,
  databasePath: string = '<DATABASE_PATH>',
): OwnerPreflightResult {
  let rows: ReadonlyArray<OwnerPreflightRow>;
  try {
    rows = store.listUserRoleStatus();
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: 'database-unreadable',
      activeOwners: 0,
      message: refusalMessage('database-unreadable', cause, 0, databasePath),
    };
  }
  return evaluateOwnerPreflight(rows, databasePath);
}

/**
 * The shipped store: the `users` table on the process's one SQLite connection.
 *
 * `role`/`status` are selected directly (not through the account service) because
 * the preflight must be able to say "unreadable" for a table that predates the
 * migration, which the service's row projection would turn into a thrown error
 * indistinguishable from a programming fault.
 */
export function createShippedOwnerPreflightStore(): OwnerPreflightStore {
  return {
    listUserRoleStatus() {
      return getConnection().prepare('SELECT role, status FROM users').all() as ReadonlyArray<OwnerPreflightRow>;
    },
  };
}

/** The production adapter: the shipped store through the pure decision. */
export function runSharedInstanceOwnerPreflight(): OwnerPreflightResult {
  return runOwnerPreflight(createShippedOwnerPreflightStore(), getDatabasePath());
}

/**
 * The production BOOT gate: a no-op in single-user mode, and a fail-closed exit 1
 * (before `server.listen`) when a shared instance has no active Owner.
 *
 * `writeSync`, not `console.error`: the process is about to exit and the operator
 * must see the whole remedy rather than a buffer that may never flush.
 */
export function enforceSharedInstanceOwnerPreflight(): void {
  if (!isSharedInstanceEnabled()) return;
  const result = runSharedInstanceOwnerPreflight();
  if (result.ok) return;
  fs.writeSync(2, `[ERROR] ${result.message}\n`);
  process.exit(1);
}
