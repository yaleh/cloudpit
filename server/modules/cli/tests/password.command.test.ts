/**
 * AC (PW-04): `cloudpit passwd` over a real temp database.
 *
 * The command is driven with the SHIPPED shared-instance services (PW-02) —
 * account service, credential service, password-change use case, session and
 * token services — while passwords arrive through injected secret readers. The
 * criterion pins:
 *
 *   · self change verifies the current password, writes once, and lets the new
 *     password log in while the old one stops;
 *   · a wrong current password exits 1 and writes NEITHER column;
 *   · `--reset` needs no current password, bumps `session_version`, kills the
 *     target's outstanding cookie session, and keeps an explicit bearer token;
 *   · a non-Owner principal is refused by the gate on the reset path;
 *   · `--password` on argv is refused, `--password-stdin` only pairs with
 *     `--reset`, and no secret ever reaches the output streams;
 *   · interactive input is not echoed and raw mode is restored.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, type Writable } from 'node:stream';
import test, { after } from 'node:test';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'cli-password-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');

const {
  accessTokensDb,
  closeConnection,
  getConnection,
  initializeDatabase,
  userDb,
} = await import('@/modules/database/index.js');
await initializeDatabase();

const {
  createAccountCredentials,
  createAccountService,
  createPasswordChangeService,
  createSessionService,
  createTokenService,
} = await import('@/modules/auth/index.js');
const { createPasswordCommand } = await import('../password.command.js');
const { createSecretReader, createStdinSecretReader } = await import('../password-prompt.js');

const SECRET = 'pw-04-criterion-secret';
const OWNER = { userId: 'bootstrap-owner', role: 'owner' as const, authMethod: 'session' as const };

const accountService = createAccountService({ accounts: userDb });
const sessionService = createSessionService({ accounts: accountService, secret: SECRET });
const tokenService = createTokenService({ tokens: accessTokensDb, accounts: accountService });
const credentials = createAccountCredentials({ accounts: accountService, store: userDb });
const passwordChange = createPasswordChangeService({ credentials, sessions: sessionService, accounts: accountService });

const services = {
  credentials,
  passwordChange,
  findUserIdByUsername: (username: string) => userDb.findAccountByUsername(username)?.id ?? null,
  listActiveUsernames: () => userDb
    .listAccounts()
    .filter((account) => account.status === 'active')
    .map((account) => account.username),
};

after(async () => {
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

function row(username: string): { password_hash: string; session_version: number } {
  return getConnection()
    .prepare('SELECT password_hash, session_version FROM users WHERE username = ?')
    .get(username) as { password_hash: string; session_version: number };
}

function createHarness(options: {
  secrets?: string[];
  stdin?: string;
  principal?: { userId: string; role: 'reader' | 'writer' | 'owner'; authMethod: 'session' };
} = {}) {
  const logMessages: string[] = [];
  const errorMessages: string[] = [];
  const prompts: string[] = [];
  const secrets = [...(options.secrets ?? [])];
  let databasePath: string | null | undefined;
  const command = createPasswordCommand({
    output: {
      log: (message = '') => logMessages.push(message),
      error: (message = '') => errorMessages.push(message),
    },
    createServices: async (resolvedDatabasePath) => {
      databasePath = resolvedDatabasePath;
      return services;
    },
    readSecret: async (prompt) => {
      prompts.push(prompt);
      return secrets.shift() ?? '';
    },
    readSecretFromStdin: async () => options.stdin ?? '',
    ...(options.principal ? { servicePrincipal: options.principal } : {}),
  });
  return {
    command,
    logMessages,
    errorMessages,
    prompts,
    getDatabasePath: () => databasePath,
    renderedOutput: () => [...logMessages, ...errorMessages].join('\n'),
  };
}

test('setup: the criterion accounts exist', async () => {
  await accountService.createAccount(OWNER, { username: 'selfuser', password: 'initial-pass', role: 'reader' });
  await accountService.createAccount(OWNER, { username: 'wrongcurrent', password: 'initial-wrong', role: 'reader' });
  await accountService.createAccount(OWNER, { username: 'resetuser', password: 'initial-reset', role: 'writer' });
  await accountService.createAccount(OWNER, { username: 'gateuser', password: 'initial-gate', role: 'reader' });
  await accountService.createAccount(OWNER, { username: 'stdinuser', password: 'initial-stdin', role: 'reader' });
  assert.equal(accountService.listAccounts(OWNER).length >= 5, true);
});

test('self-service change: prompt current + new, exit 0, new logs in and old does not', async () => {
  const before = row('selfuser');
  const harness = createHarness({ secrets: ['initial-pass', 'self-new-pass', 'self-new-pass'] });

  const exitCode = await harness.command.execute(['selfuser']);

  assert.equal(exitCode, 0);
  const afterRow = row('selfuser');
  assert.notEqual(afterRow.password_hash, before.password_hash, 'the stored hash must change');
  assert.equal(afterRow.session_version, before.session_version + 1, 'the atomic write bumps once');
  assert.equal(await accountService.authenticate('selfuser', 'self-new-pass') !== null, true);
  assert.equal(await accountService.authenticate('selfuser', 'initial-pass'), null);
  assert.doesNotMatch(harness.renderedOutput(), /self-new-pass|initial-pass/, 'no plaintext password in output');
  assert.deepEqual(harness.prompts, ['Current password: ', 'New password: ', 'Confirm new password: ']);
  console.log('[PW-04] self-change reading:', JSON.stringify({
    exitCode,
    oldHashPrefix: before.password_hash.slice(0, 12),
    newHashPrefix: afterRow.password_hash.slice(0, 12),
    sessionVersion: `${before.session_version}->${afterRow.session_version}`,
    newPasswordLogin: true,
    oldPasswordLogin: false,
  }));
});

test('a wrong current password exits 1 and writes nothing', async () => {
  const before = row('wrongcurrent');
  const harness = createHarness({ secrets: ['not-the-password', 'wrong-new-pass', 'wrong-new-pass'] });

  const exitCode = await harness.command.execute(['wrongcurrent']);

  assert.equal(exitCode, 1);
  assert.deepEqual(row('wrongcurrent'), before, 'a failed change must not touch the row');
  assert.match(harness.errorMessages.join('\n'), /Current password is incorrect/);
  assert.doesNotMatch(harness.renderedOutput(), /not-the-password|wrong-new-pass/);
});

test('Owner-style reset needs no current password, bumps session_version, kills the cookie, keeps the token', async () => {
  const userId = userDb.findAccountByUsername('resetuser')!.id;
  const before = row('resetuser');

  const issuedSession = sessionService.issue(accountService.getAccount(userId)!, { secure: false });
  const rawCookie = issuedSession.cookie.split(';')[0].split('=')[1];
  assert.notEqual(sessionService.resolve(rawCookie), null, 'precondition: the old cookie resolves');

  const issuedToken = tokenService.issueToken(OWNER, { userId, kind: 'cli' });
  assert.notEqual(tokenService.resolve(issuedToken.token), null, 'precondition: the CLI token resolves');

  const harness = createHarness({ secrets: ['reset-new-pass', 'reset-new-pass'] });
  const exitCode = await harness.command.execute(['--user', 'resetuser', '--reset']);

  assert.equal(exitCode, 0);
  const afterRow = row('resetuser');
  assert.ok(afterRow.session_version > before.session_version, 'session_version must advance');
  assert.equal(sessionService.resolve(rawCookie), null, 'the target cookie is refused on next use');
  assert.notEqual(tokenService.resolve(issuedToken.token), null, 'explicit tokens are not auto-revoked');
  assert.equal(await accountService.authenticate('resetuser', 'reset-new-pass') !== null, true);
  assert.equal(await accountService.authenticate('resetuser', 'initial-reset'), null);
  assert.doesNotMatch(harness.renderedOutput(), /reset-new-pass/);
  console.log('[PW-04] reset reading:', JSON.stringify({
    exitCode,
    sessionVersion: `${before.session_version}->${afterRow.session_version}`,
    oldCookie: sessionService.resolve(rawCookie) === null ? 'refused' : 'accepted',
    tokenStillResolves: tokenService.resolve(issuedToken.token) !== null,
    newPasswordLogin: true,
  }));
});

test('a non-Owner principal is refused by the gate on the reset path', async () => {
  const before = row('gateuser');
  const harness = createHarness({
    secrets: ['hijack-pass', 'hijack-pass'],
    principal: { userId: 'reader-actor', role: 'reader', authMethod: 'session' },
  });

  const exitCode = await harness.command.execute(['--user', 'gateuser', '--reset']);

  assert.equal(exitCode, 1);
  assert.deepEqual(row('gateuser'), before, 'a refused reset writes nothing');
  assert.match(harness.errorMessages.join('\n'), /Owner role required/);
});

test('--password on argv is refused and never echoed', async () => {
  const before = row('selfuser');
  const harness = createHarness();

  const exitCode = await harness.command.execute(['selfuser', '--password', 'argv-leak-pass']);

  assert.equal(exitCode, 2);
  assert.deepEqual(row('selfuser'), before, 'a refused invocation writes nothing');
  assert.match(harness.errorMessages.join('\n'), /must not be passed on the command line/);
  assert.doesNotMatch(harness.renderedOutput(), /argv-leak-pass/);
});

test('--password-stdin pairs only with --reset', async () => {
  const self = createHarness({ stdin: 'stdin-self-pass' });
  assert.equal(await self.command.execute(['selfuser', '--password-stdin']), 2);
  assert.match(self.errorMessages.join('\n'), /only valid with --reset/);

  const bare = createHarness({ stdin: 'stdin-self-pass' });
  assert.equal(await bare.command.execute(['--password-stdin']), 2);

  const reset = createHarness({ stdin: 'stdin-reset-pass' });
  const exitCode = await reset.command.execute(['--user', 'stdinuser', '--reset', '--password-stdin']);
  assert.equal(exitCode, 0);
  assert.equal(await accountService.authenticate('stdinuser', 'stdin-reset-pass') !== null, true);
  assert.doesNotMatch(reset.renderedOutput(), /stdin-reset-pass/);
});

test('the interactive secret reader does not echo and restores raw mode', async () => {
  const input = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    setRawMode?(mode: boolean): void;
  };
  input.isTTY = true;
  let rawMode: boolean | null = null;
  input.setRawMode = (mode: boolean) => {
    rawMode = mode;
  };
  const written: string[] = [];
  const output = {
    write: (chunk: string) => {
      written.push(chunk);
      return true;
    },
  } as unknown as Writable;

  const readSecret = createSecretReader({ input, output });
  const pending = readSecret('Current password: ');
  input.write('s3cret-value');
  input.write('\r');
  const value = await pending;

  assert.equal(value, 's3cret-value');
  assert.equal(rawMode, false, 'raw mode must be restored');
  const rendered = written.join('');
  assert.match(rendered, /Current password: /);
  assert.doesNotMatch(rendered, /s3cret-value/, 'typed characters must not be echoed');
});

test('initializeDatabase is idempotent; a second application leaves the store usable', async () => {
  await initializeDatabase();
  const harness = createHarness({ secrets: ['stdin-reset-pass', 'idem-new-pass', 'idem-new-pass'] });
  // stdinuser was reset in the previous test; prove the store still authenticates it.
  assert.equal(await accountService.authenticate('stdinuser', 'stdin-reset-pass') !== null, true);
  const exitCode = await harness.command.execute(['--user', 'stdinuser']);
  assert.equal(exitCode, 0);
  assert.equal(await accountService.authenticate('stdinuser', 'idem-new-pass') !== null, true);
});
