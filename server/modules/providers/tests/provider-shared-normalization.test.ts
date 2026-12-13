/**
 * The provider normalization seam — one implementation, many adapters.
 *
 * Four exact structural clones lived in the provider adapters, each copied from
 * a sibling: MCP server-config normalization, JSON config reading, ACP
 * current-mode parsing and permission tool naming. They are provider-neutral
 * behaviours; only file paths, scope lists, transport descriptors and the
 * attribution placeholder differ per provider. This file pins both halves of
 * the extraction:
 *
 *   · the shared helpers behave exactly as the copies did (descriptor
 *     differences preserved, no widened fallback), and
 *   · every provider call site imports the shared helper and keeps no local
 *     copy of the duplicated body.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/provider-shared-normalization.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readAcpCurrentMode } from '@/modules/providers/shared/acp-mode-normalization.js';
import {
  normalizeMcpServerConfig,
  readJsonConfig,
  readMcpTransport,
  writeJsonConfig,
} from '@/modules/providers/shared/mcp-config-normalization.js';
import { readPermissionToolName } from '@/modules/providers/shared/permission-tool-names.js';
import type { McpTransport } from '@/shared/types.js';

process.env.JWT_SECRET ??= 'provider-shared-normalization-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { CodebuddyMcpProvider } = await import(
  '@/modules/providers/list/codebuddy/codebuddy-mcp.provider.js'
);
const { DshMcpProvider } = await import('@/modules/providers/list/dsh/mcp.js');
const { readAgyAcpCurrentMode } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-normalize.js'
);
const { readCodebuddyAcpCurrentMode } = await import(
  '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js'
);
const { agyPermissionToolName } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-permissions.js'
);
const { dshPermissionToolName } = await import(
  '@/modules/providers/list/dsh/acp/permission-bridge.js'
);

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

const createSandbox = async (): Promise<string> => mkdtemp(path.join(os.tmpdir(), 'provider-shared-normalization-'));

const readText = async (filePath: string): Promise<string> => readFile(filePath, 'utf8');

/* -------------------------------------------------------------------------- */
/* MCP config primitives                                                      */
/* -------------------------------------------------------------------------- */

