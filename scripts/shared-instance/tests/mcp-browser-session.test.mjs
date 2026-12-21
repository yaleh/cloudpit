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
 *
 * The live-origin half (gap-shared-instance-live-mcp-browser-session, redesigned by
 * gap-shared-instance-mcp-device-flow) additionally pins:
 *
 *   · the `--live` CLI contract (exact https origin + /session/<id> validation,
 *     unknown/untrusted-origin rejection, isolated profile, unchanged acceptance);
 *   · the runner polls the PUBLIC HTTPS origin (no loopback intake, no SSH tunnel)
 *     and stays pending past 120 seconds, respecting `slow_down` and a bounded expiry;
 *   · public inspection is read-only by default (safe methods proceed, every non-safe
 *     request and mutating frame is refused before dispatch, zero live writes);
 *   · a redacted device-flow artifact passes while every corrupted variant reds,
 *     including a loopback-intake or unconfirmed-write artifact;
 *   · a real live-mode integration over an HTTPS throwaway-DB origin: Reader/Writer/
 *     Owner each start a device request, approve it from their own signed-in browser,
 *     and drive an actual Playwright MCP handshake + tool call against the selected
 *     origin, matching the approving role with no credential in the URL or evidence.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('../mcp-browser-session.mjs', import.meta.url));
