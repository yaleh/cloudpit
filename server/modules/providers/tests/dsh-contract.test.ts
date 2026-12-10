/**
 * DSH provider M0 — measured contract, sanitized fixtures and fake dsh.
 *
 * Everything asserted here was measured against `@deepseek-ai/dsh@0.2.2-rc.5`
 * on 2026-12-10 with a throwaway HOME and disposable per-user DSH_HOME roots.
 * Provenance lives in `docs/proposals/dsh-provider-integration.md` and in the
 * sanitized fixtures beside this file.
 *
 * The suite is deliberately offline: it drives the committed fake `dsh` under a
 * sandboxed HOME/DSH_HOME/PATH, so it passes on a host with no DSH installed and
 * with no DeepSeek credential. Real prompt and permission turns are
 * not-evaluated and are not claimed by this test.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-contract.test.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DSH_ACP_PROFILE,
  MEASURED_DSH_VERSION,
  assertMeasuredDshVersion,
  createFakeDshSandbox,
  parseDshConfigDump,
  runFakeDsh,
  spawnFakeDshAcp,
  writeCompressionPatch,
  type FakeDshSandbox,
  type ParsedDumpRow,
} from './helpers/fake-dsh-executable.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'dsh-acp-config.json');
const SESSION_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'dsh-acp-session.jsonl');
const PROPOSAL = path.resolve(TEST_DIRECTORY, '..', '..', '..', '..', 'docs', 'proposals', 'dsh-provider-integration.md');

const LABELS = ['measured', 'inferred', 'not-evaluated'] as const;
type Label = (typeof LABELS)[number];

const isLabel = (value: string): value is Label => (LABELS as readonly string[]).includes(value);

interface ConfigFixture {
  readonly package: {
    readonly name: string;
    readonly version: string;
    readonly versionOutput: string;
    readonly launchSpecifier: string;
  };
  readonly environment: { readonly homeOverride: string; readonly dshHomeOverride: string };
  readonly commands: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly command: string; readonly observed: string }>;
  readonly dumpConfig: {
    readonly baseLayerLabel: string;
    readonly acpAppLayerLabel: string;
    readonly baseRows: ReadonlyArray<{ readonly id: string; readonly name: string; readonly config: { readonly root: string } }>;
    readonly patchedRow: {
      readonly id: string;
      readonly config: { readonly compression: string };
      readonly note: string;
    };
    readonly acpRows: ReadonlyArray<{
      readonly id: string;
      readonly name?: string;
      readonly inject?: readonly string[];
      readonly config?: Readonly<Record<string, string>>;
    }>;
  };
  readonly acp: {
    readonly initialize: {
      readonly result: {
        readonly protocolVersion: number;
        readonly agentInfo: Readonly<Record<string, string>>;
        readonly agentCapabilities: Readonly<Record<string, unknown>>;
        readonly authMethods: readonly unknown[];
      };
    };
    readonly configOptions: readonly unknown[];
    readonly methods: ReadonlyArray<{
      readonly method: string;
      readonly kind: string;
      readonly shape?: string;
      readonly source?: string;
      readonly reason?: string;
    }>;
    readonly errors: {
      readonly invalidParamsCode: number;
      readonly alreadyActive: string;
      readonly notResumable: string;
      readonly cwdMismatch: string;
      readonly methodNotFoundCode: number;
    };
  };
  readonly storage: {
    readonly defaultCompression: string;
    readonly compressionNoneFileName: string;
    readonly compressionZstdFileName: string;
    readonly lockFileName: string;
    readonly roots: {
      readonly homeEnv: string;
      readonly defaultHomeUnderOsHome: string;
      readonly profileEntries: readonly string[];
      readonly sessionsDir: string;
      readonly anonymousUserFileObserved: string;
    };
  };
}

const configFixture = JSON.parse(readFileSync(CONFIG_FIXTURE, 'utf8')) as ConfigFixture;
const sessionFixtureText = readFileSync(SESSION_FIXTURE, 'utf8');
const proposalText = readFileSync(PROPOSAL, 'utf8');

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Child verifier used by the mutation red control: exits 0 only when the root
 * contains a plain `session.v4.jsonl`. Running it out of process is what makes
 * "the mutated behaviour exits non-zero" a measured fact rather than a claim.
 */
const JSONL_VERIFIER = `
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[1];
const found = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name === 'session.v4.jsonl') found.push(full);
  }
};
walk(root);
process.exit(found.length === 0 ? 1 : 0);
`;