test('readJsonConfig treats an absent file as empty and refuses to swallow a malformed one', async () => {
  const dir = await createSandbox();
  try {
    assert.deepEqual(await readJsonConfig(path.join(dir, 'missing.json')), {});

    const malformed = path.join(dir, 'malformed.json');
    await writeFile(malformed, '{not json', 'utf8');
    await assert.rejects(() => readJsonConfig(malformed), SyntaxError);

    const valid = path.join(dir, 'valid.json');
    await writeFile(valid, '{"mcpServers":{"one":{"command":"node"}}}', 'utf8');
    assert.deepEqual(await readJsonConfig(valid), { mcpServers: { one: { command: 'node' } } });

    // A non-object JSON document is not a config record; the reader answers {}.
    const array = path.join(dir, 'array.json');
    await writeFile(array, '[1,2,3]', 'utf8');
    assert.deepEqual(await readJsonConfig(array), {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('writeJsonConfig creates the parent directory and writes a trailing-newline JSON document', async () => {
  const dir = await createSandbox();
  try {
    const target = path.join(dir, 'nested', 'deeper', 'config.json');
    await writeJsonConfig(target, { mcpServers: { probe: { type: 'stdio' } } });
    const text = await readText(target);
    assert.equal(text, `${JSON.stringify({ mcpServers: { probe: { type: 'stdio' } } }, null, 2)}\n`);
    assert.deepEqual(await readJsonConfig(target), { mcpServers: { probe: { type: 'stdio' } } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readMcpTransport honours each provider transport descriptor, then falls back to the entry shape', () => {
  const codebuddy: readonly McpTransport[] = ['stdio', 'http', 'sse'];
  const dsh: readonly McpTransport[] = ['stdio', 'http'];

  assert.equal(readMcpTransport({ type: 'stdio' }, codebuddy), 'stdio');
  assert.equal(readMcpTransport({ type: 'http' }, codebuddy), 'http');
  assert.equal(readMcpTransport({ type: 'sse' }, codebuddy), 'sse');
  assert.equal(readMcpTransport({ type: 'sse' }, dsh), null);

  // A declared type outside the descriptor falls through to command/url, as before.
  assert.equal(readMcpTransport({ type: 'sse', command: 'node' }, dsh), 'stdio');
  assert.equal(readMcpTransport({ type: 'sse', url: 'https://example.test' }, dsh), 'http');

  assert.equal(readMcpTransport({ command: 'node' }, dsh), 'stdio');
  assert.equal(readMcpTransport({ url: 'https://example.test' }, codebuddy), 'http');
  assert.equal(readMcpTransport({}, codebuddy), null);
  assert.equal(readMcpTransport({ type: 'bogus' }, codebuddy), null);
});

test('normalizeMcpServerConfig maps a native entry onto the provider-neutral shape', () => {
  const normalized = normalizeMcpServerConfig(
    'codebuddy',
    'project',
    'probe',
    {
      type: 'stdio',
      command: ' node ',
      args: ['/opt/probe.js'],
      env: { A: '1' },
      envVars: ['B'],
      cwd: '/tmp/work',
      headers: { 'x-test': 'yes' },
      print: true,
    },
    ['stdio', 'http', 'sse'],
  );

  assert.deepEqual(normalized, {
    provider: 'codebuddy',
    name: 'probe',
    scope: 'project',
    transport: 'stdio',
    command: 'node',
    args: ['/opt/probe.js'],
    env: { A: '1' },
    envVars: ['B'],
    cwd: '/tmp/work',
    url: undefined,
    headers: { 'x-test': 'yes' },
  });

  assert.equal(normalizeMcpServerConfig('dsh', 'user', 'probe', 'not-an-object', ['stdio', 'http']), null);
  assert.equal(normalizeMcpServerConfig('dsh', 'user', 'probe', { args: ['x'] }, ['stdio', 'http']), null);
});

/* -------------------------------------------------------------------------- */
/* ACP control-plane mode                                                     */
/* -------------------------------------------------------------------------- */

test('readAcpCurrentMode reads both measured mode frames and answers null otherwise', () => {
  assert.equal(readAcpCurrentMode({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }), 'plan');
  assert.equal(
    readAcpCurrentMode({
      sessionUpdate: 'config_option_update',
      configOptions: [{ id: 'model', currentValue: 'x' }, { id: 'mode', currentValue: 'acceptEdits' }],
    }),
    'acceptEdits',
  );
  assert.equal(
    readAcpCurrentMode({
      sessionUpdate: 'config_option_update',
      configOptions: [{ category: 'mode', currentValue: 'default' }],
    }),
    'default',
  );
  assert.equal(readAcpCurrentMode({ sessionUpdate: 'usage_update', used: 1 }), null);
  assert.equal(readAcpCurrentMode({ sessionUpdate: 'current_mode_update' }), null);
  assert.equal(readAcpCurrentMode({ sessionUpdate: 'config_option_update', configOptions: [] }), null);
  assert.equal(readAcpCurrentMode({ sessionUpdate: 'config_option_update', configOptions: 'nope' }), null);
});

/* -------------------------------------------------------------------------- */
/* Permission tool names                                                      */
/* -------------------------------------------------------------------------- */

test('readPermissionToolName reads name, then title, then kind, and keeps the provider placeholder', () => {
  const request = (toolCall: unknown) => ({ toolCall });
  assert.equal(readPermissionToolName(request({ name: ' run_command ' }), 'fallback_tool'), 'run_command');
  assert.equal(readPermissionToolName(request({ name: '   ', title: 'echo hi' }), 'fallback_tool'), 'echo hi');
  assert.equal(readPermissionToolName(request({ kind: 'execute' }), 'fallback_tool'), 'execute');
  assert.equal(readPermissionToolName(request({ toolCallId: 'call-1' }), 'fallback_tool'), 'fallback_tool');
  assert.equal(readPermissionToolName(request(undefined), 'fallback_tool'), 'fallback_tool');
  assert.equal(readPermissionToolName({}, 'fallback_tool'), 'fallback_tool');
});

/* -------------------------------------------------------------------------- */
/* Adapter call sites — the seam is really imported                           */
/* -------------------------------------------------------------------------- */

test('CodeBuddy and DSH MCP adapters read their stores through the shared normalization', async () => {
  const dir = await createSandbox();
  try {
    const home = path.join(dir, 'home');
    const workspace = path.join(dir, 'workspace');

    const codebuddyConfig = path.join(home, '.codebuddy', '.mcp.json');
    await mkdir(path.dirname(codebuddyConfig), { recursive: true });
    await writeJsonConfig(codebuddyConfig, {
      mcpServers: {
        legacy: { command: 'node', args: ['/opt/legacy.js'] },
        remote: { type: 'sse', url: 'https://example.test/sse' },
      },
    });
    const codebuddy = new CodebuddyMcpProvider(() => home);
    const codebuddyServers = await codebuddy.listServersForScope('user', { workspacePath: workspace });
    assert.deepEqual(
      codebuddyServers.map((server) => [server.provider, server.name, server.scope, server.transport]),
      [
        ['codebuddy', 'legacy', 'user', 'stdio'],
        ['codebuddy', 'remote', 'user', 'sse'],
      ],
    );

    const dshConfig = path.join(home, '.agents', 'mcp_config.json');
    await mkdir(path.dirname(dshConfig), { recursive: true });
    await writeJsonConfig(dshConfig, {
      mcpServers: {
        local: { type: 'stdio', command: 'node', args: ['/opt/local.js'] },
        // DSH's descriptor does not accept sse; the shape fallback reads its url as http.
        mixed: { type: 'sse', url: 'https://example.test/http' },
      },
    });
    const dsh = new DshMcpProvider(() => home);
    const dshServers = await dsh.listServersForScope('user', { workspacePath: workspace });
    assert.deepEqual(
      dshServers.map((server) => [server.provider, server.name, server.scope, server.transport]),
      [
        ['dsh', 'local', 'user', 'stdio'],
        ['dsh', 'mixed', 'user', 'http'],
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('agy and CodeBuddy mode readers and permission naming delegate to the shared helpers', () => {
  const modeFrame = { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', currentValue: 'plan' }] };
  assert.equal(readAgyAcpCurrentMode(modeFrame), 'plan');
  assert.equal(readCodebuddyAcpCurrentMode(modeFrame), 'plan');

  assert.equal(agyPermissionToolName({ toolCall: { name: 'run_command' } }), 'run_command');
  assert.equal(agyPermissionToolName({}), 'agy_tool');
  assert.equal(dshPermissionToolName({ toolCall: { title: 'read_file' } }), 'read_file');
  assert.equal(dshPermissionToolName({}), 'dsh_tool');
});

test('no provider adapter keeps a local copy of the extracted bodies', async () => {
  const mcpAdapters = [
    'server/modules/providers/list/codebuddy/codebuddy-mcp.provider.ts',
    'server/modules/providers/list/dsh/mcp.ts',
  ];
  for (const relative of mcpAdapters) {
    const text = await readText(path.join(REPO_ROOT, relative));
    assert.match(
      text,
      /from '@\/modules\/providers\/shared\/mcp-config-normalization\.js'/,
      `${relative} must import the shared MCP config helper`,
    );
    assert.doesNotMatch(text, /const readTransport\s*=/, `${relative} still declares a local readTransport`);
    assert.doesNotMatch(text, /const readJsonConfig\s*=/, `${relative} still declares a local readJsonConfig`);
    assert.match(
      text,
      /normalizeMcpServerConfig\('[a-z]+', scope, name, rawConfig/,
      `${relative} must delegate its normalizeServerConfig override`,
    );
  }

  const modeAdapters = [
    'server/modules/providers/list/agy/acp/agy-acp-normalize.ts',
    'server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts',
  ];
  for (const relative of modeAdapters) {
    const text = await readText(path.join(REPO_ROOT, relative));
    assert.match(
      text,
      /from '@\/modules\/providers\/shared\/acp-mode-normalization\.js'/,
      `${relative} must import the shared ACP mode reader`,
    );
    assert.doesNotMatch(
      text,
      /if \(update\.sessionUpdate === 'current_mode_update'\)/,
      `${relative} still carries the local mode-frame parser`,
    );
  }

  const permissionAdapters = [
    'server/modules/providers/list/agy/acp/agy-acp-permissions.ts',
    'server/modules/providers/list/dsh/acp/permission-bridge.ts',
  ];
  for (const relative of permissionAdapters) {
    const text = await readText(path.join(REPO_ROOT, relative));
    assert.match(
      text,
      /from '@\/modules\/providers\/shared\/permission-tool-names\.js'/,
      `${relative} must import the shared permission-tool-name reader`,
    );
    assert.doesNotMatch(
      text,
      /for \(const key of \['name', 'title', 'kind'\] as const\)/,
      `${relative} still carries the local permission tool-name ladder`,
    );
  }
});
