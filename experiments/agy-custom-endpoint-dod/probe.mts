/**
 * AC-485 DoD probe — the shipping agy custom-endpoint path, the real `agy` 1.5.25 binary and a
 * real local Gemini-compatible HTTP endpoint. See README.md for the reading.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { createAgyCustomEndpointSource } = await import(`${REPO}/server/modules/settings/agy-custom-endpoint.settings.ts`);
const { agyCustomEndpointEnvironment, agyResidentLaunchFacts } = await import(`${REPO}/server/modules/providers/list/agy/host/agy-resident-launch.ts`);
const { AgyAcpConnection } = await import(`${REPO}/server/modules/providers/list/agy/acp/agy-acp-connection.ts`);
const { AgyAcpClient } = await import(`${REPO}/server/modules/providers/list/agy/acp/agy-acp-client.ts`);

const SECRET = 'dod-secret-key-789';
const root = mkdtempSync(path.join(tmpdir(), 'agy-m4-dod-'));
const home = path.join(root, 'home');
const ws = path.join(root, 'ws');
const settingsPath = path.join(home, '.config', 'cloudpit', 'agy-custom-endpoint.json');
const agySettingsPath = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
mkdirSync(ws, { recursive: true });
mkdirSync(path.dirname(agySettingsPath), { recursive: true });
writeFileSync(agySettingsPath, JSON.stringify({ model: 'Gemini 4 Hydrogen (High)', trustedWorkspaces: [ws] }));
writeFileSync(path.join(ws, 'hello.txt'), 'AGY_M4_FILE_CONTENT\n');

/** 'text' answers text; 'tool' answers one run_command call first, then the final text. */
let mode = 'text';
const requests = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    requests.push({ url: req.url, apiKey: req.headers['x-goog-api-key'], body });
    if (!String(req.url).includes('streamGenerateContent')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":{"code":404,"message":"not found"}}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (mode === 'tool' && !body.includes('functionResponse') && String(req.url).includes('pro-preview')) {
      const chunk = {
        candidates: [{
          content: {
            role: 'model',
            parts: [{
              functionCall: {
                name: 'run_command',
                args: { CommandLine: 'echo AGY_M4_STEP_ONE', toolSummary: 'Echo the M4 marker', WaitMsBeforeAsync: 0 },
              },
            }],
          },
          finishReason: 'STOP',
        }],
      };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.end();
      return;
    }
    const text = mode === 'tool' ? 'TOOL_ROUNDTRIP_DONE' : 'PONG_FROM_MOCK';
    res.write(`data: ${JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 },
    })}\n\n`);
    res.end();
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const reading = { baseUrl, settings: null, launchEnv: null, agySettings: null, acp: null, turn1: null, turn2: null, headless: null };
try {
  const source = createAgyCustomEndpointSource({ settingsPath, agySettingsPath, homeDir: home });
  const saved = await source.write({
    endpoint: {
      id: 'gemini',
      enabled: true,
      modelProvider: 'gemini',
      baseUrl,
      modelName: 'v41',
      secretFile: '',
      customModels: { v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash' } },
    },
    secret: SECRET,
    expectedVersion: 'missing',
  });
  reading.settings = {
    secretSet: saved.secret.set,
    masked: saved.secret.masked,
    secretFileMode: (await import('node:fs')).statSync(
      path.join(home, '.config', 'cloudpit', 'agy.secrets', 'gemini.key'),
    ).mode & 0o777,
    cloudpitDocumentContainsSecret: readFileSync(settingsPath, 'utf8').includes(SECRET),
  };
  reading.agySettings = JSON.parse(readFileSync(agySettingsPath, 'utf8'));

  const endpointEnv = agyCustomEndpointEnvironment({ env: { AGY_CUSTOM_ENDPOINT_SETTINGS_PATH: settingsPath, HOME: home }, homeDir: home });
  const launch = agyResidentLaunchFacts({ cwd: ws }, { endpointEnv });
  reading.launchEnv = {
    GEMINI_API_KEY: launch.env.GEMINI_API_KEY === SECRET ? '<secret-match>' : '<mismatch>',
    GOOGLE_GEMINI_BASE_URL: launch.env.GOOGLE_GEMINI_BASE_URL,
  };

  const isolatedEnv = { ...launch.env, HOME: home };
  mode = 'text';
  const before3 = requests.length;
  const headless = await new Promise((resolve) => {
    const child = spawn(launch.command, ['-p', 'Reply with the word PONG.', '--model', saved.endpoint.modelName, '--output-format', 'json'], {
      cwd: ws,
      env: isolatedEnv,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
  });
  reading.headless = {
    exitCode: headless.code,
    status: (() => { try { return JSON.parse(headless.out).status; } catch { return null; } })(),
    sawText: headless.out.includes('PONG_FROM_MOCK'),
    requests: requests.slice(before3).map((request) => ({ url: request.url, keyMatched: request.apiKey === SECRET })),
    stderrTail: headless.err.split('\n').slice(-2).join('\n'),
  };

  const connection = new AgyAcpConnection({ launch: { command: launch.command, args: launch.args, cwd: launch.cwd, env: isolatedEnv } });
  const client = new AgyAcpClient(connection);
  const updates = [];
  const permissions = [];
  client.onUpdate(({ update }) => updates.push(JSON.stringify(update)));
  client.onPermissionRequest((id, request) => {
    permissions.push({ id, tool: request.toolCall?.name, title: request.toolCall?.title });
    client.respondPermission(id, 'allow');
  });
  try {
    await client.initialize();
    const session = await client.newSession({ cwd: ws });
    reading.acp = {
      pid: client.pid,
      sessionId: session.sessionId,
      currentModelId: session.models?.currentModelId,
      availableModels: (session.models?.availableModels ?? []).map((model) => model.modelId),
    };
    const before1 = requests.length;
    const turn1 = await client.prompt({ sessionId: session.sessionId, text: 'Reply with the word PONG.' });
    reading.turn1 = {
      stopReason: turn1.stopReason,
      sawText: updates.join(' ').includes('PONG_FROM_MOCK'),
      requests: requests.slice(before1).map((request) => ({ url: request.url, keyMatched: request.apiKey === SECRET })),
    };

    mode = 'tool';
    const before2 = requests.length;
    const turn2 = await client.prompt({ sessionId: session.sessionId, text: 'Run the shell command echo AGY_M4_STEP_ONE and report its output.' });
    const updateText = updates.slice(-40).join(' ');
    reading.turn2 = {
      stopReason: turn2.stopReason,
      permissions,
      toolCompleted: updateText.includes('"status":"completed"'),
      sawFinal: updateText.includes('TOOL_ROUNDTRIP_DONE'),
      requests: requests.slice(before2).map((request) => ({
        url: request.url,
        keyMatched: request.apiKey === SECRET,
        hasFunctionResponse: request.body.includes('functionResponse'),
      })),
    };
    await client.closeSession(session.sessionId).catch(() => {});
  } finally {
    await connection.close().catch(() => {});
  }

} catch (failure) {
  reading.error = failure instanceof Error ? failure.stack : String(failure);
} finally {
  server.close();
  // Redact the secret from every reading before printing.
  console.log(JSON.stringify(reading, null, 2).split(SECRET).join('<secret>'));
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
}