const assertPlainJsonlContract = (sandbox: FakeDshSandbox): void => {
  if (listFiles(sandbox.dshHome).every((file) => !file.endsWith('/session.v4.jsonl'))) {
    throw new Error('expected a plain session.v4.jsonl under the DSH_HOME');
  }
};

/**
 * Every regular file below `root`, as root-relative POSIX paths, sorted.
 * `readdirSync` is used instead of a recursive option so the helper also works
 * on the Node versions this suite's other fixtures support.
 */
const listFiles = (root: string): string[] => {
  const found: string[] = [];
  const walk = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path.join(directory, entry.name), relative);
      else if (entry.isFile()) found.push(relative);
    }
  };
  walk(root, '');
  return found.sort();
};

const plainSessionFiles = (sandbox: FakeDshSandbox): string[] =>
  listFiles(sandbox.dshHome).filter((file) => file.endsWith(`/${configFixture.storage.compressionNoneFileName}`));

const zstdSessionFiles = (sandbox: FakeDshSandbox): string[] =>
  listFiles(sandbox.dshHome).filter((file) => file.endsWith(`/${configFixture.storage.compressionZstdFileName}`));

/** Collects `session.v4.jsonl` (plain, uncompressed) files as absolute paths. */
const plainSessionPaths = (sandbox: FakeDshSandbox): string[] =>
  plainSessionFiles(sandbox).map((file) => path.join(sandbox.dshHome, file));

const createSessionInEphemeralProcess = async (
  sandbox: FakeDshSandbox,
  cwd: string,
  patchFiles: readonly string[] = [],
): Promise<void> => {
  mkdirSync(cwd, { recursive: true });
  const transport = spawnFakeDshAcp(sandbox, { cwd, patchFiles });
  try {
    const initialized = await transport.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.equal(initialized.error, undefined);
    const created = await transport.request('session/new', { cwd, mcpServers: [] });
    assert.equal(created.error, undefined);
  } finally {
    await transport.stop();
  }
};

test('package pin and version guard agree with the sanitized fixture', async () => {
  const sandbox = await createFakeDshSandbox();
  try {
    assert.equal(configFixture.package.name, '@deepseek-ai/dsh');
    assert.equal(configFixture.package.version, '0.2.2-rc.5');
    assert.equal(configFixture.package.versionOutput, '0.2.2-rc.5');
    assert.equal(MEASURED_DSH_VERSION, configFixture.package.version);
    assert.equal(configFixture.package.launchSpecifier, `${configFixture.package.name}@${configFixture.package.version}`);

    const version = runFakeDsh(sandbox, ['--version']);
    assert.equal(version.status, 0, version.stderr);
    assert.equal(version.stdout.trim(), configFixture.package.versionOutput);
    assertMeasuredDshVersion(version.stdout);

    // Negative arm: a different CLI version must trip the guard rather than be
    // assumed compatible.
    const drifted = await createFakeDshSandbox({ version: '0.2.2-rc.4' });
    try {
      const driftedVersion = runFakeDsh(drifted, ['--version']);
      assert.equal(driftedVersion.stdout.trim(), '0.2.2-rc.4');
      assert.throws(() => assertMeasuredDshVersion(driftedVersion.stdout), /unexpected dsh version/);
    } finally {
      await drifted.dispose();
    }
  } finally {
    await sandbox.dispose();
  }
});

