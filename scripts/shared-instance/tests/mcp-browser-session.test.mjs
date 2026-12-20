#!/usr/bin/env node
// @ts-nocheck -- the criterion drives the sibling .mjs CLI and its exported pure
// functions; typing those signatures in JSDoc would restate the artifact contract
// without adding a reading. The real-run artifact is validated by the script itself
// and by the AC's own `--check-evidence` invocation.
/**
 * The isolated-MCP browser-session evidence checker is a gate, so it must be hard
 * to satisfy with a malformed or secret-bearing artifact. This criterion pins:
 *
 *   · a complete, redacted artifact passes;
 *   · the Reader/Writer/Owner matrix, 101 WebSocket handshake, grant lifecycle and
 *     handler-reached invariants are each REQUIRED (removing one reds the checker);
 *   · a raw ticket, cookie, CSRF value or other secret-shaped value reds it;
 *   · the CLI exit codes are 0 / 1 for a good / bad file;
 *   · the `### Result` parser reads the MCP browser_evaluate payload.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('../mcp-browser-session.mjs', import.meta.url));
const { checkEvidence, parseEvaluateResult } = await import(pathToFileURL(SCRIPT_PATH).href);

/** A complete artifact: every contract clause holds. */
function validArtifact() {
  const role = (name, overrides = {}) => ({
    role: name,
    session: { path: '/session/hbs-seeded-test-session', status: 200 },
    identity: { path: '/api/shared-instance/session', status: 200, role: name },
    reads: [{ path: '/api/projects', status: 200 }],
    writes: [
      { method: 'POST', path: '/api/projects/create-project', status: name === 'reader' ? 403 : 200, reachedHandler: name !== 'reader' },
      { method: 'PUT', path: '/api/user/drafts', status: name === 'reader' ? 403 : 200, reachedHandler: name !== 'reader' },
    ],
    ownerPage: { path: '/api/shared-instance/accounts', status: name === 'owner' ? 200 : 403 },
    ws: {
      opened: true,
      path: '/ws',
      status: 101,
      query: 'none',
      frameKind: name === 'reader' ? 'protocol_error' : 'chat.send.accepted',
      frameCode: name === 'reader' ? 'AUTHORIZATION_DENIED' : null,
    },
    ...overrides,
  });
  return {
    schemaVersion: 1,
    task: 'gap-shared-instance-headless-browser-session',
    generatedAt: '2026-12-20T00:00:00.000Z',
    buildSha: '4ce936de50efdb2afed03943990d01bd704ea693',
    probe: 'isolated-headless-mcp',
    database: { throwaway: true, productionData: false, seededSessionId: 'hbs-seeded-test-session' },
    mcp: {
      transport: 'stdio',
      serverName: 'Playwright',
      serverVersion: '1.67.0-alpha',
      toolNames: ['browser_navigate', 'browser_evaluate'],
      calls: [
        { name: 'initialize', ok: true },
        { name: 'tools/list', ok: true },
        { name: 'browser_navigate', ok: true },
        { name: 'browser_evaluate', ok: true },
      ],
    },
    session: { path: '/session/hbs-seeded-test-session', status: 200 },
    roles: [
      role('reader', {
        afterStatusChange: { readStatus: 401, wsOpened: false, unusedGrantExchange: 401 },
      }),
      role('writer', { afterRoleChange: { writeStatus: 403, wsFrameCode: 'AUTHORIZATION_DENIED' } }),
      role('owner'),
    ],
    grants: {
      expiresWithinMs: 900000,
      replayStatus: 401,
      revokedStatus: 401,
      expiredRefused: true,
      crossUserRevoke: false,
      revokeRouteStatus: 200,
    },
    invariants: { deniedWritesReachedHandlers: 0, foreignAccountsUnchanged: true, foreignSessionUnchanged: true },
    privateGrantFile: { mode: '0600', deleted: true },
    nodeProbes: { directSharedSessionWsOpened: true },
  };
}

function errorsOf(mutate) {
  const artifact = validArtifact();
  mutate?.(artifact);
  return checkEvidence(artifact);
}

test('a complete redacted artifact passes', () => {
  assert.deepEqual(errorsOf(), []);
});

