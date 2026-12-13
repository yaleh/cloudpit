/**
 * CodeBuddy MCP scopes — project and local.
 *
 * Measured CLI layout (proposal §5):
 *   user    `$HOME/.codebuddy/.mcp.json`
 *   project `<workspace>/.mcp.json`
 *   local   `$HOME/.codebuddy.json` → `projects.<absolute cwd>.mcpServers`
 *
 * A write must be property-level: it changes only that scope's `mcpServers`
 * map and leaves every sibling key (another project entry, project history,
 * `disabledMcpServers`, and the CLI's non-standard `print: true`) intact.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-mcp-scopes.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CodebuddyMcpProvider } from '@/modules/providers/list/codebuddy/codebuddy-mcp.provider.js';

type Json = Record<string, unknown>;

const createSandbox = async (): Promise<{ dir: string; home: string; workspace: string }> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-mcp-scopes-'));
  return {
    dir,
    home: path.join(dir, 'home'),
    workspace: path.join(dir, 'workspace'),
  };
};

const writeJson = async (filePath: string, value: unknown): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const readJson = async (filePath: string): Promise<Json> => (
  JSON.parse(await readFile(filePath, 'utf8')) as Json
);

test('project scope reads and writes <workspace>/.mcp.json without dropping sibling keys', async () => {
  const sandbox = await createSandbox();
  try {
    const projectConfigPath = path.join(sandbox.workspace, '.mcp.json');
    await writeJson(projectConfigPath, {
      mcpServers: {
        existing: { type: 'stdio', command: 'node', args: ['/opt/existing.js'], print: true },
      },
      disabledMcpServers: ['switched-off'],
      somethingElse: { keep: true },
    });

    const mcp = new CodebuddyMcpProvider(() => sandbox.home);
    const listed = await mcp.listServersForScope('project', { workspacePath: sandbox.workspace });
    assert.deepEqual(listed.map((server) => [server.name, server.scope]), [['existing', 'project']]);

    const written = await mcp.upsertServer({
      name: 'probe',
      scope: 'project',
      transport: 'stdio',
      command: 'node',
      args: ['/opt/probe.js'],
      workspacePath: sandbox.workspace,
    });
    assert.equal(written.name, 'probe');
    assert.equal(written.scope, 'project');

    const onDisk = await readJson(projectConfigPath);
    const servers = onDisk.mcpServers as Record<string, Json>;
    assert.equal(servers.probe.command, 'node');
    assert.equal(servers.probe.print, true, 'the CLI-shaped print flag survives a write');
    assert.equal(servers.probe.type, 'stdio');
    assert.equal(servers.existing.command, 'node', 'unrelated servers are kept');
    assert.deepEqual(onDisk.disabledMcpServers, ['switched-off'], 'disabled list is untouched');
    assert.deepEqual(onDisk.somethingElse, { keep: true }, 'other top-level keys are untouched');

    const removed = await mcp.removeServer({
      name: 'probe',
      scope: 'project',
      workspacePath: sandbox.workspace,
    });
    assert.deepEqual(removed, { removed: true, provider: 'codebuddy', name: 'probe', scope: 'project' });
    const afterRemove = await readJson(projectConfigPath);
    assert.deepEqual(Object.keys(afterRemove.mcpServers as Json), ['existing']);
    assert.deepEqual(afterRemove.disabledMcpServers, ['switched-off']);
    assert.deepEqual(afterRemove.somethingElse, { keep: true });
  } finally {
    await rm(sandbox.dir, { recursive: true, force: true });
  }
});

test('local scope reads and writes ~/.codebuddy.json projects.<cwd> and keeps other projects', async () => {
  const sandbox = await createSandbox();
  try {
    const workspaceKey = path.resolve(sandbox.workspace);
    const localConfigPath = path.join(sandbox.home, '.codebuddy.json');
    await writeJson(localConfigPath, {
      projects: {
        [workspaceKey]: {
          mcpServers: {
            existing: { type: 'http', url: 'https://example.test/mcp', print: true },
          },
          disabledMcpServers: ['switched-off'],
          history: [{ prompt: 'kept' }],
        },
        '/some/other/project': {
          mcpServers: { unrelated: { type: 'stdio', command: 'node' } },
          disabledMcpServers: ['unrelated-off'],
        },
      },
      topLevel: { keep: true },
    });

    const mcp = new CodebuddyMcpProvider(() => sandbox.home);
    const listed = await mcp.listServersForScope('local', { workspacePath: sandbox.workspace });
    assert.deepEqual(listed.map((server) => [server.name, server.scope, server.transport]), [
      ['existing', 'local', 'http'],
    ]);
    assert.deepEqual(
      await mcp.listServersForScope('local', { workspacePath: path.join(sandbox.dir, 'absent') }),
      [],
      'another workspace does not see this project entry',
    );

    await mcp.upsertServer({
      name: 'probe',
      scope: 'local',
      transport: 'stdio',
      command: 'node',
      args: ['/opt/probe.js'],
      workspacePath: sandbox.workspace,
    });

    const onDisk = await readJson(localConfigPath);
    const projects = onDisk.projects as Record<string, Json>;
    const projectEntry = projects[workspaceKey] as Json;
    const servers = projectEntry.mcpServers as Record<string, Json>;
    assert.equal(servers.probe.command, 'node');
    assert.equal(servers.probe.print, true);
    assert.equal(servers.existing.url, 'https://example.test/mcp');
    assert.deepEqual(projectEntry.disabledMcpServers, ['switched-off'], 'per-project disabled list is preserved');
    assert.deepEqual(projectEntry.history, [{ prompt: 'kept' }], 'other project keys are preserved');
    assert.deepEqual(
      projects['/some/other/project'],
      {
        mcpServers: { unrelated: { type: 'stdio', command: 'node' } },
        disabledMcpServers: ['unrelated-off'],
      },
      'another project entry is untouched',
    );
    assert.deepEqual(onDisk.topLevel, { keep: true });

    const removed = await mcp.removeServer({
      name: 'probe',
      scope: 'local',
      workspacePath: sandbox.workspace,
    });
    assert.equal(removed.removed, true);
    const afterRemove = await readJson(localConfigPath);
    const afterEntry = (afterRemove.projects as Record<string, Json>)[workspaceKey] as Json;
    assert.deepEqual(Object.keys(afterEntry.mcpServers as Json), ['existing']);
    assert.deepEqual(afterEntry.disabledMcpServers, ['switched-off']);
  } finally {
    await rm(sandbox.dir, { recursive: true, force: true });
  }
});