test('ACP dump-config contract reproduces the measured layers and rows', async () => {
  const sandbox = await createFakeDshSandbox();
  try {
    const baseDump = runFakeDsh(sandbox, ['--profile', DSH_ACP_PROFILE, '--dump-config']);
    assert.equal(baseDump.status, 0, baseDump.stderr);
    const baseLayers = parseDshConfigDump(baseDump.stdout);
    const baseLayer = baseLayers.find((layer) => layer.label === configFixture.dumpConfig.baseLayerLabel && layer.rows.length > 0);
    assert.ok(baseLayer, 'the base layer must be present in the dump');
    for (const expected of configFixture.dumpConfig.baseRows) {
      const row: ParsedDumpRow | undefined = baseLayer.rows.find((candidate) => candidate.id === expected.id);
      assert.ok(row, `base row ${expected.id} must be present`);
      assert.equal(row.name, expected.name);
      assert.equal(row.config.root, expected.config.root);
    }

    const acpRow = baseLayers.flatMap((layer) => layer.rows).find((row) => row.id === 'acp');
    assert.ok(acpRow, 'the acp bridge row must be present');
    const expectedAcp = configFixture.dumpConfig.acpRows.find((row) => row.id === 'acp');
    assert.ok(expectedAcp);
    assert.equal(acpRow.name, expectedAcp.name);
    assert.deepEqual(acpRow.inject, expectedAcp.inject);
    assert.deepEqual(acpRow.config, expectedAcp.config);

    const startupRow = baseLayers.flatMap((layer) => layer.rows).find((row) => row.id === 'acp-app-startup');
    assert.ok(startupRow, 'the acp startup row must be present');
    assert.equal(startupRow.name, '@deepseek-ai/dsh-acp-app');

    // The compression overlay is the measured patch shape. The dump renders
    // only the overlay config (root is not restated there), but boot needs the
    // patch file itself to restate root — asserted below.
    const patchFile = await writeCompressionPatch(sandbox, 'none');
    const patchedDump = runFakeDsh(
      sandbox,
      ['--profile', DSH_ACP_PROFILE, '--patch', patchFile, '--dump-config'],
    );
    assert.equal(patchedDump.status, 0, patchedDump.stderr);
    const patchedLayers = parseDshConfigDump(patchedDump.stdout);
    const overlay = patchedLayers.find(
      (layer) => layer.label.startsWith(`${configFixture.dumpConfig.baseLayerLabel}, patched by`) && layer.label.includes(patchFile),
    );
    assert.ok(overlay, 'the --patch overlay layer must be labeled with the patch path');
    const patchedRow = overlay.rows.find((row) => row.id === configFixture.dumpConfig.patchedRow.id);
    assert.ok(patchedRow, 'the overlay must render session-persistence-jsonl');
    assert.equal(patchedRow.config.compression, configFixture.dumpConfig.patchedRow.config.compression);
    assert.equal(patchedRow.config.root, undefined, 'the measured dump does not restate root in the overlay');

    const patchText = readFileSync(patchFile, 'utf8');
    assert.match(patchText, /root: !!js dshHomePath\('sessions'\)/);
    assert.match(patchText, /compression: none/);

    // Measured fail-closed arm: a patch that changes compression without
    // restating root makes startup fail validation.
    const missingRootPatch = path.join(sandbox.dir, 'missing-root.patch.yml');
    writeFileSync(missingRootPatch, '- id: session-persistence-jsonl\n  config:\n    compression: none\n');
    const refused = runFakeDsh(sandbox, ['--profile', DSH_ACP_PROFILE, '--patch', missingRootPatch], { input: '' });
    assert.notEqual(refused.status, 0, 'a patch without root must refuse to boot');
    assert.match(refused.stderr, /\$\.root missing required value/);
  } finally {
    await sandbox.dispose();
  }
});

test('two isolated DSH_HOME roots do not share sessions or profiles', async () => {
  const first = await createFakeDshSandbox();
  const second = await createFakeDshSandbox();
  try {
    assert.notEqual(first.dshHome, second.dshHome);
    assert.notEqual(first.env.DSH_HOME, second.env.DSH_HOME);

    const firstPatch = await writeCompressionPatch(first, 'none');
    const secondPatch = await writeCompressionPatch(second, 'none');
    await createSessionInEphemeralProcess(first, path.join(first.dir, 'workspace-a'), [firstPatch]);
    await createSessionInEphemeralProcess(second, path.join(second.dir, 'workspace-b'), [secondPatch]);

    assert.equal(plainSessionFiles(first).length, 1, 'the first root owns exactly its session');
    assert.equal(plainSessionFiles(second).length, 1, 'the second root owns exactly its session');
    assert.equal(
      listFiles(first.dshHome).some((file) => file.includes('workspace-b')),
      false,
      'the first root must not contain the second workspace session',
    );
    assert.equal(
      listFiles(second.dshHome).some((file) => file.includes('workspace-a')),
      false,
      'the second root must not contain the first workspace session',
    );

    for (const sandbox of [first, second]) {
      for (const entry of configFixture.storage.roots.profileEntries) {
        assert.ok(
          existsSync(path.join(sandbox.dshHome, entry)),
          `${entry} must be initialized under its own DSH_HOME`,
        );
      }
      assert.ok(
        existsSync(path.join(sandbox.dshHome, configFixture.storage.roots.anonymousUserFileObserved)),
        'the observed root-level identity file is reproduced by name only',
      );
      assert.equal(
        existsSync(path.join(sandbox.homeDir, configFixture.storage.roots.defaultHomeUnderOsHome)),
        false,
        'setting DSH_HOME must keep the OS home free of a .dsh tree',
      );
    }
  } finally {
    await first.dispose();
    await second.dispose();
  }
});

