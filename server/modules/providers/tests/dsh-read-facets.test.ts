/**
 * dsh provider M1 — read facets.
 *
 * Pins the read-only surface this milestone mounts: registration into the
 * provider union/registry/capability matrix, per-user DSH_HOME resolution and
 * credential isolation, the file-based profile/credential reader (which never
 * starts a process), the static model fallback with a live configOptions cache,
 * user-scope stdio/http MCP declarations, `~/.agents/skills` discovery,
 * `compression:none` session-journal reads with an explicit zstd outcome, and
 * the sessions synchronizer.
 *
 * Everything runs against throwaway HOME / DSH_HOME / DATABASE_PATH directories,
 * so the suite needs no real `dsh` install and never touches `~/.dsh`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-read-facets.test.ts
 */
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { closeConnection, getConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  DshHostDriver,
} from '@/modules/providers/list/dsh/acp/driver.js';
import { DSH_ACP_TIMEOUT_CODE } from '@/modules/providers/list/dsh/acp/host.js';
import {
  DEFAULT_DSH_CANCELLED_PROMPT_RETRY_DELAY_MS,
  DEFAULT_DSH_CANCEL_GRACE_MS,
  DshSessionState,
  dshCancelGraceMs,
  dshCancelledPromptRetryDelayMs,
  isDshSessionActiveError,
} from '@/modules/providers/list/dsh/acp/session-state.js';
import {
  DSH_API_KEY_CREDENTIAL_REF,
  DshProviderAuth,
  parseDshCredentialDocument,
} from '@/modules/providers/list/dsh/auth.js';
import {
  DSH_HOME_ENV,
  resolveDshCredentialsPath,
  resolveDshHome,
  resolveDshProfileConfigPath,
  resolveDshSessionsRoot,
} from '@/modules/providers/list/dsh/config.js';
import { DshMcpProvider, resolveDshMcpConfigPath } from '@/modules/providers/list/dsh/mcp.js';
import {
  DSH_STATIC_MODEL_ID,
  DSH_STATIC_MODEL_LABEL,
  DshProviderModels,
} from '@/modules/providers/list/dsh/models.js';
import { DshProvider } from '@/modules/providers/list/dsh/provider.js';
import {
  DSH_UNTITLED_SESSION,
  DSH_ZSTD_UNSUPPORTED_REASON,
  DshSessionsProvider,
  DshSessionSynchronizer,
  discoverDshSessions,
  readDshSessionJournal,
} from '@/modules/providers/list/dsh/sessions.js';
import { DshSkillsProvider } from '@/modules/providers/list/dsh/skills.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

import { createFakeDshSandbox, type FakeDshSandbox } from './helpers/fake-dsh-executable.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const DSH_DIRECTORY = path.join(TEST_DIRECTORY, '..', 'list', 'dsh');
const DSH_CONFIG_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'dsh-acp-config.json');

const FIXTURE_SESSION_ID = 'dsh-fixture-session';
const FIXTURE_WORKSPACE = '/tmp/dsh-workspace';
const SECRET_SENTINEL = 'fixture-secret-value-never-printed';

type Json = Record<string, unknown>;

type Sandbox = {
  dir: string;
  home: string;
  dshHome: string;
  dispose: () => Promise<void>;
};

const createSandbox = async (): Promise<Sandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-read-facets-'));
  const home = path.join(dir, 'home');
  const dshHome = path.join(dir, 'dsh-home');
  await mkdir(home, { recursive: true });
  await mkdir(dshHome, { recursive: true });
  return { dir, home, dshHome, dispose: () => rm(dir, { recursive: true, force: true }) };
};

const withDatabase = async <T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'dsh.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  try {
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await sandbox.dispose();
  }
};

