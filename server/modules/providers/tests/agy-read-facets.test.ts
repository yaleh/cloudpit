/**
 * agy provider M1 — read facets.
 *
 * Pins the whole read-only surface this milestone mounts: registration into the
 * provider registry, the auth / models / MCP / skills / shell facets, transcript
 * parsing and history, the summaries-db synchronizer, the `provider_models`
 * migration, and the two negative forms the task calls out — agy never reads a
 * `conversations/<id>.db`, and a project-scoped MCP write is refused rather than
 * persisted where no agy process would read it.
 *
 * Everything runs against throwaway HOME / DATABASE_PATH directories, so the
 * suite needs no real agy install and never touches `~/.gemini/antigravity-cli`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-read-facets.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase, providerModelsDb, sessionsDb } from '@/modules/database/index.js';
import { AgyProviderAuth } from '@/modules/providers/list/agy/agy-auth.provider.js';
import { AgyMcpProvider } from '@/modules/providers/list/agy/agy-mcp.provider.js';
import {
  AgyProviderModels,
  parseAgyModelsOutput,
} from '@/modules/providers/list/agy/agy-models.provider.js';
import { AgySkillsProvider } from '@/modules/providers/list/agy/agy-skills.provider.js';
import { AgySessionSynchronizer } from '@/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import {
  conversationIdFromTranscriptPath,
  decodeAgyWorkspaceUris,
  normalizeAgyTimestamp,
  resolveAgyTranscriptPath,
} from '@/modules/providers/list/agy/sessions/agy-summaries-db.js';
import {
  extractAgyUserRequest,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { searchConversations } from '@/modules/providers/services/sessions/session-conversations-search.service.js';
import { normalizeComparablePath } from '@/modules/providers/services/sessions/session-conversations-search-ripgrep.js';
import { resolveProviderWatchPaths } from '@/modules/providers/services/sessions/sessions-watcher.service.js';

import { type ReadyPromptChatPack, readReadyPrompt } from './helpers/ready-prompt-copy.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const TRANSCRIPT_FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-transcript-rows.jsonl');

type Json = Record<string, unknown>;

const readFixtureRows = (): Json[] =>
  readFileSync(TRANSCRIPT_FIXTURE, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Json);

type Sandbox = {
  dir: string;
  home: string;
  dispose: () => Promise<void>;
};

const createSandbox = async (): Promise<Sandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-read-facets-'));
  const home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  return {
    dir,
    home,
    dispose: () => rm(dir, { recursive: true, force: true }),
  };
};

type DatabaseSandbox = Sandbox;

const withDatabase = async <T>(run: (sandbox: DatabaseSandbox) => Promise<T> | T): Promise<T> => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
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

const realModelsOutput = [
  'Fetching available models...',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
  'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
  '',
].join('\n');

// Registry identity (facets, display name, lifecycle, capability flags) is
// asserted once for all providers in `provider-runtime-contract.test.ts`.

test('shell launches the bare agy and never resumes the resident conversation', () => {
  const shell = providerRegistry.resolveProvider('agy').shell;
  assert.ok(shell);
  assert.equal(shell.launchCommand({ platform: 'linux' }), 'agy');
  assert.equal(shell.launchCommand({ platform: 'win32' }), 'agy');
  assert.equal(shell.launchCommand({ initialCommand: 'agy run hi' }), 'agy run hi');
  // Resident-only: the ACP process owns the conversation, so a Shell that
  // resumed it would be a second process against the same thread.
  assert.equal(shell.launchCommand({ resumeSessionId: 'conv-1' }), 'agy');
});

test('auth reads the oauth token, falls back to GEMINI_API_KEY, and reports signed-out', async () => {
  const sandbox = await createSandbox();
  try {
    const tokenPath = path.join(sandbox.home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    await mkdir(path.dirname(tokenPath), { recursive: true });

    const oauth = new AgyProviderAuth({
      checkInstalled: () => true,
      homeDir: () => sandbox.home,
      env: {},
    });

    // Real agy 1.5.30 shape: `token` is a nested OAuth credential object.
    await writeFile(tokenPath, JSON.stringify({
      token: {
        access_token: 'ya29.secret',
        token_type: 'Bearer',
        refresh_token: 'refresh-secret',
        expiry: '2026-12-13T00:00:00Z',
      },
      auth_method: 'consumer',
      id_token_email: 'yale@example.com',
    }));

    const oauthStatus = await oauth.getStatus();
    assert.equal(oauthStatus.installed, true);
    assert.equal(oauthStatus.provider, 'agy');
    assert.equal(oauthStatus.authenticated, true);
    assert.equal(oauthStatus.method, 'consumer');
    assert.equal(oauthStatus.email, 'yale@example.com');

    // Legacy flat shape: `token` is the bare access token string.
    await writeFile(tokenPath, JSON.stringify({
      token: 'ya29.legacy',
      auth_method: 'oauth-personal',
      id_token_email: 'legacy@example.com',
    }));

    const legacyStatus = await oauth.getStatus();
    assert.equal(legacyStatus.authenticated, true);
    assert.equal(legacyStatus.method, 'oauth-personal');
    assert.equal(legacyStatus.email, 'legacy@example.com');

    // A nested token carrying an empty access_token is signed out, with an error.
    await writeFile(tokenPath, JSON.stringify({
      token: { access_token: '', token_type: 'Bearer' },
      auth_method: 'consumer',
      id_token_email: 'yale@example.com',
    }));

    const emptyNestedStatus = await oauth.getStatus();
    assert.equal(emptyNestedStatus.authenticated, false);
    assert.ok(emptyNestedStatus.error);
    assert.equal(emptyNestedStatus.error, 'OAuth token is empty');

    const apiKey = new AgyProviderAuth({
      checkInstalled: () => true,
      homeDir: () => path.join(sandbox.dir, 'empty-home'),
      env: { GEMINI_API_KEY: 'gemini-key' },
    });
    const apiKeyStatus = await apiKey.getStatus();
    assert.equal(apiKeyStatus.authenticated, true);
    assert.equal(apiKeyStatus.method, 'api_key');

    const signedOut = new AgyProviderAuth({
      checkInstalled: () => false,
      homeDir: () => path.join(sandbox.dir, 'empty-home'),
      env: {},
    });
    const signedOutStatus = await signedOut.getStatus();
    assert.equal(signedOutStatus.installed, false);
    assert.equal(signedOutStatus.authenticated, false);
    assert.ok(signedOutStatus.error);
  } finally {
    await sandbox.dispose();
  }
});

test('models are discovered from `agy models`, with the measured catalog as fallback', () => {
  const parsed = parseAgyModelsOutput(realModelsOutput);
  assert.ok(parsed);
  assert.deepEqual(
    parsed.OPTIONS.map((option) => option.value),
    ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low'],
  );
  assert.equal(parsed.DEFAULT, 'gemini-4-hydrogen-high');
  assert.equal(parsed.OPTIONS[0].label, 'Gemini 4 Hydrogen (High)');

  // The header line (no tab) is not a model.
  assert.equal(parseAgyModelsOutput('Fetching available models...\n'), null);
});

test('getSupportedModels answers live when the CLI runs and the constant when it fails', async () => {
  const sandbox = await createSandbox();
  try {
    let clock = 0;
    const live = new AgyProviderModels({
      listModels: async () => realModelsOutput,
      now: () => clock,
      homeDir: () => sandbox.home,
    });

    const liveCatalog = await live.getSupportedModels();
    assert.equal(liveCatalog.OPTIONS.length, 4);
    assert.equal(live.lastCatalogSource(), 'live');
    // A second read inside the TTL is served from the cache, not the CLI.
    let calls = 0;
    const cached = new AgyProviderModels({
      listModels: async () => {
        calls += 1;
        return realModelsOutput;
      },
      now: () => clock,
      homeDir: () => sandbox.home,
    });
    await cached.getSupportedModels();
    clock += 1_000;
    await cached.getSupportedModels();
    assert.equal(calls, 1);

    // AC (route-aware static fallback): the measured table is GATEWAY-route
    // scoped, so a failed official discovery serves NO official row — not the
    // gateway ids the official session would answer -32602 for. The picker
    // reports the fail-closed state instead of inventing an id.
    const fallback = new AgyProviderModels({
      listModels: async () => null,
      now: () => 0,
      homeDir: () => sandbox.home,
    });
    assert.deepEqual(await fallback.getSupportedModels(), { OPTIONS: [], DEFAULT: '' });
    assert.equal(fallback.lastCatalogSource(), 'fallback');
    assert.equal(fallback.catalogStatus(), 'catalog-unavailable');
  } finally {
    await sandbox.dispose();
  }
});

test('getCurrentActiveModel maps agy settings.json display name back to the model id', async () => {
  const sandbox = await createSandbox();
  try {
    const settingsPath = path.join(sandbox.home, '.gemini', 'antigravity-cli', 'settings.json');
    await mkdir(path.dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, JSON.stringify({ model: 'Gemini 4 Hydrogen (Low)' }));

    const models = new AgyProviderModels({
      listModels: async () => realModelsOutput,
      homeDir: () => sandbox.home,
    });
    assert.deepEqual(await models.getCurrentActiveModel(), { model: 'gemini-4-hydrogen-low' });

    await writeFile(settingsPath, JSON.stringify({}));
    assert.deepEqual(await models.getCurrentActiveModel(), { model: 'gemini-4-hydrogen-high' });
  } finally {
    await sandbox.dispose();
  }
});

test('MCP reads the user-level config and refuses a project scope rather than faking one', async () => {
  const sandbox = await createSandbox();
  try {
    const configPath = path.join(sandbox.home, '.gemini', 'config', 'mcp_config.json');
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(configPath, JSON.stringify({
      mcpServers: {
        quay: { command: 'node', args: ['/opt/quay.js', 'mcp'], disabled: false },
      },
    }));

    const mcp = new AgyMcpProvider(() => sandbox.home);
    const userServers = await mcp.listServersForScope('user');
    assert.equal(userServers.length, 1);
    assert.equal(userServers[0].provider, 'agy');
    assert.equal(userServers[0].name, 'quay');
    assert.equal(userServers[0].transport, 'stdio');
    assert.equal(userServers[0].command, 'node');
    assert.deepEqual(userServers[0].args, ['/opt/quay.js', 'mcp']);

    // agy does not read a project `.agents/mcp_config.json`; the scope is not
    // offered at all, so an upsert is refused instead of written somewhere dead.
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

    const written = await mcp.upsertServer({
      name: 'extra',
      scope: 'user',
      transport: 'stdio',
      command: 'node',
      args: ['/opt/extra.js'],
    });
    assert.equal(written.name, 'extra');
    const onDisk = JSON.parse(await readFile(configPath, 'utf8')) as Json;
    const servers = onDisk.mcpServers as Json;
    assert.ok(servers.extra);
  } finally {
    await sandbox.dispose();
  }
});

test('skills cover `.agents/skills`, installed plugins and the bundled builtin trees, all slash-addressed', async () => {
  const sandbox = await createSandbox();
  try {
    const workspace = path.join(sandbox.dir, 'workspace');
    const writeSkill = async (directory: string, name: string): Promise<void> => {
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name} description\n---\nbody\n`,
      );
    };

    // The four measured agent-skill style roots keep their layout; only the
    // command prefix changed from `$` to `/`.
    await writeSkill(path.join(workspace, '.agents', 'skills', 'workspace-skill'), 'workspace-skill');
    await writeSkill(path.join(sandbox.home, '.agents', 'skills', 'user-skill'), 'user-skill');
    // Installed plugin: the namespace is the plugin directory name.
    await writeSkill(
      path.join(sandbox.home, '.gemini', 'config', 'plugins', 'quay', 'skills', 'execute'),
      'execute',
    );
    // Bundled builtin tree: `native_swarm`'s front-matter name is `swarm`.
    await writeSkill(
      path.join(sandbox.home, '.gemini', 'antigravity-cli', 'builtin', 'skills', 'native_swarm'),
      'swarm',
    );
    // Bundled contrib tree.
    await writeSkill(
      path.join(
        sandbox.home,
        '.gemini',
        'antigravity-cli',
        'builtin',
        'contrib',
        'skills',
        'document_deliverables',
      ),
      'document_deliverables',
    );

    const previousHome = process.env.HOME;
    process.env.HOME = sandbox.home;
    try {
      const skills = await new AgySkillsProvider().listSkills({ workspacePath: workspace });
      const commands = skills.map((skill) => skill.command).sort();
      assert.deepEqual(commands, [
        '/document_deliverables',
        '/quay:execute',
        '/swarm',
        '/user-skill',
        '/workspace-skill',
      ]);
      assert.deepEqual(
        skills.filter((skill) => skill.command.startsWith('$')).map((skill) => skill.command),
        [],
        'agy commands are slash-addressed; no command may keep the old `$` prefix',
      );
      assert.equal(
        skills.find((skill) => skill.name === 'execute')?.pluginName,
        'quay',
        'a plugin skill names the plugin that ships it',
      );
      assert.equal(skills.find((skill) => skill.name === 'execute')?.scope, 'plugin');
      assert.equal(skills.find((skill) => skill.name === 'swarm')?.command, '/swarm');
      assert.equal(skills.find((skill) => skill.name === 'workspace-skill')?.provider, 'agy');
    } finally {
      if (previousHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previousHome;
      }
    }
  } finally {
    await sandbox.dispose();
  }
});

test('a malformed skill front matter is skipped with a located warning, never silently', async () => {
  const sandbox = await createSandbox();
  try {
    const workspace = path.join(sandbox.dir, 'workspace');
    const pluginSkillsRoot = path.join(
      sandbox.home,
      '.gemini',
      'config',
      'plugins',
      'quay',
      'skills',
    );
    const writeSkill = async (directory: string, content: string): Promise<void> => {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, 'SKILL.md'), content);
    };

    const validSkillPath = path.join(pluginSkillsRoot, 'execute', 'SKILL.md');
    await writeSkill(
      path.join(pluginSkillsRoot, 'execute'),
      '---\nname: execute\ndescription: execute description\n---\nbody\n',
    );
    // The unquoted `: ` in the description value makes js-yaml read it as the start of a
    // nested mapping. This is the shape that silently dropped
    // quay-webui-bootstrap-methodology from the menu before the fix.
    const malformedSkillPath = path.join(pluginSkillsRoot, 'broken-front-matter', 'SKILL.md');
    await writeSkill(
      path.join(pluginSkillsRoot, 'broken-front-matter'),
      [
        '---',
        'name: broken-front-matter',
        'description: Reference material (dual mandatory checks: mechanical threshold',
        '---',
        'body',
        '',
      ].join('\n'),
    );

    const previousHome = process.env.HOME;
    const warnings: string[] = [];
    const originalWarn = console.warn;
    process.env.HOME = sandbox.home;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    try {
      const skills = await new AgySkillsProvider().listSkills({ workspacePath: workspace });
      const commands = skills.map((skill) => skill.command).sort();
      assert.deepEqual(
        commands,
        ['/quay:execute'],
        'the malformed skill is skipped and the valid sibling still surfaces',
      );
      const executeSkill = skills.find((skill) => skill.name === 'execute');
      assert.equal(executeSkill?.scope, 'plugin', 'a valid plugin skill keeps its plugin scope');
      assert.equal(executeSkill?.pluginName, 'quay', 'a valid plugin skill keeps its plugin name');

      const locatedWarning = warnings.find(
        (line) => line.includes(malformedSkillPath)
          && line.includes('incomplete explicit mapping pair'),
      );
      assert.ok(
        locatedWarning,
        `expected a warning naming ${malformedSkillPath} and the parser error; saw: ${warnings.join(' | ')}`,
      );
      assert.ok(
        !warnings.some((line) => line.includes(validSkillPath)),
        'the valid skill must not be reported as skipped',
      );
    } finally {
      console.warn = originalWarn;
      if (previousHome === undefined) {
        delete process.env.HOME;
      } else {
        process.env.HOME = previousHome;
      }
    }
  } finally {
    await sandbox.dispose();
  }
});

test('transcript rows parse to prose, with tool output kept out of the conversation', () => {
  const rows = readFixtureRows();
  assert.ok(rows.length >= 6);

  const userRow = rows.find((row) => row.type === 'USER_INPUT');
  assert.ok(userRow);
  const userProse = readAgyTranscriptMessage(userRow);
  assert.equal(userProse?.role, 'user');
  assert.equal(userProse?.text, 'Reply with the single word: ok');
  assert.ok(!userProse?.text.includes('<USER_REQUEST>'));

  const assistantRow = rows.find((row) => row.type === 'PLANNER_RESPONSE' && typeof row.content === 'string');
  assert.ok(assistantRow);
  assert.equal(readAgyTranscriptMessage(assistantRow)?.role, 'assistant');

  // A call-only planner row and a GENERIC (tool output) row are not prose.
  const toolCallRow = rows.find((row) => row.type === 'PLANNER_RESPONSE' && Array.isArray(row.tool_calls));
  assert.ok(toolCallRow);
  assert.equal(readAgyTranscriptMessage(toolCallRow), null);
  const genericRow = rows.find((row) => row.type === 'GENERIC');
  assert.ok(genericRow);
  assert.equal(readAgyTranscriptMessage(genericRow), null);

  // The envelope extractor tolerates a bare prompt too.
  assert.equal(extractAgyUserRequest('<USER_REQUEST>\nhello\n</USER_REQUEST>'), 'hello');
  assert.equal(extractAgyUserRequest('plain prompt'), 'plain prompt');
});

test('fetchHistory normalizes the transcript into user/assistant/tool rows', async () => {
  await withDatabase(async (sandbox) => {
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });
    sessionsDb.createSession(
      'conv-history',
      'agy',
      workspace,
      'History session',
      undefined,
      undefined,
      TRANSCRIPT_FIXTURE,
    );

    const history = await new AgySessionsProvider().fetchHistory('conv-history');
    assert.ok(history.messages.length > 0);
    assert.ok(history.messages.some((message) => message.kind === 'text' && message.role === 'user'));
    assert.ok(history.messages.some((message) => message.kind === 'text' && message.role === 'assistant'));
    const toolUse = history.messages.find((message) => message.kind === 'tool_use');
    assert.ok(toolUse);
    assert.equal(toolUse.toolName, 'run_command');
    assert.ok(
      /total 231728/.test(toolUse.toolResult?.content ?? ''),
      'the tool output must be attached to the call that produced it',
    );
    assert.ok(
      history.messages.every((message) => !(message.content ?? '').includes('<USER_REQUEST>')),
      'the user envelope tags must be stripped from history content',
    );
  });
});

test('fetchHistory stamps one fork anchor per settled turn and keeps user rows edit-only', async () => {
  await withDatabase(async (sandbox) => {
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });
    // Two settled turns. The branch point is each turn's LAST assistant text
    // row; the user prompts keep only their edit anchor.
    const transcriptPath = path.join(sandbox.dir, 'fork-anchors.jsonl');
    const rows = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-14T10:00:00Z', content: '<USER_REQUEST>\nq1\n</USER_REQUEST>' },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-14T10:00:01Z', content: 'a1' },
      { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-14T10:00:02Z', content: '<USER_REQUEST>\nq2\n</USER_REQUEST>' },
      { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-14T10:00:03Z', content: 'a2' },
    ];
    await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
    sessionsDb.createSession('conv-fork-anchors', 'agy', workspace, 'Anchors', undefined, undefined, transcriptPath);

    const idle = await new AgySessionsProvider().fetchHistory('conv-fork-anchors');
    assert.deepEqual(
      idle.messages.filter((message) => message.forkAnchorId).map((message) => message.forkAnchorId),
      ['agy-assistant-1', 'agy-assistant-3'],
    );
    assert.ok(idle.messages.filter((message) => message.role === 'user').every(
      (message) => !message.forkAnchorId && Boolean(message.transcriptAnchorId),
    ));

    const running = await new AgySessionsProvider().fetchHistory('conv-fork-anchors', { running: true });
    assert.deepEqual(
      running.messages.filter((message) => message.forkAnchorId).map((message) => message.forkAnchorId),
      ['agy-assistant-1'],
      'the final turn is still running and must not be a branch point',
    );
  });
});

test('timestamps, workspace URIs and transcript path follow the measured shapes', () => {
  assert.equal(
    normalizeAgyTimestamp('2026-12-04 01:38:28.326116404+00:00'),
    '2026-12-04T01:38:28.326Z',
  );
  assert.equal(normalizeAgyTimestamp('not a date'), null);
  assert.deepEqual(
    decodeAgyWorkspaceUris('["file:///tmp/agy-probe-3","file:///tmp/other"]'),
    ['/tmp/agy-probe-3', '/tmp/other'],
  );
  assert.deepEqual(decodeAgyWorkspaceUris('nonsense'), []);

  const transcript = resolveAgyTranscriptPath('/home/u/.gemini/antigravity-cli/brain', 'abc');
  assert.equal(
    transcript,
    path.join('/home/u/.gemini/antigravity-cli/brain', 'abc', '.system_generated', 'logs', 'transcript_full.jsonl'),
  );
  assert.equal(conversationIdFromTranscriptPath(transcript), 'abc');
  // The compact transcript is not a history source.
  assert.equal(
    conversationIdFromTranscriptPath(transcript.replace('transcript_full.jsonl', 'transcript.jsonl')),
    null,
  );
});

test('the synchronizer indexes summaries-db conversations whose transcript exists', async () => {
  await withDatabase(async (sandbox) => {
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });

    const brainRoot = path.join(sandbox.home, '.gemini', 'antigravity-cli', 'brain');
    const conversationId = 'a2680c31-28cd-442b-8b93-a4cf52097285';
    const transcriptPath = resolveAgyTranscriptPath(brainRoot, conversationId);
    await mkdir(path.dirname(transcriptPath), { recursive: true });
    await writeFile(transcriptPath, `${JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-07T12:05:09Z',
      content: '<USER_REQUEST>\nIndexed prompt\n</USER_REQUEST>',
    })}\n`);

    const summariesDbPath = path.join(sandbox.home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
    const db = new Database(summariesDbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id text PRIMARY KEY,
        title text NOT NULL DEFAULT '',
        preview text NOT NULL DEFAULT '',
        step_count integer NOT NULL DEFAULT 0,
        last_modified_time datetime NOT NULL,
        workspace_uris text NOT NULL,
        status text NOT NULL DEFAULT '',
        project_id text NOT NULL DEFAULT '',
        app_data_dir text NOT NULL DEFAULT '',
        last_user_input_time datetime NOT NULL
      )
    `);
    db.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, step_count, last_modified_time,
        workspace_uris, status, project_id, app_data_dir, last_user_input_time
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      conversationId,
      'Indexed title',
      'preview',
      4,
      '2026-12-07 15:21:25.037077308+00:00',
      JSON.stringify([`file://${workspace}`]),
      'CASCADE_RUN_STATUS_IDLE',
      'default-cli-project',
      'antigravity-cli',
      '2026-12-07 15:21:18.939634853+00:00',
    );
    db.close();

    const synchronizer = new AgySessionSynchronizer({ summariesDbPath, brainRoot });
    const processed = await synchronizer.synchronize();
    assert.equal(processed, 1);

    const row = sessionsDb.getSessionByProviderSessionId(conversationId);
    assert.ok(row);
    assert.equal(row.provider, 'agy');
    assert.equal(row.custom_name, 'Indexed title');
    assert.equal(row.jsonl_path, transcriptPath);
    assert.equal(row.project_path, workspace);
  });
});

test('agy never reads a conversations/<id>.db; every .db path names the summaries index', async () => {
  const agyRoot = path.join(TEST_DIRECTORY, '..', 'list', 'agy');
  const files = await collectTypeScriptFiles(agyRoot);
  assert.ok(files.length > 0);

  // The history-edit storage transaction is the separately owned private-store
  // writer (gap-agy-direct-edit-storage-transaction): it must open the
  // conversation database to truncate it, so it sits explicitly outside this
  // read-facet invariant. Every read-path module still must not name it.
  const writeOwnerFile = /^agy-session-history-edit\./;
  for (const file of files) {
    if (writeOwnerFile.test(path.basename(file))) continue;
    const source = await readFile(file, 'utf8');
    assert.ok(
      !/conversations\/[^'"]*\.db/.test(source),
      `${path.relative(agyRoot, file)} must not read a conversations/*.db`,
    );
    for (const match of source.matchAll(/['"`]([^'"`]*\.db)['"`]/g)) {
      assert.equal(
        path.basename(match[1]),
        'conversation_summaries.db',
        `${path.relative(agyRoot, file)} names an unexpected database ${match[1]}`,
      );
    }
  }
});

test('the provider_models migration admits agy and preserves existing rows', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  const databasePath = path.join(sandbox.dir, 'legacy.db');
  try {
    // Build the pre-agy table shape by hand, with one Claude row, then let the
    // migration chain widen it.
    const legacy = new Database(databasePath);
    legacy.exec(`
      CREATE TABLE provider_models (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'cursor', 'codex', 'opencode')),
        model_id TEXT NOT NULL,
        model_name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        config_json TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(provider, model_id)
      )
    `);
    legacy.prepare(
      'INSERT INTO provider_models (provider, model_id, model_name) VALUES (?, ?, ?)',
    ).run('claude', 'legacy-model', 'Legacy Model');
    legacy.close();

    closeConnection();
    process.env.DATABASE_PATH = databasePath;
    await initializeDatabase();

    // The old row survived the rebuild...
    const claudeRows = providerModelsDb.listCustomProviderModels('claude');
    assert.equal(claudeRows.length, 1);
    assert.equal(claudeRows[0].modelId, 'legacy-model');

    // ...and the widened CHECK now accepts agy.
    const created = providerModelsDb.createCustomProviderModel('agy', {
      id: 'gemini-4-hydrogen-high',
      model: 'Gemini 4 Hydrogen (High)',
    });
    assert.equal(created.provider, 'agy');
    const agyRows = providerModelsDb.listCustomProviderModels('agy');
    assert.equal(agyRows.length, 1);
    assert.equal(agyRows[0].modelId, 'gemini-4-hydrogen-high');
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await sandbox.dispose();
  }
});

test('the sessions watcher observes the agy brain root', () => {
  const roots = resolveProviderWatchPaths();
  const agyRoot = roots.find((root) => root.provider === 'agy');
  assert.ok(agyRoot, 'the watcher must observe an agy root');
  assert.equal(
    agyRoot.rootPath,
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain'),
  );
});

test('conversation search returns agy transcript rows', async () => {
  await withDatabase(async (sandbox) => {
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });
    const transcriptPath = path.join(sandbox.dir, 'agy-search.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-07T12:05:09Z',
      content: '<USER_REQUEST>\nRelease planning for Antigravity\n</USER_REQUEST>',
    })}\n`);

    sessionsDb.createSession(
      'agy-search-conversation',
      'agy',
      workspace,
      'Antigravity search',
      '2026-12-07T12:05:09Z',
      '2026-12-07T12:05:09Z',
      transcriptPath,
    );

    const normalizedPath = normalizeComparablePath(transcriptPath);
    const result = await searchConversations(
      'planning',
      50,
      null,
      null,
      null,
      { scanFiles: async (_word, files) => new Set(files.map(() => normalizedPath)) },
    );

    assert.equal(result.results.length, 1);
    const session = result.results[0].sessions[0];
    assert.equal(session.provider, 'agy');
    assert.equal(session.matches[0].role, 'user');
    assert.ok(session.matches[0].snippet.includes('Release planning'));
  });
});

test('all twelve locale packs carry the agy copy', async () => {
  const localesRoot = path.join(TEST_DIRECTORY, '..', '..', '..', '..', 'src', 'modules', 'i18n', 'locales');
  const locales = (await readdir(localesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.equal(locales.length, 12, `expected 12 locale packs, got ${locales.join(', ')}`);

  for (const locale of locales) {
    const chat = JSON.parse(await readFile(path.join(localesRoot, locale, 'chat.json'), 'utf8')) as {
      messageTypes?: Record<string, string>;
    } & ReadyPromptChatPack;
    assert.equal(chat.messageTypes?.agy, 'Antigravity', `${locale} chat.json messageTypes.agy`);
    // The agy entry of the old per-provider map is what declared `{{provider}}` while the call site
    // passed only `model`, so the screen printed the placeholder. Read the shared template instead:
    // its token set must equal the call site's arguments, and it must render with the provider's
    // translated name — `Antigravity`, the same word `messageTypes.agy` carries here.
    readReadyPrompt(locale, chat, { providerName: 'Antigravity', model: 'v4.1flash' });

    const settings = JSON.parse(await readFile(path.join(localesRoot, locale, 'settings.json'), 'utf8')) as {
      agents?: { account?: Record<string, { description?: string }> };
      mcpServers?: { description?: Record<string, string> };
    };
    assert.ok(settings.agents?.account?.agy?.description, `${locale} settings.json account.agy`);
    assert.ok(settings.mcpServers?.description?.agy, `${locale} settings.json mcpServers.description.agy`);
  }
});

async function collectTypeScriptFiles(root: string): Promise<string[]> {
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
}