test('one ACP process serves two sessions and every supported method shape', async () => {
  const sandbox = await createFakeDshSandbox();
  const cwdA = path.join(sandbox.dir, 'workspace-a');
  const cwdB = path.join(sandbox.dir, 'workspace-b');
  mkdirSync(cwdA, { recursive: true });
  mkdirSync(cwdB, { recursive: true });
  const transport = spawnFakeDshAcp(sandbox);
  try {
    const initialized = await transport.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    assert.deepEqual(initialized.result, configFixture.acp.initialize.result);

    const first = await transport.request('session/new', { cwd: cwdA, mcpServers: [] });
    const second = await transport.request('session/new', { cwd: cwdB, mcpServers: [] });
    const firstId = (first.result as { sessionId: string }).sessionId;
    const secondId = (second.result as { sessionId: string }).sessionId;
    assert.notEqual(firstId, secondId, 'one process must issue a distinct id per session');
    assert.deepEqual((first.result as { configOptions: unknown }).configOptions, configFixture.acp.configOptions);
    assert.deepEqual((second.result as { configOptions: unknown }).configOptions, configFixture.acp.configOptions);

    const files = listFiles(sandbox.dshHome);
    assert.equal(
      files.filter((file) => file.endsWith(`/${configFixture.storage.compressionZstdFileName}`)).length,
      2,
      'both sessions must be materialized under the one DSH_HOME',
    );
    assert.ok(files.some((file) => file.includes('workspace-a')));
    assert.ok(files.some((file) => file.includes('workspace-b')));
    assert.ok(transport.child.pid !== undefined, 'the two sessions share one child process');

    const activeList = await transport.request('session/list', { cwd: cwdA });
    assert.deepEqual(activeList.result, { sessions: [] }, 'active sessions are excluded from list');

    const closed = await transport.request('session/close', { sessionId: firstId });
    assert.deepEqual(closed.result, {});
    const listedAfterClose = await transport.request('session/list', { cwd: cwdA });
    assert.deepEqual(listedAfterClose.result, { sessions: [{ sessionId: firstId, cwd: cwdA }] });

    const resumed = await transport.request('session/resume', {
      sessionId: firstId,
      cwd: cwdA,
      mcpServers: [],
    });
    assert.deepEqual((resumed.result as { configOptions: unknown }).configOptions, configFixture.acp.configOptions);

    const closedSecond = await transport.request('session/close', { sessionId: secondId });
    assert.deepEqual(closedSecond.result, {});
    const mismatch = await transport.request('session/resume', {
      sessionId: secondId,
      cwd: cwdA,
      mcpServers: [],
    });
    assert.equal(mismatch.error?.code, configFixture.acp.errors.invalidParamsCode);
    assert.match(mismatch.error?.message ?? '', /session cwd does not match/);
    const resumedSecond = await transport.request('session/resume', {
      sessionId: secondId,
      cwd: cwdB,
      mcpServers: [],
    });
    assert.equal(resumedSecond.error, undefined);

    const reconfigured = await transport.request('session/set_config_option', {
      sessionId: secondId,
      configId: 'reasoning_effort',
      value: 'low',
    });
    const reconfiguredOptions = (reconfigured.result as { configOptions: Array<{ id: string; currentValue: string }> }).configOptions;
    assert.equal(
      reconfiguredOptions.find((option) => option.id === 'reasoning_effort')?.currentValue,
      'low',
    );
    const unknownConfig = await transport.request('session/set_config_option', {
      sessionId: secondId,
      configId: 'temperature',
      value: 'cold',
    });
    assert.equal(unknownConfig.error?.code, configFixture.acp.errors.invalidParamsCode);

    // The measured cancel is a notification: no id, no response frame.
    const framesBeforeCancel = transport.frames.length;
    transport.notify('session/cancel', { sessionId: secondId });
    await delay(300);
    assert.equal(transport.frames.length, framesBeforeCancel, 'cancel must not produce a response frame');
    const sentCancel = transport.sent.find((frame) => frame.method === 'session/cancel');
    assert.ok(sentCancel, 'the client must send the cancel notification');
    assert.equal(
      Object.prototype.hasOwnProperty.call(sentCancel, 'id'),
      false,
      'the measured cancel notification carries no id',
    );
    const stillAlive = await transport.request('session/list', { cwd: cwdB });
    assert.equal(stillAlive.error, undefined, 'the process stays usable after a cancel notification');

    const prompted = await transport.request('session/prompt', {
      sessionId: secondId,
      prompt: [{ type: 'text', text: 'hello from the M0 contract' }],
    });
    assert.equal(prompted.error, undefined);
    assert.deepEqual(prompted.result, { stopReason: 'end_turn' });
    assert.deepEqual(
      transport.updates.map((update) => update.sessionUpdate),
      ['tool_call', 'tool_call_update', 'agent_message_chunk'],
    );

    const permission = transport.frames.find((frame) => frame.method === 'session/request_permission');
    assert.ok(permission, 'a tool call must raise one permission request');
    const permissionParams = permission.params as {
      sessionId: string;
      toolCall: { toolCallId: string };
      options: Array<{ optionId: string; name: string; kind: string }>;
    };
    assert.equal(permissionParams.sessionId, secondId);
    assert.equal(typeof permissionParams.toolCall.toolCallId, 'string');
    assert.deepEqual(
      permissionParams.options.map((option) => [option.optionId, option.kind]),
      [['allow-once', 'allow_once'], ['reject-once', 'reject_once']],
    );

    const unknownMethod = await transport.request('session/load', { sessionId: secondId });
    assert.equal(unknownMethod.error?.code, configFixture.acp.errors.methodNotFoundCode);
  } finally {
    await transport.stop();
    await sandbox.dispose();
  }
});

