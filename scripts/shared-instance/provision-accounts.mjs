#!/usr/bin/env node
/**
 * shared-instance account provisioning (GOAL-067 / MU-12).
 *
 * Shared-instance mode (`SHARED_INSTANCE=1`) authenticates local accounts from the
 * SAME `users` table the single-user install migrates: `password_hash` is scrypt and
 * `role`/`status`/`session_version` were added by MU-03's idempotent migration. A
 * fresh install therefore has nobody who can log in — there is no HTTP bootstrap
 * route, because a public "first account is Owner" route in shared mode would let
 * anyone claim the role on an exposed host.
 *
 * This script is the operator's out-of-band provisioning step. It drives the SHIPPED
 * account service (`modules/auth/shared-instance/accounts.ts`) over the SHIPPED
 * database module, so hashing, validation and the scrypt format are the production
 * ones rather than a second implementation. It is idempotent per username: an
 * existing account is reported `exists` and left untouched (there is deliberately no
 * password-update verb here).
 *
 * The multi-user startup preflight (`modules/auth/shared-instance/preflight.ts`) names
 * this exact command in its fail-closed error: an instance with no active Owner never
 * binds its port, and this script is how the operator gives it one.
 *
 * Usage:
 *   node scripts/shared-instance/provision-accounts.mjs \
 *     --database <auth.db> --password <password> \
 *     --account owner:alice [--account writer:bob] [--account reader:carol]
 *
 *   --database <path>     SQLite auth database (same value the server gets as
 *                         DATABASE_PATH). Required.
 *   --password <value>    Password for every account created by this invocation.
 *                         Required. Hashed before it reaches storage; never printed.
 *   --account role:name   Repeatable. role ∈ {owner, writer, reader}.
 *
 * Exit codes: 0 = every requested account exists (created or already present);
 * 1 = a write/validation failure; 2 = usage error.
 *
 * The last stdout line is `__PROVISION__<json>` so callers (the MU-12 browser
 * criterion) can read the account ids without parsing module boot logs.
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { register } from 'tsx/esm/api';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/**
 * Loads a SHIPPED TypeScript module by absolute file URL, after the tsx register below.
 * @param {string} relative
 */
const load = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href);

/**
 * Prints the usage line and exits.
 * @param {string} [message]
 * @returns {never}
 */
function usage(message) {
  if (message) process.stderr.write(`provision-accounts: ${message}\n`);
  process.stderr.write(
    'usage: node scripts/shared-instance/provision-accounts.mjs --database <path> --password <value> '
    + '--account <owner|writer|reader>:<username> [--account ...]\n',
  );
  process.exit(2);
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {string | null} */
  let database = null;
  /** @type {string | null} */
  let password = null;
  /** @type {Array<{ role: string, username: string }>} */
  const accounts = [];
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--database' || flag === '--password' || flag === '--account') {
      if (typeof value !== 'string' || value.length === 0) usage(`${flag} needs a value`);
      index += 1;
      if (flag === '--database') database = value;
      else if (flag === '--password') password = value;
      else {
        const separator = value.indexOf(':');
        if (separator <= 0 || separator === value.length - 1) usage(`--account must be role:username, got "${value}"`);
        accounts.push({ role: value.slice(0, separator), username: value.slice(separator + 1) });
      }
      continue;
    }
    usage(`unknown argument "${flag}"`);
  }
  if (database === null) usage('--database is required');
  if (password === null) usage('--password is required');
  if (accounts.length === 0) usage('at least one --account is required');
  return { database, password, accounts };
}

const options = parseArgs(process.argv.slice(2));
process.env.DATABASE_PATH = options.database;

register({ tsconfig: path.join(ROOT, 'server/tsconfig.json') });

const { closeConnection, initializeDatabase, userDb } = await load('server/modules/database/index.js');
const { createAccountService } = await load('server/modules/auth/shared-instance/accounts.js');
const { ROLES } = await load('server/modules/auth/shared-instance/contract.js');

for (const { role } of options.accounts) {
  if (!ROLES.includes(role)) usage(`role must be one of ${ROLES.join(', ')}; got "${role}"`);
}

await initializeDatabase();

// The provisioning principal is not a stored account: it only carries the Owner role
// the production account service validates before a write, which is the same shape
// the MU-03/MU-04 criteria provision with. Nothing is minted from it beyond accounts.
const PROVISIONER = { userId: 'provisioner', role: 'owner', authMethod: 'session' };
const accounts = createAccountService({ accounts: userDb });
/** @type {Array<{ username: string, role: string, id: number, status: string }>} */
const summary = [];

try {
  for (const { role, username } of options.accounts) {
    const existing = userDb.findAccountByUsername(username);
    if (existing !== undefined) {
      summary.push({ username, role: existing.role, id: existing.id, status: 'exists' });
      continue;
    }
    const created = await accounts.createAccount(PROVISIONER, {
      username,
      password: options.password,
      role,
    });
    summary.push({ username, role: created.role, id: created.id, status: 'created' });
  }
} catch (error) {
  process.stderr.write(`provision-accounts: ${error instanceof Error ? error.message : String(error)}\n`);
  closeConnection();
  process.exit(1);
}

process.stdout.write(
  `__PROVISION__${JSON.stringify({ database: options.database, accounts: summary })}\n`,
);
closeConnection();