const PERSIST_PROFILE_PATH = fileURLToPath(new URL('../persistent-profile.mjs', import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');
const PASSWORD = 'hbs-throwaway-password';
const LIVE_SESSION_ID = 'hbs-live-seeded-session';
const PERSIST_TASK_ID = 'gap-shared-instance-mcp-persistent-profile-remembered-session';
const {
  checkEvidence,
  checkLiveEvidence,
  checkPersistProfileEvidence,
  parseEvaluateResult,
  normalizeLiveOrigin,
  normalizeSessionPath,
  evaluateRequestPolicy,
  evaluateFramePolicy,
  awaitDeviceTicket,
  exchangeTicketFile,
  createMcpClient,
  findChromium,
  findPlaywrightMcp,
  runLiveSession,
} = await import(pathToFileURL(SCRIPT_PATH).href);
const { injectSessionCookie, profileLockIsLive, PROFILE_IN_USE } = await import(pathToFileURL(PERSIST_PROFILE_PATH).href);
const { chromium } = await import('playwright');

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

// ───────────────────────────── live CLI contract ─────────────────────────────

test('the exact https origin is validated and untrusted targets are rejected', () => {
  assert.equal(normalizeLiveOrigin('https://cloudpit.example.com'), 'https://cloudpit.example.com');
  assert.equal(normalizeLiveOrigin('https://127.0.0.1:8443'), 'https://127.0.0.1:8443');
  assert.equal(normalizeLiveOrigin('https://localhost:8443/'), 'https://localhost:8443');
  for (const bad of [
    'http://cloudpit.example.com',
    'https://user:pass@cloudpit.example.com',
    'https://cloudpit.example.com/path',
    'https://cloudpit.example.com?x=1',
    'https://cloudpit.example.com#frag',
    'https://intranet',
    'https://0.0.0.0',
    'ftp://cloudpit.example.com',
    'not a url',
    '',
  ]) {
    assert.throws(() => normalizeLiveOrigin(bad), `${JSON.stringify(bad)} must be rejected`);
  }
});

test('the /session/<id> path is exact (no query, fragment or extra segment)', () => {
  assert.equal(normalizeSessionPath('/session/abc-123_XYZ'), '/session/abc-123_XYZ');
  for (const bad of ['/session/', '/session/a/b', '/session/a?x=1', '/session/a#y', 'session/a', '/', '', null]) {
    assert.throws(() => normalizeSessionPath(bad), `${JSON.stringify(bad)} must be rejected`);
  }
});

test('public inspection is read-only by default and opt-in is per exact method+path', () => {
  for (const method of ['GET', 'HEAD', 'OPTIONS']) {
    assert.deepEqual(evaluateRequestPolicy(method, '/api/projects', []), { allowed: true, readOnly: true });
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.deepEqual(evaluateRequestPolicy(method, '/api/projects', []), { allowed: false, reason: 'read-only-default' });
  }
  assert.deepEqual(evaluateRequestPolicy('POST', '/api/x', ['POST /api/x']), { allowed: true, readOnly: false, confirmed: true });
  // A different path or a different method is still refused.
  assert.equal(evaluateRequestPolicy('POST', '/api/y', ['POST /api/x']).allowed, false);
  assert.equal(evaluateRequestPolicy('PUT', '/api/x', ['POST /api/x']).allowed, false);
  assert.equal(evaluateRequestPolicy('POST /api/x', '/api/x', []).allowed, false);

  assert.deepEqual(evaluateFramePolicy('chat.subscribe', []), { allowed: true, readOnly: true });
  assert.deepEqual(evaluateFramePolicy('activity.subscribe', []), { allowed: true, readOnly: true });
  assert.deepEqual(evaluateFramePolicy('chat.send', []), { allowed: false, reason: 'read-only-default' });
  assert.deepEqual(evaluateFramePolicy('chat.send', ['chat.send']), { allowed: true, readOnly: false, confirmed: true });
});

test('the --live CLI needs an https origin and a /session/<id> path', () => {
  assert.throws(
    () => execFileSync(process.execPath, [SCRIPT_PATH, '--live'], { encoding: 'utf8' }),
    (error) => error.status === 2 && /--origin/.test(String(error.stderr)),
  );
  assert.throws(
    () => execFileSync(process.execPath, [SCRIPT_PATH, '--live', '--origin', 'https://example.com'], { encoding: 'utf8' }),
    (error) => error.status === 2 && /--session-path/.test(String(error.stderr)),
  );
  assert.throws(
    () => execFileSync(process.execPath, [SCRIPT_PATH, '--live', '--origin', 'http://example.com', '--session-path', '/session/a'], { encoding: 'utf8' }),
    (error) => error.status === 1 && /https/.test(String(error.stderr)),
  );
  assert.throws(
    () => execFileSync(process.execPath, [SCRIPT_PATH, '--live', '--origin', 'https://example.com', '--session-path', '/bad'], { encoding: 'utf8' }),
    (error) => error.status === 1 && /session path/.test(String(error.stderr)),
  );
  const help = execFileSync(process.execPath, [SCRIPT_PATH, '--help'], { encoding: 'utf8' });
  assert.match(help, /--acceptance/);
  assert.match(help, /--check-evidence/);
  assert.match(help, /--live/);
});

// ───────────────────────────── device-flow live evidence ─────────────────────────────

const DEVICE_TASK_ID = 'gap-shared-instance-mcp-device-flow';
const DEVICE_PROBE = 'device-flow';
const DEVICE_ORIGIN = 'https://127.0.0.1:8443';

function validDeviceArtifact(role = 'writer') {
  return {
    schemaVersion: 1,
    task: DEVICE_TASK_ID,
    probe: DEVICE_PROBE,
    generatedAt: '2026-12-21T00:00:00.000Z',
    buildSha: '4ce936de50efdb2afed03943990d01bd704ea693',
    origin: DEVICE_ORIGIN,
    database: { throwaway: true, productionData: false, seededSessionId: LIVE_SESSION_ID },
    mcp: {
      transport: 'stdio',
      serverName: 'Playwright',
      serverVersion: '1.67.0-alpha',
      isolated: true,
      flags: ['--headless', '--isolated', '--ignore-https-errors'],
      toolNames: ['browser_navigate', 'browser_evaluate'],
      calls: [
        { name: 'initialize', ok: true },
        { name: 'tools/list', ok: true },
        { name: 'browser_navigate', ok: true },
        { name: 'browser_evaluate', ok: true },
      ],
    },
    session: { path: `/session/${LIVE_SESSION_ID}`, status: 200 },
    identity: { path: '/api/shared-instance/session', status: 200, role },
    grant: { role },
    deviceFlow: {
      transport: 'https-polling',
      verificationUri: `${DEVICE_ORIGIN}/device`,
      loopbackIntake: false,
      sshTunnelRequired: false,
      approvedOnce: true,
      polls: 2,
      slowDownResponses: 0,
      intervalMs: 5_000,
      readOnlyDefault: true,
      requestedMutations: [],
      requestedFrames: [],
      mutationsConfirmed: 'none',
    },
    readOnly: {
      default: true,
      safe: [
        { method: 'GET', path: '/api/projects', status: 200, blocked: false },
        { method: 'HEAD', path: '/api/projects', status: 403, blocked: false },
        { method: 'OPTIONS', path: '/api/projects', status: 403, blocked: false },
      ],
      blocked: [
        { method: 'POST', path: '/api/projects/create-project', reason: 'read-only-default' },
        { method: 'PUT', path: '/api/user/drafts', reason: 'read-only-default' },
        { method: 'PATCH', path: '/api/shared-instance/accounts/1/role', reason: 'read-only-default' },
        { method: 'DELETE', path: '/api/shared-instance/browser-session/grants/1', reason: 'read-only-default' },
      ],
      executedWrites: [],
      writesReachedHandler: 0,
    },
    ws: {
      path: '/ws',
      status: 101,
      query: 'none',
      allowedFrameSent: true,
      blockedFrames: [{ type: 'chat.send', reason: 'read-only-default' }],
    },
    credentialHygiene: {
      argv: true,
      env: true,
      stdout: true,
      stderr: true,
      mcpCalls: true,
      logs: true,
      evidence: true,
    },
    privateFile: { mode: '0600', removed: true },
    cleanup: { profileRemoved: true, tempRootRemoved: true },
  };
}

function deviceErrorsOf(mutate) {
  const artifact = validDeviceArtifact();
  mutate?.(artifact);
  return checkLiveEvidence(artifact);
}

test('a complete redacted device-flow artifact passes', () => {
  assert.deepEqual(deviceErrorsOf(), []);
});

test('a declared write opt-in passes only with explicit current-run confirmation', () => {
  const confirmed = validDeviceArtifact();
  confirmed.deviceFlow.requestedMutations = ['DELETE /api/shared-instance/browser-session/grants/1'];
  confirmed.deviceFlow.mutationsConfirmed = 'explicit-user-approval';
  assert.deepEqual(checkLiveEvidence(confirmed), []);
  const unconfirmed = validDeviceArtifact();
  unconfirmed.deviceFlow.requestedMutations = ['DELETE /api/shared-instance/browser-session/grants/1'];
  assert.ok(checkLiveEvidence(unconfirmed).some((error) => /mutationsConfirmed/.test(error)));
});

test('every device-flow invariant is required', () => {
  const cases = {
    'wrong task': (artifact) => { artifact.task = 'gap-shared-instance-live-mcp-browser-session'; },
    'wrong probe': (artifact) => { artifact.probe = 'live-origin'; },
    'non-throwaway database': (artifact) => { artifact.database.throwaway = false; },
    'production data': (artifact) => { artifact.database.productionData = true; },
    'non-https origin': (artifact) => { artifact.origin = 'http://127.0.0.1:8443'; },
    'MCP not Playwright': (artifact) => { artifact.mcp.serverName = 'fake'; },
    'MCP not isolated': (artifact) => { artifact.mcp.isolated = false; },
    'MCP flags missing isolated': (artifact) => { artifact.mcp.flags = ['--headless']; },
    'failed MCP call': (artifact) => { artifact.mcp.calls[0].ok = false; },
    'missing browser tool': (artifact) => { artifact.mcp.calls = [{ name: 'initialize', ok: true }]; },
    'session not 200': (artifact) => { artifact.session.status = 401; },
    'identity not 200': (artifact) => { artifact.identity.status = 401; },
    'role mismatch': (artifact) => { artifact.identity.role = 'reader'; },
    'read-only disabled': (artifact) => { artifact.readOnly.default = false; },
    'safe method blocked': (artifact) => { artifact.readOnly.safe[0].blocked = true; },
    'safe GET not 200': (artifact) => { artifact.readOnly.safe[0].status = 403; },
    'missing blocked method': (artifact) => { artifact.readOnly.blocked = artifact.readOnly.blocked.slice(0, 3); },
    'write executed': (artifact) => { artifact.readOnly.executedWrites = [{ method: 'POST', path: '/api/projects/create-project', status: 200 }]; },
    'write reached handler': (artifact) => { artifact.readOnly.writesReachedHandler = 1; },
    'WS not 101': (artifact) => { artifact.ws.status = 0; },
    'WS token in query': (artifact) => { artifact.ws.query = 'present'; },
    'read frame not permitted': (artifact) => { artifact.ws.allowedFrameSent = false; },
    'mutating frame not blocked': (artifact) => { artifact.ws.blockedFrames = []; },
    'transport not https polling': (artifact) => { artifact.deviceFlow.transport = 'loopback'; },
    'loopback intake': (artifact) => { artifact.deviceFlow.loopbackIntake = true; },
    'SSH tunnel required': (artifact) => { artifact.deviceFlow.sshTunnelRequired = true; },
    'approval not once': (artifact) => { artifact.deviceFlow.approvedOnce = false; },
    'no polls': (artifact) => { artifact.deviceFlow.polls = 0; },
    'slow_down count missing': (artifact) => { delete artifact.deviceFlow.slowDownResponses; },
    'poll interval too fast': (artifact) => { artifact.deviceFlow.intervalMs = 500; },
    'device read-only default off': (artifact) => { artifact.deviceFlow.readOnlyDefault = false; },
    'verification URI not https': (artifact) => { artifact.deviceFlow.verificationUri = 'http://127.0.0.1:8443/device'; },
    'verification URI other origin': (artifact) => { artifact.deviceFlow.verificationUri = 'https://evil.example/device'; },
    'verification URI carries the user code': (artifact) => { artifact.deviceFlow.verificationUri = `${DEVICE_ORIGIN}/device?user-code=ABCD-EFGH`; },
    'legacy intake section': (artifact) => { artifact.intake = { host: '127.0.0.1' }; },
    'safe method as an opt-in': (artifact) => { artifact.deviceFlow.requestedMutations = ['GET /api/projects']; },
    'unconfirmed frame opt-in': (artifact) => { artifact.deviceFlow.requestedFrames = ['chat.send']; },
    'secret in argv': (artifact) => { artifact.credentialHygiene.argv = false; },
    'private file not private': (artifact) => { artifact.privateFile.mode = '0644'; },
    'private file not removed': (artifact) => { artifact.privateFile.removed = false; },
    'profile not removed': (artifact) => { artifact.cleanup.profileRemoved = false; },
    'temp root not removed': (artifact) => { artifact.cleanup.tempRootRemoved = false; },
    'user-specific content': (artifact) => { artifact.username = 'alice'; },
    'secret-shaped value': (artifact) => { artifact.note = 'cp_shared_session=abc.def'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    assert.ok(deviceErrorsOf(mutate).length > 0, `${name} must red the device-flow checker`);
  }
});

test('--check-evidence exits 0 for a good device-flow file and 1 for a corrupted one', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hbs-device-evidence-test-'));
  try {
    const good = path.join(directory, 'good.json');
    await writeFile(good, JSON.stringify(validDeviceArtifact()));
    const goodRun = execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', good], { encoding: 'utf8' });
    assert.match(goodRun, /device-flow evidence ok: origin=https:\/\/127\.0\.0\.1:8443 role=writer/);

    const bad = path.join(directory, 'bad.json');
    const broken = validDeviceArtifact();
    broken.deviceFlow.loopbackIntake = true;
    await writeFile(bad, JSON.stringify(broken));
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', bad], { encoding: 'utf8' }),
      (error) => error.status === 1 && /loopbackIntake/.test(String(error.stderr)),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ───────────────────────────── runner polling behavior ─────────────────────────────

function jsonAnswer(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A fake clock the poller's injected seams read; sleeping advances it. */
function fakeClock(start = 0) {
  let value = start;
  return {
    now: () => value,
    sleep: async (ms) => { value += ms; },
    advance: (ms) => { value += ms; },
  };
}

test('pending authorization stays pending past 120 seconds, respects slow_down, then retrieves one ticket', async () => {
  const clock = fakeClock();
  const originalFetch = globalThis.fetch;
  let polls = 0;
  globalThis.fetch = async (url) => {
    assert.equal(url, `${DEVICE_ORIGIN}/api/shared-instance/device/token`);
    polls += 1;
    if (polls <= 25) return jsonAnswer(400, { success: false, error: { code: 'authorization_pending' } });
    if (polls === 26) return jsonAnswer(400, { success: false, error: { code: 'slow_down' }, interval: 10 });
    assert.ok(clock.now() > 120_000, 'the approved poll must land after the old two-minute intake budget');
    return jsonAnswer(200, { success: true, ticket: 't'.repeat(43), role: 'writer', expiresAt: clock.now() + 600_000 });
  };
  try {
    const result = await awaitDeviceTicket({
      origin: DEVICE_ORIGIN,
      deviceCode: 'd'.repeat(43),
      intervalMs: 5_000,
      expiresIn: 600,
      now: clock.now,
      sleep: clock.sleep,
    });
    assert.equal(result.ticket, 't'.repeat(43));
    assert.equal(result.polls, 27);
    assert.equal(result.slowDowns, 1);
    assert.ok(clock.now() > 120_000);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a denied or expired device request terminates with a stable outcome and no ticket', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => jsonAnswer(400, { success: false, error: { code: 'access_denied' } });
    await assert.rejects(
      awaitDeviceTicket({ origin: DEVICE_ORIGIN, deviceCode: 'd'.repeat(43), intervalMs: 5_000, expiresIn: 600 }),
      /denied/,
    );

    globalThis.fetch = async () => jsonAnswer(400, { success: false, error: { code: 'expired_token' } });
    await assert.rejects(
      awaitDeviceTicket({ origin: DEVICE_ORIGIN, deviceCode: 'd'.repeat(43), intervalMs: 5_000, expiresIn: 600 }),
      /expired/,
    );

    // The runner's own overall expiry is bounded: a server that never answers ends the wait.
    const clock = fakeClock();
    globalThis.fetch = async () => jsonAnswer(400, { success: false, error: { code: 'authorization_pending' } });
    await assert.rejects(
      awaitDeviceTicket({ origin: DEVICE_ORIGIN, deviceCode: 'd'.repeat(43), intervalMs: 5_000, expiresIn: 10, now: clock.now, sleep: clock.sleep }),
      /configured expiry/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an untrusted target is refused before any exchange', () => {
  assert.throws(() => normalizeLiveOrigin('https://intranet'));
  assert.throws(() => normalizeLiveOrigin('http://127.0.0.1:8443'));
});

test('a 0600 ticket file is deleted even when the exchange refuses it', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hbs-ticket-delete-'));
  const server = http.createServer((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ success: false }));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const file = path.join(directory, 'ticket');
    await writeFile(file, 'x'.repeat(43), { mode: 0o600 });
    const result = await exchangeTicketFile(base, file);
    assert.equal(result.status, 401);
    assert.equal(result.mode, '0600');
    assert.throws(() => readFileSync(file), /ENOENT/);
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// ───────────────────────── live-mode integration (HTTPS + throwaway DB) ─────────────────────────

function makeCert(directory) {
  const key = path.join(directory, 'key.pem');
  const cert = path.join(directory, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  ], { stdio: 'ignore' });
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/** The shipped composition over HTTPS with a throwaway DB and instrumented handlers. */
async function buildHttpsOrigin() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'hbs-live-origin-'));
  process.env.NODE_ENV = 'test';
  process.env.SHARED_INSTANCE = '1';
  process.env.SHARED_INSTANCE_SESSION_SECRET = 'mcp-browser-session-test-origin-secret';
  process.env.DATABASE_PATH = path.join(tempRoot, 'auth.db');
  process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = 'false';
  // The throwaway origin is HTTPS with a self-signed cert; every in-process fetch
  // (the test's login/grant AND the runner's exchange) must trust it for this run.
  const previousTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  const { register } = await import('tsx/esm/api');
  register({ tsconfig: path.join(ROOT, 'server/tsconfig.json') });
  const express = (await import('express')).default;
  const database = await import(pathToFileURL(path.join(ROOT, 'server/modules/database/index.js')).href);
  await database.initializeDatabase();
  const wiring = await import(pathToFileURL(path.join(ROOT, 'server/modules/auth/shared-instance-rest-wiring.js')).href);
  const wsWiring = await import(pathToFileURL(path.join(ROOT, 'server/websocket-wiring.js')).href);

  const counters = { safe: 0, createProject: 0, draftSave: 0, rolePatch: 0, grantDelete: 0, chatSend: 0 };
  const app = express();
  app.use((request, _response, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) counters.safe += 1;
    next();
  });
  app.use(express.json());
  const wires = wiring.mountSharedInstanceRestGate(app);
  if (wires === null) throw new Error('shared-instance wiring did not mount');

  const BOOTSTRAP = { userId: 'hbs-live-provisioner', role: 'owner', authMethod: 'session' };
  for (const role of ['reader', 'writer', 'owner']) {
    await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role });
  }
  const projectPath = path.join(tempRoot, 'project');
  await mkdir(projectPath, { recursive: true });
  const nowIso = new Date().toISOString();
  database.sessionsDb.createSession(LIVE_SESSION_ID, 'claude', projectPath, 'Live seeded session', nowIso, nowIso, null);

  app.get('/api/projects', (_request, response) => response.json({ success: true }));
  app.post('/api/projects/create-project', (_request, response) => { counters.createProject += 1; response.json({ success: true }); });
  app.put('/api/user/drafts', (_request, response) => { counters.draftSave += 1; response.json({ success: true }); });
  app.patch('/api/shared-instance/accounts/:userId/role', (_request, response) => { counters.rolePatch += 1; response.json({ success: true }); });
  app.delete('/api/shared-instance/browser-session/grants/:grantId', (_request, response) => { counters.grantDelete += 1; response.json({ success: true }); });
  app.get('/session/:sessionId', (request, response) => {
    const row = database.sessionsDb.getSessionById(request.params.sessionId);
    if (row === null) { response.status(404).type('text/plain').send('no such session'); return; }
    response.type('html').send(`<!doctype html><meta charset="utf-8"><title>session</title><main><h1>${row.session_id}</h1></main>`);
  });

  const { key, cert } = makeCert(tempRoot);
  const server = https.createServer({ key, cert }, app);
  const control = {
    send: async () => {
      counters.chatSend += 1;
      return { ok: true, runId: 'hbs-live', queued: false, queuedMessageUuid: null, completion: Promise.resolve({ started: true, error: null }) };
    },
    abort: async () => ({ ok: true, aborted: true }),
    cancelQueued: async () => 'withdrawn',
  };
  wsWiring.createWebsocketComposition({
    server,
    serverSettings: { cockpit: { enabled: false } },
    chatControl: control,
    uiNavigations: {},
    cockpitHub: {},
    voiceRealtime: () => {},
    resolveSharedInstance: () => wires,
  }).compose();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `https://127.0.0.1:${server.address().port}`;
  return {
    origin,
    counters,
    close: async () => {
      await new Promise((resolve) => server.close(() => resolve()));
      database.closeConnection();
      if (previousTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTls;
      await rm(tempRoot, { recursive: true, force: true });
    },
  };
}

async function login(origin, username) {
  const response = await fetch(`${origin}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  if (response.status !== 200) throw new Error(`login ${username} answered ${response.status}: ${await response.text()}`);
  const body = await response.json();
  const raw = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie') ?? '';
  return { cookie: raw.split(';')[0], csrf: body.csrfToken, role: body.role };
}

/** Approves a device request from the given already-signed-in role; returns what the page showed. */
async function approveDevice(origin, session, userCode, { remember } = {}) {
  const headers = { cookie: session.cookie, 'x-csrf-token': session.csrf, origin, 'content-type': 'application/json' };
  const lookup = await fetch(`${origin}/api/shared-instance/device/lookup`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ userCode }),
  });
  if (lookup.status !== 200) throw new Error(`device lookup answered ${lookup.status}: ${await lookup.text()}`);
  const shown = (await lookup.json()).request;
  // A body naming another id/role is ignored: the server binds the cookie principal.
  const decision = await fetch(`${origin}/api/shared-instance/device/decision`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ userCode, decision: 'approve', userId: 1, role: 'owner', ...(remember === undefined ? {} : { remember }) }),
  });
  if (decision.status !== 200) throw new Error(`device decision answered ${decision.status}: ${await decision.text()}`);
  return { shown, decided: (await decision.json()).request };
}

/** Logs in, mints a one-time grant, and exchanges it; returns the exchanged cookie facts. */
async function mintExchangedCookie(origin, username) {
  const session = await login(origin, username);
  const grant = await fetch(`${origin}/api/shared-instance/browser-session/grant`, {
    method: 'POST',
    headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, 'content-type': 'application/json' },
    body: '{}',
  });
  if (grant.status !== 201) throw new Error(`grant answered ${grant.status}: ${await grant.text()}`);
  const { ticket } = await grant.json();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-ticket-'));
  try {
    const file = path.join(directory, 'ticket');
    await writeFile(file, ticket, { mode: 0o600 });
    const exchanged = await exchangeTicketFile(origin, file);
    if (exchanged.status !== 200) throw new Error(`exchange answered ${exchanged.status}`);
    return exchanged;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Waits (bounded) for a shut-down browser's singleton lock to clear before injection. */
async function waitForProfileUnlocked(profileDir, attempts = 100) {
  for (let index = 0; index < attempts; index += 1) {
    if (profileLockIsLive(profileDir) === null) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

test('live mode connects an isolated MCP browser to a throwaway HTTPS origin as each role', { timeout: 300_000 }, async (t) => {
  const server = await buildHttpsOrigin();
  let lastArtifact = null;
  try {
    for (const role of ['reader', 'writer', 'owner']) {
      let loginSession = null;
      const artifact = await runLiveSession({
        origin: server.origin,
        sessionPath: `/session/${LIVE_SESSION_ID}`,
        quiet: true,
        ignoreHttpsErrors: true,
        onDeviceReady: async ({ origin: publicOrigin, verificationUri, userCode }) => {
          loginSession = await login(server.origin, role);
          assert.equal(publicOrigin, server.origin);
          assert.equal(verificationUri, `${server.origin}/device?user-code=${userCode}`);
          const { shown, decided } = await approveDevice(server.origin, loginSession, userCode);
          assert.equal(shown.origin, server.origin, `${role}: the page must show the literal polling origin`);
          assert.equal(shown.sessionPath, `/session/${LIVE_SESSION_ID}`);
          assert.equal(shown.readOnlyDefault, true);
          assert.equal(shown.role, role, `${role}: the page must show the approving role`);
          assert.equal(decided.role, role, `${role}: the approval must bind the cookie principal`);
        },
        onBeforeProbe: async () => {
          // Reset the mutating-handler counters so the probe's read-only default is
          // the only thing that could move them.
          server.counters.createProject = 0;
          server.counters.draftSave = 0;
          server.counters.rolePatch = 0;
          server.counters.grantDelete = 0;
          server.counters.chatSend = 0;
          server.counters.safe = 0;
        },
      });
      t.diagnostic(`${role}: ${JSON.stringify({ origin: artifact.origin, role: artifact.grant.role, ws: artifact.ws.status, blocked: artifact.readOnly.blocked.map((entry) => entry.method), safe: artifact.readOnly.safe.map((entry) => `${entry.method}:${entry.status}`) })}`);

      assert.equal(artifact.task, DEVICE_TASK_ID);
      assert.equal(artifact.probe, DEVICE_PROBE);
      assert.equal(artifact.grant.role, role);
      assert.equal(artifact.identity.role, role, `${role}: identity must report the approving role`);
      assert.equal(artifact.session.path, `/session/${LIVE_SESSION_ID}`);
      assert.equal(artifact.session.status, 200);
      assert.equal(artifact.ws.status, 101, `${role}: /ws must upgrade 101`);
      assert.equal(artifact.ws.query, 'none', `${role}: no credential may ride the URL`);
      assert.equal(artifact.ws.allowedFrameSent, true);
      assert.ok(artifact.ws.blockedFrames.some((frame) => frame.type === 'chat.send'), `${role}: a mutating frame must be refused client-side`);
      assert.equal(artifact.readOnly.default, true);
      assert.equal(artifact.readOnly.executedWrites.length, 0);
      assert.equal(artifact.mcp.isolated, true);
      assert.ok(artifact.mcp.flags.includes('--isolated'));
      assert.ok(artifact.mcp.flags.includes('--headless'));

      // Zero live writes: the mutating handlers never ran, and a safe read did.
      assert.equal(server.counters.createProject, 0, `${role}: no project write may reach its handler`);
      assert.equal(server.counters.draftSave, 0, `${role}: no draft write may reach its handler`);
      assert.equal(server.counters.rolePatch, 0, `${role}: no role patch may reach its handler`);
      assert.equal(server.counters.grantDelete, 0, `${role}: no grant delete may reach its handler`);
      assert.equal(server.counters.chatSend, 0, `${role}: no mutating WS frame may reach its handler`);
      assert.ok(server.counters.safe > 0, `${role}: safe reads must proceed`);

      // No credential in the artifact, and no user-specific content.
      const serialized = JSON.stringify(artifact);
      assert.ok(!serialized.includes(loginSession.cookie.split('=').slice(1).join('=')), `${role}: the session cookie must not be in the artifact`);
      assert.ok(!serialized.includes('cp_shared_session='), `${role}: no raw cookie pair in the artifact`);
      for (const surface of ['argv', 'env', 'stdout', 'stderr', 'mcpCalls', 'logs', 'evidence']) {
        assert.equal(artifact.credentialHygiene[surface], true, `${role}: credential hygiene must be clean on ${surface}`);
      }
      assert.equal(artifact.privateFile.mode, '0600');
      assert.equal(artifact.privateFile.removed, true);
      assert.equal(artifact.cleanup.profileRemoved, true);
      assert.equal(artifact.cleanup.tempRootRemoved, true);
      assert.equal(artifact.deviceFlow.transport, 'https-polling');
      assert.equal(artifact.deviceFlow.loopbackIntake, false);
      assert.equal(artifact.deviceFlow.sshTunnelRequired, false);
      assert.equal(artifact.deviceFlow.approvedOnce, true);
      assert.ok(artifact.deviceFlow.polls >= 1);
      assert.ok(artifact.deviceFlow.intervalMs >= 1_000);
      assert.equal(artifact.deviceFlow.readOnlyDefault, true);
      assert.equal(artifact.deviceFlow.mutationsConfirmed, 'none');
      assert.deepEqual(artifact.deviceFlow.requestedMutations, []);
      lastArtifact = artifact;
    }
    // A committed redacted artifact is regenerated from a real run when asked.
    if (process.env.HBS_LIVE_ARTIFACT_OUT && lastArtifact !== null) {
      await writeFile(process.env.HBS_LIVE_ARTIFACT_OUT, `${JSON.stringify(lastArtifact, null, 2)}\n`);
    }
  } finally {
    await server.close();
  }
});

// ─────────────── persistent-profile injector + persist-mode evidence ───────────────

function validPersistArtifact(overrides = {}) {
  return {
    schemaVersion: 1,
    task: PERSIST_TASK_ID,
    probe: 'persistent-profile',
    generatedAt: '2026-12-21T00:00:00.000Z',
    buildSha: '4ce936de50efdb2afed03943990d01bd704ea693',
    origin: 'https://127.0.0.1:8443',
    database: { throwaway: true, productionData: false, seededSessionId: LIVE_SESSION_ID },
    session: { path: `/session/${LIVE_SESSION_ID}`, status: 200 },
    grant: { role: 'writer' },
    persistProfile: { profilePersisted: true, cookieExpiresAt: 1_800_000_000, maxAgeSeconds: 604800, remembered: true },
    credentialHygiene: { argv: true, env: true, stdout: true, stderr: true, mcpCalls: true, logs: true, evidence: true },
    privateFile: { mode: '0600', removed: true },
    cleanup: { tempRootRemoved: true },
    ...overrides,
  };
}

test('a complete redacted persist artifact passes; every required fact is enforced', () => {
  assert.deepEqual(checkPersistProfileEvidence(validPersistArtifact()), []);
  const standard = validPersistArtifact();
  standard.persistProfile = { profilePersisted: true, cookieExpiresAt: 1_800_000_000, maxAgeSeconds: 900, remembered: false };
  assert.deepEqual(checkPersistProfileEvidence(standard), []);
  const cases = {
    'wrong task': (a) => { a.task = 'gap-shared-instance-mcp-device-flow'; },
    'wrong probe': (a) => { a.probe = 'device-flow'; },
    'non-throwaway database': (a) => { a.database.throwaway = false; },
    'production data': (a) => { a.database.productionData = true; },
    'non-https origin': (a) => { a.origin = 'http://127.0.0.1:8443'; },
    'session path wrong': (a) => { a.session.path = '/'; },
    'role wrong': (a) => { a.grant.role = 'root'; },
    'not persisted': (a) => { a.persistProfile.profilePersisted = false; },
    'expiry missing': (a) => { delete a.persistProfile.cookieExpiresAt; },
    'max age missing': (a) => { delete a.persistProfile.maxAgeSeconds; },
    'remembered not boolean': (a) => { a.persistProfile.remembered = 'yes'; },
    'tier mismatch': (a) => { a.persistProfile.maxAgeSeconds = 900; a.persistProfile.remembered = true; },
    'outlives seven days': (a) => { a.persistProfile.maxAgeSeconds = 8 * 24 * 60 * 60; },
    'hygiene leak': (a) => { a.credentialHygiene.stdout = false; },
    'private file not private': (a) => { a.privateFile.mode = '0644'; },
    'private file not removed': (a) => { a.privateFile.removed = false; },
    'temp root not removed': (a) => { a.cleanup.tempRootRemoved = false; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const artifact = validPersistArtifact();
    mutate(artifact);
    assert.ok(checkPersistProfileEvidence(artifact).length > 0, `${name} must red the persist checker`);
  }
});

test('a persist artifact carrying a cookie value or a secret key is refused', () => {
  const cookieValue = 'eyJ1c2VySWQiOjEsInZlcnNpb24iOjF9.' + 'A'.repeat(43);
  assert.ok(checkPersistProfileEvidence(validPersistArtifact({ note: cookieValue })).some((e) => /secret-shaped/.test(e)), 'a raw cookie value must red the checker');
  assert.ok(checkPersistProfileEvidence(validPersistArtifact({ cookieValue: 'x' })).some((e) => /forbidden key/.test(e)), 'a cookie key must red the checker');
  assert.ok(checkPersistProfileEvidence(validPersistArtifact({ profileLockSecret: 'x' })).some((e) => /forbidden key/.test(e)), 'a profile lock secret key must red the checker');
});

test('--check-evidence exits 0 for a good persist file and 1 for one carrying a cookie', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-evidence-'));
  try {
    const good = path.join(directory, 'good.json');
    await writeFile(good, JSON.stringify(validPersistArtifact()));
    const goodRun = execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', good], { encoding: 'utf8' });
    assert.match(goodRun, /persist evidence ok/);
    const bad = path.join(directory, 'bad.json');
    await writeFile(bad, JSON.stringify({ ...validPersistArtifact(), note: 'cp_shared_session=abc.def' }));
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', bad], { encoding: 'utf8' }),
      (error) => error.status === 1 && /secret-shaped|forbidden key/.test(String(error.stderr)),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('--persist-profile is only valid with --live', () => {
  assert.throws(
    () => execFileSync(process.execPath, [SCRIPT_PATH, '--acceptance', '--persist-profile', path.join(os.tmpdir(), 'x')], { encoding: 'utf8' }),
    (error) => error.status === 2 && /--persist-profile is only valid with --live/.test(String(error.stderr)),
  );
  const help = execFileSync(process.execPath, [SCRIPT_PATH, '--help'], { encoding: 'utf8' });
  assert.match(help, /--persist-profile <dir>/);
});

test('injectSessionCookie writes a readable HttpOnly cookie, refuses a held profile, and never logs the value', { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-inject-'));
  const profile = path.join(directory, 'profile');
  await mkdir(profile, { recursive: true });
  const origin = 'https://127.0.0.1:8443';
  const cookieValue = 'eyJ1c2VySWQiOjF9.' + 'A'.repeat(43);
  const expiresAt = Date.now() + 15 * 60 * 1000;
  try {
    const originalOut = process.stdout.write;
    const originalErr = process.stderr.write;
    let captured = '';
    let result;
    process.stdout.write = (chunk, ...rest) => { captured += String(chunk); return originalOut.call(process.stdout, chunk, ...rest); };
    process.stderr.write = (chunk, ...rest) => { captured += String(chunk); return originalErr.call(process.stderr, chunk, ...rest); };
    try {
      result = await injectSessionCookie({ profileDir: profile, origin, cookieName: 'cp_shared_session', cookieValue, expiresAt, executablePath: findChromium() });
    } finally {
      process.stdout.write = originalOut;
      process.stderr.write = originalErr;
    }
    assert.ok(result.maxAgeSeconds > 0 && result.maxAgeSeconds <= 15 * 60 + 5);
    assert.equal(result.expiresAt, Math.floor(expiresAt / 1000));
    assert.ok(!JSON.stringify(result).includes(cookieValue), 'the injector must not return the cookie value');
    assert.ok(!captured.includes(cookieValue), 'the injector must not log the cookie value');

    const reopened = await chromium.launchPersistentContext(profile, { headless: true, executablePath: findChromium() });
    try {
      const [cookie] = (await reopened.cookies(origin)).filter((entry) => entry.name === 'cp_shared_session');
      assert.ok(cookie, 'the cookie must read back from the reopened profile');
      assert.equal(cookie.value, cookieValue);
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.secure, true);
      assert.equal(cookie.sameSite, 'Strict');
      assert.equal(cookie.expires, Math.floor(expiresAt / 1000));
    } finally {
      await reopened.close();
    }

    const held = await chromium.launchPersistentContext(profile, { headless: true, executablePath: findChromium() });
    try {
      assert.notEqual(profileLockIsLive(profile), null, 'a launched context must hold the singleton lock');
      await assert.rejects(
        injectSessionCookie({ profileDir: profile, origin, cookieName: 'cp_shared_session', cookieValue: 'eyJ4IjoxfQ.' + 'B'.repeat(43), expiresAt: Date.now() + 60_000, executablePath: findChromium() }),
        (error) => error.code === PROFILE_IN_USE && /in use by a running browser/.test(error.message),
      );
    } finally {
      await held.close();
    }

    await waitForProfileUnlocked(profile);
    const after = await chromium.launchPersistentContext(profile, { headless: true, executablePath: findChromium() });
    try {
      const [cookie] = (await after.cookies(origin)).filter((entry) => entry.name === 'cp_shared_session');
      assert.equal(cookie?.value, cookieValue, 'the refusal must leave the profile readable');
    } finally {
      await after.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/** A pid that is not in /proc right now, so a lock naming it is provably stale. */
function deadPid() {
  let pid = 2_000_000;
  while (existsSync(`/proc/${pid}`)) pid += 1;
  return pid;
}

/**
 * Seed the trio a browser dying without cleanup leaves behind: `SingletonLock` is a
 * symlink to `<hostname>-<pid>` (dangling — the target is text, not a path), and the
 * socket/cookie entries are dangling links too. None of them points at a live process.
 */
async function seedStaleSingletonTrio(profileDir, pid = deadPid()) {
  await symlink(`${os.hostname()}-${pid}`, path.join(profileDir, 'SingletonLock'));
  await symlink(`/tmp/.org.chromium.Chromium.${pid}`, path.join(profileDir, 'SingletonSocket'));
  await symlink(`${pid}`, path.join(profileDir, 'SingletonCookie'));
  return pid;
}

test('a stale dangling lock and its socket/cookie leftovers do not block injection', { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-stale-lock-'));
  const profile = path.join(directory, 'profile');
  await mkdir(profile, { recursive: true });
  const stalePid = await seedStaleSingletonTrio(profile);
  const origin = 'https://127.0.0.1:8443';
  const cookieValue = 'eyJ1c2VySWQiOjJ9.' + 'C'.repeat(43);
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  try {
    // A dead-pid lock reads free even though the socket/cookie leftovers exist on disk.
    assert.equal(profileLockIsLive(profile), null, `a dead-pid lock (${stalePid}) with leftovers must read free`);
    const result = await injectSessionCookie({ profileDir: profile, origin, cookieName: 'cp_shared_session', cookieValue, expiresAt, executablePath: findChromium() });
    assert.equal(result.expiresAt, Math.floor(expiresAt / 1000));
    assert.ok(result.maxAgeSeconds > 0);
    assert.ok(!JSON.stringify(result).includes(cookieValue), 'the injector must not return the cookie value');

    const reopened = await chromium.launchPersistentContext(profile, { headless: true, executablePath: findChromium() });
    try {
      const [cookie] = (await reopened.cookies(origin)).filter((entry) => entry.name === 'cp_shared_session');
      assert.ok(cookie, 'the cookie must read back from the stale-lock profile');
      assert.equal(cookie.value, cookieValue);
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.secure, true);
      assert.equal(cookie.sameSite, 'Strict');
      assert.equal(cookie.expires, Math.floor(expiresAt / 1000));
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an existing but unparseable lock is still refused conservatively', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-bad-lock-'));
  const profile = path.join(directory, 'profile');
  await mkdir(profile, { recursive: true });
  try {
    await writeFile(path.join(profile, 'SingletonLock'), 'not-a-chromium-lock');
    assert.equal(profileLockIsLive(profile), 'SingletonLock', 'an unparseable lock must read held');
    await assert.rejects(
      injectSessionCookie({ profileDir: profile, origin: 'https://127.0.0.1:8443', cookieName: 'cp_shared_session', cookieValue: 'eyJ4IjoxfQ.' + 'D'.repeat(43), expiresAt: Date.now() + 60_000, executablePath: findChromium() }),
      (error) => error.code === PROFILE_IN_USE && /in use by a running browser/.test(error.message),
    );

    // A lock naming another host is equally not proof of a local holder: refuse.
    await rm(path.join(profile, 'SingletonLock'));
    await symlink(`some-other-host-${deadPid()}`, path.join(profile, 'SingletonLock'));
    assert.equal(profileLockIsLive(profile), 'SingletonLock', 'a foreign-host lock must read held');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('persist mode writes a remembered/standard cookie into the named profile with no secret in the artifact', { timeout: 300_000 }, async () => {
  const server = await buildHttpsOrigin();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-persist-mode-'));
  try {
    for (const tier of [
      { name: 'remembered', remember: true, expectedSeconds: 7 * 24 * 60 * 60 },
      { name: 'standard', remember: false, expectedSeconds: 15 * 60 },
    ]) {
      const profile = path.join(directory, `profile-${tier.name}`);
      await mkdir(profile, { recursive: true });
      // The runner must reclaim a trio left by an earlier browser that died uncleanly.
      const stalePid = await seedStaleSingletonTrio(profile);
      assert.equal(profileLockIsLive(profile), null, `${tier.name}: the seeded stale lock (pid ${stalePid}) must read free`);
      const artifact = await runLiveSession({
        origin: server.origin,
        sessionPath: `/session/${LIVE_SESSION_ID}`,
        persistProfile: profile,
        quiet: true,
        ignoreHttpsErrors: true,
        onDeviceReady: async ({ userCode }) => {
          const session = await login(server.origin, 'writer');
          await approveDevice(server.origin, session, userCode, { remember: tier.remember });
        },
      });
      assert.equal(artifact.task, PERSIST_TASK_ID);
      assert.equal(artifact.probe, 'persistent-profile');
      assert.equal(artifact.grant.role, 'writer');
      assert.equal(artifact.persistProfile.profilePersisted, true);
      assert.equal(artifact.persistProfile.remembered, tier.remember);
      assert.ok(Math.abs(artifact.persistProfile.maxAgeSeconds - tier.expectedSeconds) <= 30, `${tier.name}: maxAge ~ ${tier.expectedSeconds} (saw ${artifact.persistProfile.maxAgeSeconds})`);
      assert.ok(!JSON.stringify(artifact).includes('cp_shared_session='), `${tier.name}: no raw cookie pair in the artifact`);

      await waitForProfileUnlocked(profile);
      const reopened = await chromium.launchPersistentContext(profile, { headless: true, executablePath: findChromium() });
      try {
        const [cookie] = (await reopened.cookies(server.origin)).filter((entry) => entry.name === 'cp_shared_session');
        assert.ok(cookie, `${tier.name}: the cookie must be readable after the runner exits`);
        assert.equal(cookie.httpOnly, true);
        assert.equal(cookie.secure, true);
        assert.equal(cookie.sameSite, 'Strict');
        const remaining = cookie.expires - Math.floor(Date.now() / 1000);
        assert.ok(Math.abs(remaining - tier.expectedSeconds) <= 30, `${tier.name}: remaining ~ ${tier.expectedSeconds} (saw ${remaining})`);
      } finally {
        await reopened.close();
      }

      const file = path.join(directory, `artifact-${tier.name}.json`);
      await writeFile(file, JSON.stringify(artifact));
      const goodRun = execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', file], { encoding: 'utf8' });
      assert.match(goodRun, /persist evidence ok/);

      const badFile = path.join(directory, `bad-${tier.name}.json`);
      await writeFile(badFile, JSON.stringify({ ...artifact, note: 'cp_shared_session=abc.def' }));
      assert.throws(
        () => execFileSync(process.execPath, [SCRIPT_PATH, '--check-evidence', badFile], { encoding: 'utf8' }),
        (error) => error.status === 1,
      );
    }
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a persisted profile opens the seeded session without the login wall', { timeout: 300_000 }, async () => {
  const server = await buildHttpsOrigin();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pp-user-data-'));
  const profile = path.join(directory, 'profile');
  await mkdir(profile, { recursive: true });
  const mcpJs = findPlaywrightMcp();
  const chromiumPath = findChromium();
  assert.ok(mcpJs, 'the @playwright/mcp cli must be resolvable');
  assert.ok(chromiumPath, 'a chromium build must be resolvable');
  const probeSource = `async () => {
    const identity = await fetch('/api/shared-instance/session', { credentials: 'include' });
    const body = await identity.json().catch(() => ({}));
    const wsOpened = await new Promise((resolve) => {
      const url = (location.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + location.host + '/ws';
      let opened = false;
      let settled = false;
      let socket;
      const finish = () => { if (settled) return; settled = true; try { socket?.close(); } catch {} resolve(opened); };
      try { socket = new WebSocket(url); } catch { finish(); return; }
      const timer = setTimeout(finish, 5000);
      socket.onopen = () => { opened = true; clearTimeout(timer); finish(); };
      socket.onerror = () => { clearTimeout(timer); finish(); };
      socket.onclose = () => { clearTimeout(timer); finish(); };
    });
    return { identityStatus: identity.status, role: body.principal?.role ?? null, wsOpened, path: location.pathname };
  }`;
  const browse = async () => {
    const mcp = createMcpClient({ cliPath: mcpJs, userDataDir: profile, executablePath: chromiumPath, cwd: directory, ignoreHttpsErrors: true });
    try {
      await mcp.initialize();
      const navigate = await mcp.callTool('browser_navigate', { url: `${server.origin}/session/${LIVE_SESSION_ID}` });
      const navigateError = navigate?.error?.message ?? (navigate?.result?.isError ? JSON.stringify(navigate.result).slice(0, 300) : null);
      if (navigateError) throw new Error(`browser_navigate failed: ${navigateError}`);
      const evaluated = await mcp.callTool('browser_evaluate', { function: probeSource });
      if (evaluated?.error?.message) throw new Error(`browser_evaluate failed: ${evaluated.error.message}`);
      return parseEvaluateResult(evaluated);
    } finally {
      await mcp.close();
    }
  };
  try {
    const before = await browse();
    assert.equal(before.identityStatus, 401, 'before injection the profile is signed out (login wall)');
    assert.equal(before.wsOpened, false, 'before injection /ws must not upgrade');

    await waitForProfileUnlocked(profile);
    const exchanged = await mintExchangedCookie(server.origin, 'writer');
    await injectSessionCookie({ profileDir: profile, origin: server.origin, cookieName: 'cp_shared_session', cookieValue: exchanged.cookie, expiresAt: exchanged.expiresAt, executablePath: chromiumPath });

    const after = await browse();
    assert.equal(after.identityStatus, 200, 'after injection the profile is signed in');
    assert.equal(after.role, 'writer');
    assert.equal(after.wsOpened, true, '/ws must upgrade 101 with the persisted cookie');
    assert.equal(after.path, `/session/${LIVE_SESSION_ID}`);
  } finally {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