test('the role matrix, WebSocket 101 and handler-reached invariants are required', () => {
  const cases = {
    'missing Owner': (artifact) => { artifact.roles = artifact.roles.slice(0, 2); },
    'Reader write reached the handler': (artifact) => { artifact.roles[0].writes[0].reachedHandler = true; },
    'Writer owner page allowed': (artifact) => { artifact.roles[1].ownerPage.status = 200; },
    'Owner account page refused': (artifact) => { artifact.roles[2].ownerPage.status = 403; },
    'WebSocket not 101': (artifact) => { artifact.roles[0].ws.status = 0; artifact.roles[0].ws.opened = false; },
    'Reader frame allowed': (artifact) => { artifact.roles[0].ws.frameCode = null; },
    'status change did not take effect': (artifact) => { artifact.roles[0].afterStatusChange.readStatus = 200; },
    'role change did not take effect': (artifact) => { artifact.roles[1].afterRoleChange.writeStatus = 200; },
    'replay accepted': (artifact) => { artifact.grants.replayStatus = 200; },
    'expiry not enforced': (artifact) => { artifact.grants.expiredRefused = false; },
    'grant too long-lived': (artifact) => { artifact.grants.expiresWithinMs = 16 * 60 * 1000; },
    'handler reached': (artifact) => { artifact.invariants.deniedWritesReachedHandlers = 1; },
    'foreign data touched': (artifact) => { artifact.invariants.foreignSessionUnchanged = false; },
    'ticket file not private': (artifact) => { artifact.privateGrantFile.mode = '0644'; },
    'MCP not Playwright': (artifact) => { artifact.mcp.serverName = 'fake'; },
    'browser tool never ran': (artifact) => { artifact.mcp.calls = [{ name: 'initialize', ok: true }]; },
    'session page wrong': (artifact) => { artifact.session.path = '/'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    assert.ok(errorsOf(mutate).length > 0, `${name} must red the checker`);
  }
});

test('a secret-shaped key or value reds the checker', () => {
  for (const mutate of [
    (artifact) => { artifact.ticket = 'raw-ticket'; },
    (artifact) => { artifact.roles[0].csrfToken = 'abc'; },
    (artifact) => { artifact.note = 'cp_shared_session=abc.def'; },
    (artifact) => { artifact.roles[0].note = 'x-csrf-token: deadbeef'; },
    (artifact) => { artifact.note = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOjF9.signature'; },
    (artifact) => { artifact.roles[0].authorization = 'Bearer abcdefghij'; },
  ]) {
    assert.ok(errorsOf(mutate).some((error) => /forbidden key|secret-shaped/.test(error)), 'a secret must red the checker');
  }
});

test('--check-evidence exits 0 for a good file and 1 for a bad one', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hbs-evidence-test-'));
  try {
    const good = path.join(directory, 'good.json');
    await writeFile(good, JSON.stringify(validArtifact()));
    const goodRun = execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', good], { encoding: 'utf8' });
    assert.match(goodRun, /evidence ok: mcp=Playwright roles=3 ws=101/);

    const bad = path.join(directory, 'bad.json');
    const broken = validArtifact();
    broken.roles[0].writes[0].status = 200;
    await writeFile(bad, JSON.stringify(broken));
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', bad], { encoding: 'utf8' }),
      (error) => error.status === 1 && /reader/.test(String(error.stderr)),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the MCP browser_evaluate result block parses to the probe object', () => {
  const response = {
    result: {
      content: [{
        type: 'text',
        text: '### Result\n{\n  "identity": {\n    "status": 200,\n    "role": "writer"\n  }\n}\n### Ran Playwright code\n```js\nawait page.evaluate(...);\n```',
      }],
    },
  };
  assert.deepEqual(parseEvaluateResult(response), { identity: { status: 200, role: 'writer' } });
  assert.throws(() => parseEvaluateResult({ result: { content: [{ type: 'text', text: 'no block' }] } }));
});

test('the runner takes the ticket from a private file, never argv or the environment', () => {
  const source = execFileSync('sed', ['-n', '1,80p', SCRIPT_PATH], { encoding: 'utf8' });
  const whole = execFileSync('cat', [SCRIPT_PATH], { encoding: 'utf8' });
  assert.match(source, /--grant-file|--acceptance/);
  assert.match(whole, /mode: 0o600/);
  assert.match(whole, /x-browser-session-ticket/);
  assert.ok(!/console\.log\([^)]*(ticket|csrf)/i.test(whole), 'the runner must not print a ticket or CSRF value');
  assert.ok(!/process\.stdout\.write\([^)]*(ticket|csrf)/i.test(whole), 'the runner must not write a ticket or CSRF value to stdout');
});