/** Creates the measured profile-initialization sentinel. */
const writeProfile = async (dshHome: string): Promise<void> => {
  const configPath = resolveDshProfileConfigPath(dshHome);
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify({ name: 'acp-profile', version: '0.0.0' })}\n`, 'utf8');
};

/** Writes the version-1 credential document at the harness's owner-only mode. */
const writeCredentials = async (
  dshHome: string,
  content: string,
  mode = 0o600,
): Promise<string> => {
  const credentialsPath = resolveDshCredentialsPath(dshHome);
  await writeFile(credentialsPath, content, 'utf8');
  await chmod(credentialsPath, mode);
  return credentialsPath;
};

const apiKeyDocument = (): string => [
  'version: 1',
  'refs:',
  `  ${DSH_API_KEY_CREDENTIAL_REF}: ${SECRET_SENTINEL}`,
  '',
].join('\n');

/** The measured journal body: header then the three fixed policy rows. */
const writeJournal = async (filePath: string, sessionId = FIXTURE_SESSION_ID): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  const header = {
    type: 'session',
    version: 4,
    id: sessionId,
    createdAt: 1_796_892_450_805,
    cwd: FIXTURE_WORKSPACE,
    isSeeded: false,
    delegationDepth: 0,
  };
  const rows = [
    header,
    { type: 'permission/preset', seq: 0, time: 1_796_892_450_812, data: { preset: 'workspace-write' } },
    { type: 'sandbox/mode', seq: 1, time: 1_796_892_450_814, data: { mode: 'workspace-write' } },
    { type: 'approval/policy', seq: 2, time: 1_796_892_450_814, data: { policy: 'ask' } },
  ];
  await writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
};

const collectTypeScriptFiles = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTypeScriptFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files;
};

const createAuth = (
  sandbox: Sandbox,
  options: { env?: NodeJS.ProcessEnv; explicitHome?: string | null } = {},
): DshProviderAuth => new DshProviderAuth({
  checkInstalled: (command) => command === 'dsh',
  homeDir: () => sandbox.home,
  // `in` rather than `??`: an explicit null selects the env/default arm.
  explicitHome: 'explicitHome' in options ? options.explicitHome ?? null : sandbox.dshHome,
  env: options.env ?? {},
});

test('the registry mounts dsh with every read facet and no host driver', async () => {
  const provider = providerRegistry.resolveProvider('dsh');
  assert.equal(provider.id, 'dsh');
  assert.ok(provider.auth);
  assert.ok(provider.models);
  assert.ok(provider.mcp);
  assert.ok(provider.skills);
  assert.ok(provider.sessions);
  assert.ok(provider.sessionSynchronizer);
  assert.ok(provider.shell);
  assert.equal(provider.shell?.displayName, 'DeepSeek');
  // M2 mounts the resident multiplexed ACP host driver; the read facets stay.
  assert.ok(provider.hostDriver, 'M2 mounts the resident ACP host driver');
  assert.equal(provider.hostDriver?.multiplexedHost, true);
  // Deliberately absent: no measured title write-back and no branch path.
  assert.equal(provider.fork, undefined);
  assert.equal(provider.rename, undefined);

  assert.ok(providerRegistry.listProviders().some((entry) => entry.id === 'dsh'));
  assert.ok(
    providerCapabilitiesService
      .listAllProviderCapabilities()
      .some((row) => row.provider === 'dsh'),
    'the capabilities list must include dsh so it is enumerable',
  );

  const row = providerCapabilitiesService.getProviderCapabilities('dsh');
  assert.equal(row.provider, 'dsh');
  assert.deepEqual([...row.lifecycleModes], ['resident']);
  assert.equal(row.defaultLifecycleMode, 'resident', 'M2 mounts the resident ACP host driver');
  assert.equal(row.multiplexedHost, true);
  assert.equal(row.supportsAbort, true);
  assert.equal(row.supportsEffort, true);
  assert.ok(row.residentFeatures, 'a resident row states what its process can do');
  assert.equal(row.residentFeatures?.interruptKeepsProcess, true);
  assert.deepEqual([...row.residentFeatures?.liveReconfigure ?? []], ['model', 'effort']);
  assert.equal(row.residentFeatures?.inputWhileBusy, false);
  assert.equal(row.supportsCustomModels, false);
  assert.equal(row.supportsImages, false);
  assert.equal(row.supportsPermissionRequests, false);
  assert.deepEqual(providerCapabilitiesService.resolveLifecycleModes('dsh'), ['resident']);
  assert.equal(providerCapabilitiesService.resolveDefaultLifecycleMode('dsh'), 'resident');

  // A turn that still reaches the runtime facet refuses without a process.
  await assert.rejects(
    provider.runtime.run('dsh', {}, {} as never, {} as never),
    (error: unknown) => (error as { code?: string }).code === 'DSH_RESIDENT_ONLY',
  );
  assert.equal(provider.runtime.abort('any-session'), false);
});

test('DSH_HOME follows the measured precedence and treats a blank env as unset', () => {
  const marker = '/tmp/dsh-explicit-home';
  assert.deepEqual(
    resolveDshHome({ explicitHome: marker, env: { [DSH_HOME_ENV]: '/tmp/from-env' }, homeDir: '/tmp/os-home' }),
    { home: marker, source: 'explicit' },
  );
  assert.deepEqual(
    resolveDshHome({ env: { [DSH_HOME_ENV]: '/tmp/from-env' }, homeDir: '/tmp/os-home' }),
    { home: '/tmp/from-env', source: 'env' },
  );
  // Blank (and whitespace-only) values are unset, exactly like the CLI.
  assert.deepEqual(
    resolveDshHome({ env: { [DSH_HOME_ENV]: '   ' }, homeDir: '/tmp/os-home' }),
    { home: '/tmp/os-home/.dsh', source: 'default' },
  );
  assert.deepEqual(
    resolveDshHome({ explicitHome: '', env: {}, homeDir: '/tmp/os-home' }),
    { home: '/tmp/os-home/.dsh', source: 'default' },
  );
});

test('unavailable or malformed profile configuration fails closed', async () => {
  const sandbox = await createSandbox();
  try {
    const missingHome = await createAuth(sandbox, { explicitHome: path.join(sandbox.dir, 'nope') }).getStatus();
    assert.equal(missingHome.authenticated, false);
    assert.match(missingHome.error ?? '', /home-missing/);
    assert.equal(missingHome.installed, true);

    // A DSH_HOME that is a FILE is not a directory the CLI could use.
    const fileHome = path.join(sandbox.dir, 'dsh-is-a-file');
    await writeFile(fileHome, 'not a directory\n', 'utf8');
    const fileStatus = await createAuth(sandbox, { explicitHome: fileHome }).getStatus();
    assert.equal(fileStatus.authenticated, false);
    assert.match(fileStatus.error ?? '', /home-not-directory/);

    // A home with no initialized profile is unavailable.
    const notInitialized = await createAuth(sandbox).getStatus();
    assert.equal(notInitialized.authenticated, false);
    assert.match(notInitialized.error ?? '', /profile-not-initialized/);

    // A truncated profile package is malformed, not silently empty.
    await writeProfile(sandbox.dshHome);
    const configPath = resolveDshProfileConfigPath(sandbox.dshHome);
    await writeFile(configPath, '{"name": "acp-profile",', 'utf8');
    const malformed = await createAuth(sandbox).getStatus();
    assert.equal(malformed.authenticated, false);
    assert.match(malformed.error ?? '', /malformed-profile-config/);

    // Not installed is a complete status, not a throw.
    const notInstalled = await new DshProviderAuth({
      checkInstalled: () => false,
      homeDir: () => sandbox.home,
      explicitHome: sandbox.dshHome,
      env: {},
    }).getStatus();
    assert.equal(notInstalled.installed, false);
    assert.equal(notInstalled.authenticated, false);
  } finally {
    await sandbox.dispose();
  }
});

test('credentials are read per DSH_HOME and never leak a value', async () => {
  const sandbox = await createSandbox();
  try {
    await writeProfile(sandbox.dshHome);
    await writeCredentials(sandbox.dshHome, apiKeyDocument());

    const status = await createAuth(sandbox).getStatus();
    assert.equal(status.authenticated, true);
    assert.equal(status.method, 'stored-credentials');
    assert.equal(status.email, null);
    assert.equal(status.provider, 'dsh');
    assert.equal(status.error, undefined);
    assert.ok(
      !JSON.stringify(status).includes(SECRET_SENTINEL),
      'the status snapshot must never carry a secret value',
    );

    // A second per-user root with no credential is NOT signed in, and the
    // first root's document is not consulted.
    const otherHome = path.join(sandbox.dir, 'other-dsh-home');
    await writeProfile(otherHome);
    const other = await createAuth(sandbox, { explicitHome: otherHome }).getStatus();
    assert.equal(other.authenticated, false);
    assert.match(other.error ?? '', /no stored credential|no DeepSeek credential/);

    // A sentinel under <os home>/.dsh must not be read while $DSH_HOME is set:
    // the env arm is the per-user root, not the host's default home.
    const defaultHome = resolveDshHome({ env: {}, homeDir: sandbox.home }).home;
    await writeProfile(defaultHome);
    await writeCredentials(defaultHome, apiKeyDocument());
    const envHome = path.join(sandbox.dir, 'env-dsh-home');
    await writeProfile(envHome);
    const isolated = await createAuth(sandbox, {
      explicitHome: null,
      env: { [DSH_HOME_ENV]: envHome },
    }).getStatus();
    assert.equal(isolated.authenticated, false, 'the env root must win over ~/.dsh');
  } finally {
    await sandbox.dispose();
  }
});

test('an account grant record also counts; unrelated keys and malformed documents do not', async () => {
  const sandbox = await createSandbox();
  try {
    await writeProfile(sandbox.dshHome);

    const accountGrant = [
      'version: 1',
      'records:',
      '  deepseek-account-platform/default:',
      '    kind: grant',
      '    payload:',
      '      token: fixture-token',
      '',
    ].join('\n');
    await writeCredentials(sandbox.dshHome, accountGrant);
    assert.equal((await createAuth(sandbox).getStatus()).authenticated, true);

    const unrelated = ['version: 1', 'refs:', '  SOME_OTHER_KEY: value', ''].join('\n');
    await writeCredentials(sandbox.dshHome, unrelated);
    const unrelatedStatus = await createAuth(sandbox).getStatus();
    assert.equal(unrelatedStatus.authenticated, false);
    assert.match(unrelatedStatus.error ?? '', /no DeepSeek credential/);

    // Missing version is the harness's pre-release layout: malformed.
    await writeCredentials(sandbox.dshHome, `DEEPSEEK_API_KEY: ${SECRET_SENTINEL}\n`);
    const malformed = await createAuth(sandbox).getStatus();
    assert.equal(malformed.authenticated, false);
    assert.match(malformed.error ?? '', /missing-version/);
    assert.ok(!JSON.stringify(malformed).includes(SECRET_SENTINEL));

    // The harness refuses a document other OS users can read; so does this.
    await writeCredentials(sandbox.dshHome, apiKeyDocument(), 0o644);
    const worldReadable = await createAuth(sandbox).getStatus();
    assert.equal(worldReadable.authenticated, false);
    assert.match(worldReadable.error ?? '', /readable beyond its owner/);
    assert.ok(!JSON.stringify(worldReadable).includes(SECRET_SENTINEL));
  } finally {
    await sandbox.dispose();
  }
});

test('the credential scanner keeps keys only and distinguishes the version-1 layout', () => {
  const parsed = parseDshCredentialDocument([
    'version: 1',
    'refs:',
    '  DEEPSEEK_API_KEY: a-secret',
    'records:',
    '  deepseek-account-platform/default:',
    '    kind: grant',
    '    payload:',
    '      token: another-secret',
    '',
  ].join('\n'));
  assert.equal(parsed.status, 'ok');
  assert.deepEqual(parsed.status === 'ok' ? parsed.refs : [], ['DEEPSEEK_API_KEY']);
  assert.deepEqual(parsed.status === 'ok' ? parsed.records : [], ['deepseek-account-platform/default']);
  assert.ok(!JSON.stringify(parsed).includes('a-secret'));
  assert.ok(!JSON.stringify(parsed).includes('another-secret'));

  assert.equal(parseDshCredentialDocument('version: 2\n').status, 'malformed');
  assert.equal(parseDshCredentialDocument('refs: {}\n').status, 'malformed');
});

test('the model catalog falls back to the measured pair and refreshes from configOptions', async () => {
  const models = new DshProviderModels();
  const fallback = await models.getSupportedModels();
  assert.equal(fallback.DEFAULT, DSH_STATIC_MODEL_ID);
  assert.equal(fallback.DEFAULT, 'deepseek-v4-flash');
  assert.equal(fallback.OPTIONS.length, 1);
  assert.equal(fallback.OPTIONS[0].value, DSH_STATIC_MODEL_ID);
  assert.equal(fallback.OPTIONS[0].label, DSH_STATIC_MODEL_LABEL);
  assert.deepEqual(
    fallback.OPTIONS[0].effort?.values.map((entry) => entry.value),
    ['off', 'low', 'high', 'max'],
  );
  assert.deepEqual(fallback.ASSISTANT, { id: 'dsh', productLabel: 'DeepSeek', vendorLabel: 'DeepSeek' });
  assert.deepEqual(await models.getCurrentActiveModel(), { model: DSH_STATIC_MODEL_ID });

  // The fixture is the measured session/new configOptions array.
  const fixture = JSON.parse(await readFile(DSH_CONFIG_FIXTURE, 'utf8')) as { acp: { configOptions: unknown } };
  models.recordConfigOptions(fixture.acp.configOptions);

  const live = await models.getSupportedModels();
  assert.equal(live.OPTIONS.length, 1);
  assert.equal(live.OPTIONS[0].value, DSH_STATIC_MODEL_ID);
  assert.equal(live.OPTIONS[0].label, 'deepseek-v4-flash');
  assert.equal(live.DEFAULT, DSH_STATIC_MODEL_ID);
  assert.equal(models.readAvailableModels().length, 1);

  // A second reading REPLACES the cache (the measured contract returns the
  // complete array on every config call).
  models.recordConfigOptions([{
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: '["deepseek-official","deepseek-v4-next"]',
    options: [{ value: '["deepseek-official","deepseek-v4-next"]', name: 'deepseek-v4-next' }],
  }]);
  const refreshed = await models.getSupportedModels();
  assert.deepEqual(refreshed.OPTIONS.map((entry) => entry.value), ['deepseek-v4-next']);
  assert.equal(refreshed.DEFAULT, 'deepseek-v4-next');
  assert.deepEqual(await models.getCurrentActiveModel(), { model: 'deepseek-v4-next' });

  // Malformed input clears back to the fallback instead of half-parsing.
  models.recordConfigOptions({ not: 'an array' });
  assert.deepEqual((await models.getSupportedModels()).OPTIONS.map((entry) => entry.value), [DSH_STATIC_MODEL_ID]);
});

test('runtime model catalogs and profile defaults stay isolated per DSH owner', async () => {
  const configured = new Map([[17, 'proxy-model-a'], [29, 'proxy-model-b']]);
  const models = new DshProviderModels((ownerUserId) => configured.get(ownerUserId) ?? null);
  assert.equal((await models.getSupportedModels(17)).DEFAULT, 'proxy-model-a');
  assert.equal((await models.getSupportedModels(29)).DEFAULT, 'proxy-model-b');
  const optionSet = (value: string) => [{
    id: 'model', name: 'Model', category: 'model', type: 'select',
    currentValue: JSON.stringify(['deepseek-official', value]),
    options: [{ value: JSON.stringify(['deepseek-official', value]), name: value }],
  }];
  models.recordConfigOptions(optionSet('proxy-model-a'), 17);
  models.recordConfigOptions(optionSet('proxy-model-b'), 29);
  assert.deepEqual((await models.getSupportedModels(17)).OPTIONS.map((entry) => entry.label), ['proxy-model-a']);
  assert.deepEqual((await models.getSupportedModels(29)).OPTIONS.map((entry) => entry.label), ['proxy-model-b']);
  assert.deepEqual(await models.getCurrentActiveModel('session-a', 17), { model: 'proxy-model-a' });
  assert.deepEqual(await models.getCurrentActiveModel('session-b', 29), { model: 'proxy-model-b' });
});

test('MCP mounts the user scope only and accepts exactly the ACP transports', async () => {
  const sandbox = await createSandbox();
  try {
    const mcp = new DshMcpProvider(() => sandbox.home);

    // Project/local scopes are not modeled; a write is refused, not persisted
    // somewhere the ACP declaration could never read.
    assert.deepEqual(await mcp.listServersForScope('project', { workspacePath: sandbox.dir }), []);
    await assert.rejects(
      () => mcp.upsertServer({
        name: 'dead',
        scope: 'project',
        transport: 'stdio',
        command: 'node',
        workspacePath: sandbox.dir,
      }),
      (error: unknown) => (error as { code?: string }).code === 'MCP_SCOPE_NOT_SUPPORTED',
    );
    await assert.rejects(
      () => mcp.upsertServer({ name: 'sse', scope: 'user', transport: 'sse', url: 'https://example.com/sse' }),
      (error: unknown) => (error as { code?: string }).code === 'MCP_TRANSPORT_NOT_SUPPORTED',
    );

    await mcp.upsertServer({
      name: 'probe-stdio',
      scope: 'user',
      transport: 'stdio',
      command: '/opt/probe.js',
      args: ['--flag'],
      env: { TOKEN: 'fixture' },
    });
    await mcp.upsertServer({
      name: 'probe-http',
      scope: 'user',
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer fixture' },
    });

    const configPath = resolveDshMcpConfigPath(sandbox.home);
    const onDisk = JSON.parse(await readFile(configPath, 'utf8')) as Json;
    const servers = onDisk.mcpServers as Record<string, Json>;
    assert.equal(servers['probe-stdio'].command, '/opt/probe.js');
    assert.equal(servers['probe-stdio'].type, undefined, 'an ACP stdio declaration carries no type');
    assert.equal(servers['probe-http'].type, 'http');

    const userServers = await mcp.listServersForScope('user');
    assert.equal(userServers.length, 2);
    const byName = new Map(userServers.map((entry) => [entry.name, entry]));
    assert.equal(byName.get('probe-stdio')?.provider, 'dsh');
    assert.equal(byName.get('probe-stdio')?.transport, 'stdio');
    assert.equal(byName.get('probe-http')?.transport, 'http');
    assert.ok(userServers.every((entry) => entry.scope === 'user'));
  } finally {
    await sandbox.dispose();
  }
});

test('skills are read from ~/.agents/skills/<name>/SKILL.md only', async () => {
  const sandbox = await createSandbox();
  try {
    const userSkill = path.join(sandbox.home, '.agents', 'skills', 'user-skill', 'SKILL.md');
    await mkdir(path.dirname(userSkill), { recursive: true });
    await writeFile(userSkill, [
      '---',
      'name: user-skill',
      'description: A user-scope skill',
      '---',
      '',
      'Body.',
      '',
    ].join('\n'), 'utf8');

    // A workspace skill is not mounted in M1: no measured workspace lookup yet.
    const workspaceSkill = path.join(sandbox.dir, '.agents', 'skills', 'repo-skill', 'SKILL.md');
    await mkdir(path.dirname(workspaceSkill), { recursive: true });
    await writeFile(workspaceSkill, '---\nname: repo-skill\ndescription: repo\n---\n', 'utf8');

    const skills = await new DshSkillsProvider(() => sandbox.home).listSkills({ workspacePath: sandbox.dir });
    assert.equal(skills.length, 1);
    assert.equal(skills[0].provider, 'dsh');
    assert.equal(skills[0].name, 'user-skill');
    assert.equal(skills[0].scope, 'user');
    assert.equal(skills[0].command, '/user-skill');
    assert.equal(skills[0].sourcePath, userSkill);
  } finally {
    await sandbox.dispose();
  }
});

test('the journal reader reads compression:none and states zstd as unsupported', async () => {
  const sandbox = await createSandbox();
  try {
    const sessionsRoot = resolveDshSessionsRoot(sandbox.dshHome);
    const cwdDirectory = path.join(sessionsRoot, '--tmp-dsh-workspace--');
    const sessionDirectory = path.join(cwdDirectory, FIXTURE_SESSION_ID);
    const journalPath = path.join(sessionDirectory, 'session.v4.jsonl');
    await writeJournal(journalPath);

    const reading = await readDshSessionJournal(journalPath);
    assert.equal(reading.status, 'ok');
    if (reading.status !== 'ok') {
      return;
    }
    assert.equal(reading.compression, 'none');
    assert.equal(reading.version, 4);
    assert.equal(reading.header.id, FIXTURE_SESSION_ID);
    assert.equal(reading.header.cwd, FIXTURE_WORKSPACE);
    assert.equal(reading.header.createdAt, new Date(1_796_892_450_805).toISOString());
    assert.equal(reading.rows.length, 4);

    // Default compression (no pinned patch) is zstd: an explicit unsupported
    // outcome, never decompressed or guessed at.
    const zstdPath = path.join(sessionDirectory, 'session.v4.jsonl.zstd');
    await writeFile(zstdPath, 'not-plain-ndjson', 'utf8');
    const zstd = await readDshSessionJournal(zstdPath);
    assert.equal(zstd.status, 'unsupported');
    if (zstd.status === 'unsupported') {
      assert.equal(zstd.compression, 'zstd');
      assert.equal(zstd.reason, DSH_ZSTD_UNSUPPORTED_REASON);
    }

    // Malformed journals fail closed too.
    const malformedPath = path.join(sessionDirectory, 'session.v5.jsonl');
    await writeFile(malformedPath, '{"type":"session",\n', 'utf8');
    const malformed = await readDshSessionJournal(malformedPath);
    assert.equal(malformed.status, 'malformed');

    // Discovery reads the readable journal only; the lock and zstd files are
    // not session journals.
    await writeFile(path.join(sessionDirectory, 'session.lock'), '', 'utf8');
    const discovered = await discoverDshSessions(sessionsRoot);
    assert.deepEqual(discovered.map((entry) => path.basename(entry.filePath)).sort(), [
      'session.v4.jsonl',
      'session.v5.jsonl',
    ]);
  } finally {
    await sandbox.dispose();
  }
});

test('the synchronizer indexes readable journals and skips zstd/malformed ones', async () => {
  await withDatabase(async (sandbox) => {
    getConnection().prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)')
      .run(17, 'dsh-discovery-owner', 'test-hash');
    const sessionsRoot = resolveDshSessionsRoot(sandbox.dshHome);
    const cwdDirectory = path.join(sessionsRoot, '--tmp-dsh-workspace--');
    const journalPath = path.join(cwdDirectory, FIXTURE_SESSION_ID, 'session.v4.jsonl');
    await writeJournal(journalPath);

    // Artifacts this milestone cannot read must not become sessions.
    const zstdDirectory = path.join(cwdDirectory, 'dsh-zstd-session');
    await mkdir(zstdDirectory, { recursive: true });
    await writeFile(path.join(zstdDirectory, 'session.v4.jsonl.zstd'), 'opaque', 'utf8');
    const malformedDirectory = path.join(cwdDirectory, 'dsh-malformed-session');
    await mkdir(malformedDirectory, { recursive: true });
    await writeFile(path.join(malformedDirectory, 'session.v4.jsonl'), '{"type":"session",\n', 'utf8');

    const synchronizer = new DshSessionSynchronizer({ sessionsRoot, ownerUserId: 17 });
    const processed = await synchronizer.synchronize();
    assert.equal(processed, 1, 'only the readable journal is indexed');

    const row = sessionsDb.getSessionByProviderSessionId(FIXTURE_SESSION_ID, 'dsh', 17);
    assert.ok(row);
    assert.equal(row.provider, 'dsh');
    assert.equal(row.user_id, 17);
    assert.notEqual(row.session_id, FIXTURE_SESSION_ID, 'Cloudpit app id stays distinct from the DSH native id');
    assert.equal(row.custom_name, DSH_UNTITLED_SESSION);
    assert.equal(row.project_path, FIXTURE_WORKSPACE);
    assert.equal(row.jsonl_path, journalPath);

    const ownerB = 29;
    getConnection().prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)')
      .run(ownerB, 'dsh-second-owner', 'test-hash');
    const secondRoot = path.join(sandbox.dir, 'second-owner-sessions');
    const secondJournal = path.join(secondRoot, '--tmp-dsh-workspace--', FIXTURE_SESSION_ID, 'session.v4.jsonl');
    await writeJournal(secondJournal);
    const secondSynchronizer = new DshSessionSynchronizer({ sessionsRoot: secondRoot, ownerUserId: ownerB });
    assert.equal(await secondSynchronizer.synchronize(), 1);
    const rowB = sessionsDb.getSessionByProviderSessionId(FIXTURE_SESSION_ID, 'dsh', ownerB);
    assert.ok(rowB);
    assert.equal(rowB.user_id, ownerB);
    assert.notEqual(rowB.session_id, row.session_id, 'same native id under another owner gets a different app id');
    assert.equal(sessionsDb.getSessionByProviderSessionId(FIXTURE_SESSION_ID, 'dsh', 17)?.session_id, row.session_id);

    assert.equal(sessionsDb.getSessionByProviderSessionId('dsh-zstd-session'), null);
    assert.equal(sessionsDb.getSessionByProviderSessionId('dsh-malformed-session'), null);

    // The single-file watcher path states the same outcome.
    assert.equal(
      await synchronizer.synchronizeFile(path.join(zstdDirectory, 'session.v4.jsonl.zstd')),
      null,
    );
    assert.equal(await synchronizer.synchronizeFile(journalPath), row.session_id);

    // History is journal-backed but prose-free in M1: no invented messages.
    const history = await new DshSessionsProvider().fetchHistory(FIXTURE_SESSION_ID);
    assert.deepEqual(history.messages, []);
    assert.equal(history.total, 0);
    assert.equal(history.hasMore, false);
  });
});

test('the read facets import no process API and no dsh file exposes a model write path', async () => {
  const files = await collectTypeScriptFiles(DSH_DIRECTORY);
  assert.ok(files.length >= 7);
  // M2 owns process ownership in the `acp/` subpackage; the M1 read facets
  // stay process-free, which is what lets this suite run without a DSH install.
  const readFacetFiles = files.filter((file) => {
    const relative = path.relative(DSH_DIRECTORY, file);
    return !relative.startsWith(`acp${path.sep}`);
  });
  assert.ok(readFacetFiles.length >= 7);
  for (const file of files) {
    const relative = path.relative(DSH_DIRECTORY, file);
    const source = await readFile(file, 'utf8');
    assert.ok(
      !/customModels|addCustomModel/.test(source),
      `${relative} must not carry a user-defined model path`,
    );
  }
  for (const file of readFacetFiles) {
    const relative = path.relative(DSH_DIRECTORY, file);
    const source = await readFile(file, 'utf8');
    assert.ok(
      !/node:child_process|child_process/.test(source),
      `${relative} must not import a process-spawn API`,
    );
    assert.ok(
      !/\.spawn\s*\(/.test(source),
      `${relative} must not call spawn()`,
    );
  }
});

/**
 * dsh cancelling gate — the turn after a timeout/abort must not race the
 * agent's cancellation.
 *
 * ACP runs one prompt at a time. A timed-out or aborted turn is settled locally
 * at once (the failure must reach the user), but the agent keeps refusing
 * prompts until it has finished cancelling — the M0-measured
 * `-32602 session is already active`. This section pins the serialization:
 *
 *   (1) after a timeout/abort the session is `cancelling`; the next turn waits
 *       for the agent's own completion (or the bounded grace) before its
 *       `session/prompt` is written;
 *   (2) a prompt the agent still refuses is re-sent exactly once after the
 *       bounded delay, without duplicating the user row or the terminal frame;
 *   (3) a normal abort settles as cancelled, keeps the process, and the next
 *       turn runs on the same process;
 *   (4) the process group is gone after `closeHost`.
 *
 * Everything runs through the shipped driver + real ACP host over the committed
 * fake executable, so the timers under test are the production ones; the
 * criterion drives them short through their documented env knobs.
 */

type CapturedWriter = {
  writer: ProviderRuntimeWriter;
  frames: Array<Record<string, unknown>>;
};

const createCapturedWriter = (): CapturedWriter => {
  const frames: Array<Record<string, unknown>> = [];
  return {
    frames,
    writer: {
      send(data: unknown): void {
        frames.push(data as Record<string, unknown>);
      },
    },
  };
};

const createDriverSink = (): IProviderHostDriverSink => ({
  leaseAdded: () => {},
  leaseRemoved: () => {},
  activity: () => {},
  identity: () => {},
  exited: () => {},
});

const ACP_TEST_CONTEXT = {
  resolveSessionOwnerId: () => 1,
} as unknown as ProviderRuntimeContext;

const waitMs = (milliseconds: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, milliseconds);
});

const waitUntil = async (
  predicate: () => boolean | Promise<boolean>,
  message: string,
  timeoutMs = 8_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await waitMs(20);
  }
  throw new Error(`timed out waiting for ${message}`);
};

const readJsonLines = async (filePath: string): Promise<Array<Record<string, unknown>>> => {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const waitForGroupGone = async (pid: number, timeoutMs = 5_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`process group ${pid} still has members after close`);
    }
    await waitMs(20);
  }
};

type AcpRig = {
  sandbox: FakeDshSandbox;
  driver: DshHostDriver;
  host: ProcessHost;
  eventLog: string;
  frameLog: string;
  dispose: () => Promise<void>;
};

const createAcpRig = async (input: {
  appSessionId: string;
  requestTimeoutMs?: number;
  interruptGraceMs?: number;
  cancelDelayMs?: number;
}): Promise<AcpRig> => {
  const eventLog = path.join(os.tmpdir(), `fake-dsh-events-${process.pid}-${Date.now()}.jsonl`);
  const frameLog = path.join(os.tmpdir(), `fake-dsh-frames-${process.pid}-${Date.now()}.jsonl`);
  const sandbox = await createFakeDshSandbox({
    env: {
      FAKE_DSH_EVENT_LOG: eventLog,
      FAKE_DSH_FRAME_LOG: frameLog,
      FAKE_DSH_CANCEL_DELAY_MS: String(input.cancelDelayMs ?? 0),
    },
  });
  const driver = new DshHostDriver({
    dshHome: sandbox.dshHome,
    readProfile: () => ({
      endpoint: { kind: 'official', baseURL: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
      apiKey: 'sk-fake-dsh-cancelling-gate',
      dshHome: sandbox.dshHome,
    }),
    // Answer permission requests synchronously so the fake reaches its
    // cancel-hold window without an approval round-trip.
    permissionDecision: 'reject-once',
    requestTimeoutMs: input.requestTimeoutMs ?? 10_000,
    interruptGraceMs: input.interruptGraceMs ?? 1_000,
    launch: { command: sandbox.executable, env: sandbox.env },
  });
  const binding: SessionBinding = {
    appSessionId: input.appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  const host: ProcessHost = {
    hostId: `dsh-cancel-host-${Date.now()}`,
    provider: 'dsh',
    mode: 'resident',
    state: 'starting',
    pid: null,
    startedAt: Date.now(),
    scopeKey: 'dsh-user:1',
    bindings: new Map([[input.appSessionId, binding]]),
    closeReason: null,
  };
  await driver.startHost(host, createDriverSink());
  await driver.bind(host, binding);
  return {
    sandbox,
    driver,
    host,
    eventLog,
    frameLog,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
      await rm(eventLog, { force: true });
      await rm(frameLog, { force: true });
    },
  };
};

test('dsh cancelling gate: the gate is per-session, idempotent, and opens early or on the bounded grace', async () => {
  assert.equal(DEFAULT_DSH_CANCEL_GRACE_MS, 1_500);
  assert.equal(DEFAULT_DSH_CANCELLED_PROMPT_RETRY_DELAY_MS, 250);
  assert.equal(dshCancelGraceMs({}), 1_500);
  assert.equal(dshCancelGraceMs({ DSH_ACP_CANCEL_GRACE_MS: '1200' }), 1_200);
  assert.equal(dshCancelledPromptRetryDelayMs({}), 250);
  assert.equal(dshCancelledPromptRetryDelayMs({ DSH_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS: '50' }), 50);

  const state = new DshSessionState();
  const session = state.bind({ appSessionId: 'dsh-gate-unit', hostId: 'host-unit' });
  const gate = state.beginCancellation(session, 5_000);
  assert.equal(state.beginCancellation(session, 5_000), gate, 'one gate per session, not one per caller');

  let released = false;
  const waiter = state.waitForCancellation(session).then(() => {
    released = true;
  });
  await waitMs(20);
  assert.equal(released, false, 'the waiter must block while the gate is armed');
  gate.settle();
  await waiter;
  assert.equal(session.cancelling, null, 'settling the gate clears the cancelling state');

  // The bounded grace opens the gate without an explicit settlement.
  state.beginCancellation(session, 30);
  assert.equal(session.cancelling !== null, true);
  await state.waitForCancellation(session);
  assert.equal(session.cancelling, null);

  assert.equal(
    isDshSessionActiveError(new Error('DSH ACP session/prompt failed: Invalid params: session is already active: abc')),
    true,
  );
  assert.equal(isDshSessionActiveError(new Error('some other failure')), false);
});

test('dsh cancelling gate: a timed-out turn keeps the conversation closed until the agent finishes cancelling', async () => {
  process.env.DSH_ACP_CANCEL_GRACE_MS = '1200';
  process.env.DSH_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS = '50';
  try {
    const appSessionId = 'dsh-cancel-timeout';
    const rig = await createAcpRig({
      appSessionId,
      requestTimeoutMs: 1_000,
      cancelDelayMs: 300,
    });
    try {
      const firstWriter = createCapturedWriter();
      await rig.driver.run(
        appSessionId,
        { command: '[wait-for-cancel] hold the turn', options: { cwd: rig.sandbox.dir } },
        firstWriter.writer,
        ACP_TEST_CONTEXT,
      );
      const errorFrame = firstWriter.frames.find((frame) => frame.kind === 'error');
      assert.ok(errorFrame, 'the first turn must report its timeout');
      assert.equal(errorFrame.code, DSH_ACP_TIMEOUT_CODE);
      assert.equal(
        rig.driver.readSession(appSessionId).cancelling,
        true,
        'a timed-out turn must leave the conversation in the cancelling state',
      );

      // Dispatch the next turn immediately: the agent is 300 ms away from
      // finishing the cancel. The gate — not luck — must hold its prompt back.
      const secondWriter = createCapturedWriter();
      await rig.driver.run(
        appSessionId,
        { command: 'Say exactly: after timeout', options: { cwd: rig.sandbox.dir } },
        secondWriter.writer,
        ACP_TEST_CONTEXT,
      );

      // The fake's cancellation always completes (it is delayed, not absent);
      // wait for it so the ordering assertion below is about WHICH happened
      // first, not about whether the log had caught up yet.
      await waitUntil(async () => (
        (await readJsonLines(rig.eventLog)).some((event) => event.event === 'cancel-complete')
      ), 'the fake cancellation to complete', 3_000);
      const events = await readJsonLines(rig.eventLog);
      const arrived = events
        .map((event, index) => ({ event, index }))
        .filter(({ event }) => event.event === 'prompt-arrived')
        .map(({ index }) => index);
      const cancelComplete = events.findIndex((event) => event.event === 'cancel-complete');
      assert.ok(cancelComplete >= 0, 'the fake must record when its cancellation completed');
      assert.equal(
        events.filter((event) => event.event === 'prompt-rejected-cancelling').length,
        0,
        'the serialized prompt must never meet the "already active" refusal',
      );
      assert.equal(arrived.length, 2, 'one accepted prompt for each turn');
      assert.ok(
        arrived[1]! > cancelComplete,
        'the second session/prompt must be written AFTER the agent completed the cancel',
      );

      assert.equal(
        rig.driver.readSession(appSessionId).cancelling,
        false,
        'the gate must be released once the agent finished cancelling',
      );
      assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'complete').length, 1);
      assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'stream_end').length, 1);
      assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'error').length, 0);
      assert.equal(
        secondWriter.frames.find((frame) => frame.kind === 'complete')?.aborted,
        false,
        'the turn after a cancellation must run normally',
      );
    } finally {
      await rig.dispose();
    }
  } finally {
    delete process.env.DSH_ACP_CANCEL_GRACE_MS;
    delete process.env.DSH_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS;
  }
});

test('dsh cancelling gate: a prompt refused while cancelling is retried exactly once', async () => {
  process.env.DSH_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS = '50';
  try {
    const appSessionId = 'dsh-cancel-retry';
    const rig = await createAcpRig({ appSessionId, requestTimeoutMs: 10_000 });
    try {
      const writer = createCapturedWriter();
      await rig.driver.run(
        appSessionId,
        { command: 'Say exactly: FAKE_DSH_REJECT_ONCE', options: { cwd: rig.sandbox.dir } },
        writer.writer,
        ACP_TEST_CONTEXT,
      );

      const events = await readJsonLines(rig.eventLog);
      const rejected = events.filter((event) => event.event === 'prompt-rejected-cancelling');
      assert.equal(rejected.length, 1, 'the driver must retry exactly once after the refusal');
      assert.equal(rejected[0]?.once, true, 'the refusal is the deterministic retry arm');

      const frames = await readJsonLines(rig.frameLog);
      assert.equal(
        frames.filter((frame) => frame.method === 'session/prompt').length,
        2,
        'the turn must be written exactly twice: the refused attempt and its one retry',
      );
      assert.equal(writer.frames.filter((frame) => frame.kind === 'complete').length, 1);
      assert.equal(writer.frames.filter((frame) => frame.kind === 'stream_end').length, 1);
      assert.equal(writer.frames.filter((frame) => frame.kind === 'error').length, 0);
      assert.equal(
        writer.frames.find((frame) => frame.kind === 'complete')?.aborted,
        false,
        'the retried turn must finish normally',
      );
    } finally {
      await rig.dispose();
    }
  } finally {
    delete process.env.DSH_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS;
  }
});

test('dsh cancelling gate: a normal abort settles cancelled, keeps the process, and the next turn runs', async () => {
  process.env.DSH_ACP_CANCEL_GRACE_MS = '1200';
  try {
    const appSessionId = 'dsh-cancel-abort';
    const rig = await createAcpRig({
      appSessionId,
      requestTimeoutMs: 10_000,
      interruptGraceMs: 1_000,
      cancelDelayMs: 300,
    });
    try {
      const slowWriter = createCapturedWriter();
      const slowRun = rig.driver.run(
        appSessionId,
        { command: '[wait-for-cancel] hold this turn', options: { cwd: rig.sandbox.dir } },
        slowWriter.writer,
        ACP_TEST_CONTEXT,
      );
      await waitUntil(async () => (
        (await readJsonLines(rig.frameLog)).some((frame) => frame.method === 'session/prompt')
      ), 'the held prompt to reach the agent');

      const pid = rig.host.pid;
      assert.ok(typeof pid === 'number' && Number.isInteger(pid), 'the host must own a live pid');

      assert.equal(await rig.driver.interrupt(rig.host, appSessionId), true);
      await slowRun;
      assert.equal(
        slowWriter.frames.find((frame) => frame.kind === 'complete')?.aborted,
        true,
        'the aborted turn settles as cancelled',
      );
      assert.equal(processAlive(pid), true, 'the cancel must not replace the process');
      assert.equal(rig.host.pid, pid, 'the next turn runs on the same process');

      const afterWriter = createCapturedWriter();
      await rig.driver.run(
        appSessionId,
        { command: 'Say exactly: after abort', options: { cwd: rig.sandbox.dir } },
        afterWriter.writer,
        ACP_TEST_CONTEXT,
      );
      assert.equal(
        afterWriter.frames.find((frame) => frame.kind === 'complete')?.aborted,
        false,
        'the turn after an abort must finish normally',
      );
      assert.equal(rig.driver.readSession(appSessionId).cancelling, false);
      assert.equal(processAlive(pid), true);
      assert.equal(
        (await readJsonLines(rig.eventLog)).filter((event) => event.event === 'prompt-rejected-cancelling').length,
        0,
        'a normal abort must not leave a refusal for the next prompt',
      );

      await rig.driver.closeHost(rig.host, 'user');
      await waitForGroupGone(pid);
      assert.equal(groupAlive(pid), false, 'closeHost must leave no process-group member');
    } finally {
      await rig.dispose();
    }
  } finally {
    delete process.env.DSH_ACP_CANCEL_GRACE_MS;
  }
});