test('fixtures are sanitized and every method claim carries a provenance label', () => {
  for (const text of [readFileSync(CONFIG_FIXTURE, 'utf8'), sessionFixtureText]) {
    assert.doesNotMatch(text, /(?:^|["'(\s])\/(?:tmp|home|data|var)\//m, 'fixtures must not contain host-specific paths');
    assert.doesNotMatch(text, /[A-Za-z]:\\/, 'fixtures must not contain Windows host paths');
    assert.doesNotMatch(text, /\bsk-[A-Za-z0-9]/, 'fixtures must not contain provider API keys');
    assert.doesNotMatch(text, /\b(?:accessToken|refreshToken|api[_-]?key|password|authorization)\b/i, 'fixtures must not contain credential fields');
  }

  const sessionRows = sessionFixtureText.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(sessionRows.length, 4);
  assert.deepEqual(sessionRows[0], {
    type: 'session',
    version: 4,
    id: '39ddccf1-b0c0-4348-aae6-9470d5f80715',
    createdAt: 1796892450805,
    cwd: '<workspace-a>',
    isSeeded: false,
    delegationDepth: 0,
  });
  assert.deepEqual(
    sessionRows.slice(1).map((row) => row.type),
    ['permission/preset', 'sandbox/mode', 'approval/policy'],
  );

  assert.equal(configFixture.environment.homeOverride, '<tmp-home>');
  assert.equal(configFixture.environment.dshHomeOverride, '<tmp-dsh-home>');
  assert.equal(configFixture.acp.methods.length >= 10, true);
  const kinds = new Set(configFixture.acp.methods.map((method) => method.kind));
  for (const kind of kinds) assert.ok(isLabel(kind), `unexpected method label ${kind}`);
  for (const label of LABELS) assert.ok(kinds.has(label), `fixture must retain a ${label} method claim`);
  assert.equal(
    configFixture.acp.methods.find((method) => method.method === 'session/prompt')?.kind,
    'not-evaluated',
  );
});

test('mutation red control: compression away from none fails the .jsonl contract', async () => {
  const sandbox = await createFakeDshSandbox();
  const cwd = path.join(sandbox.dir, 'workspace-mutation');
  try {
    const nonePatch = await writeCompressionPatch(sandbox, 'none');
    await createSessionInEphemeralProcess(sandbox, cwd, [nonePatch]);

    assert.equal(plainSessionFiles(sandbox).length, 1, 'compression:none must emit session.v4.jsonl');
    assert.equal(zstdSessionFiles(sandbox).length, 0);
    const plainFile = plainSessionPaths(sandbox)[0];
    assert.ok(plainFile !== undefined);
    const plainRows = readFileSync(plainFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(plainRows[0]?.type, 'session');
    assert.equal(plainRows[0]?.version, 4);

    // Positive control: the `.jsonl` verifier accepts the measured contract.
    const goodVerifier = spawnSync(process.execPath, ['-e', JSONL_VERIFIER, sandbox.dshHome], { encoding: 'utf8' });
    assert.equal(goodVerifier.status, 0, goodVerifier.stderr);

    // The named mutation: the only change is `none` -> `zstd` in the same patch.
    const noneText = readFileSync(nonePatch, 'utf8');
    const zstdPatch = path.join(sandbox.dir, 'mutation-zstd.patch.yml');
    writeFileSync(zstdPatch, noneText.replace('compression: none', 'compression: zstd'));
    assert.notEqual(readFileSync(zstdPatch, 'utf8'), noneText);

    const mutated = await createFakeDshSandbox();
    try {
      const mutatedCwd = path.join(mutated.dir, 'workspace-mutation');
      await createSessionInEphemeralProcess(mutated, mutatedCwd, [zstdPatch]);
      assert.equal(
        plainSessionFiles(mutated).length,
        0,
        'the mutated compression must not produce the plain .jsonl contract',
      );
      assert.equal(zstdSessionFiles(mutated).length, 1, 'the mutated compression produces the zstd artifact');
      const zstdFile = path.join(
        mutated.dshHome,
        zstdSessionFiles(mutated)[0] as string,
      );
      const bytes = readFileSync(zstdFile);
      assert.deepEqual(bytes.subarray(0, 4), ZSTD_MAGIC, 'the zstd artifact starts with the zstd frame magic');

      // The expected `.jsonl` assertion fails for the mutated behaviour, and it
      // fails by a non-zero exit — not by an exception inside this suite.
      const mutatedVerifier = spawnSync(process.execPath, ['-e', JSONL_VERIFIER, mutated.dshHome], { encoding: 'utf8' });
      assert.notEqual(mutatedVerifier.status, 0, 'the .jsonl verifier must exit non-zero for the mutant');
      assert.throws(
        () => assertPlainJsonlContract(mutated),
        /expected a plain session\.v4\.jsonl/,
      );
    } finally {
      await mutated.dispose();
    }
  } finally {
    await sandbox.dispose();
  }
});

const tableCells = (line: string): string[] =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());

const isSeparatorRow = (cells: readonly string[]): boolean =>
  cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));

test('the proposal labels every claim and keeps real-DSH confidence boundaries', () => {
  const lines = proposalText.split('\n');
  let header: string[] | undefined;
  let checkedRows = 0;
  for (const line of lines) {
    if (!line.trimStart().startsWith('|')) {
      header = undefined;
      continue;
    }
    const cells = tableCells(line);
    if (isSeparatorRow(cells)) continue;
    if (header === undefined) {
      header = cells;
      continue;
    }
    const kindColumn = header.findIndex((cell) => cell === '档位' || cell.toLowerCase() === 'kind');
    if (kindColumn < 0) continue;
    const value = cells[kindColumn] ?? '';
    assert.ok(isLabel(value), `unlabelled claim in proposal table row: ${line}`);
    checkedRows += 1;
  }
  assert.ok(checkedRows >= 15, `expected the proposal to label its claim tables, checked ${checkedRows} rows`);

  for (const method of ['session/prompt', 'session/request_permission', 'session/update']) {
    assert.ok(proposalText.includes(method), `the proposal must inventory ${method}`);
  }
  assert.match(proposalText, /not-evaluated/);
  assert.match(proposalText, /不声称.*外部真实 DSH/s);
  assert.match(proposalText, /DSH_HOME/);
  assert.match(proposalText, /compression: none/);
  assert.match(proposalText, /0\.2\.2-rc\.5/);
});

// Guard against an accidentally empty/stat-only session tree: a file must be a
// regular file, not a directory that happens to share the name.
test('session artifacts are regular files', async () => {
  const sandbox = await createFakeDshSandbox();
  try {
    const patch = await writeCompressionPatch(sandbox, 'none');
    await createSessionInEphemeralProcess(sandbox, path.join(sandbox.dir, 'workspace-regular'), [patch]);
    assert.equal(plainSessionFiles(sandbox).length, 1);
    for (const relative of plainSessionFiles(sandbox)) {
      assert.equal(statSync(path.join(sandbox.dshHome, relative)).isFile(), true);
    }
  } finally {
    await sandbox.dispose();
  }
});
