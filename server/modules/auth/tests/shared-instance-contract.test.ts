/**
 * AC for MU-02: the shared-instance contract is one table, and an unknown class is deny.
 *
 * These criteria pin the vocabulary every later gate (REST/WS/MCP/proxy/file/terminal/
 * port-forward/implicit launch) will reuse. They are deliberately about the SHAPE of the
 * contract, not about any transport:
 *
 *   · Principal / Capability / OperationClass / AuthorizationDecision are exported types;
 *   · the Reader whitelist is a literal browse table and the reader capability set is
 *     DERIVED from it (a widening edit has exactly one place to touch);
 *   · Writer keeps the project/session/message operations, Owner adds account management;
 *   · every catalogued operation is classified with a declared class, capability and
 *     surface, and an operation or class the contract does not declare resolves to `null`
 *     — which the gate turns into a deny.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AUTH_METHODS,
  CAPABILITIES,
  OPERATION_CATALOG,
  OPERATION_CLASSES,
  OWNER_OPERATIONS,
  READER_ENTRY_ALLOWLIST,
  READER_READABLE_CLASSES,
  READER_WHITELIST,
  ROLE_CAPABILITIES,
  ROLES,
  SURFACES,
  WRITER_OPERATIONS,
  capabilitiesFor,
  classifyOperationClass,
  isAuthMethod,
  isCapability,
  isOperationClass,
  isRole,
  isSurface,
  resolveOperation,
} from '../shared-instance/contract.js';
import type {
  AuthorizationDecision,
  Capability,
  OperationClass,
  Principal,
} from '../shared-instance/contract.js';
import { authorize } from '../shared-instance/gate.js';
import { SELF_SERVICE_OPERATIONS } from '../shared-instance/self-service-operations.js';

const OWNER: Principal = { userId: 'owner-1', role: 'owner', authMethod: 'token', tokenId: 'tok-1' };

test('the contract declares the four roles and the shared class vocabulary', () => {
  assert.deepEqual([...ROLES], ['reader', 'writer', 'owner']);
  assert.deepEqual([...OPERATION_CLASSES], ['read', 'write', 'middleware', 'mixed', 'static']);
  assert.deepEqual([...AUTH_METHODS], ['session', 'token', 'service', 'anonymous']);
  assert.deepEqual(
    [...SURFACES],
    ['rest', 'ws', 'mcp', 'proxy', 'file', 'terminal', 'port-forward', 'implicit-launch'],
  );
  assert.deepEqual([...READER_READABLE_CLASSES], ['read', 'static', 'mixed']);
  assert.deepEqual([...READER_ENTRY_ALLOWLIST], ['ws-message:ui.hello', 'ws-message:cockpit.hello']);
  // The type exports are compile-time contract; naming them here keeps the import real.
  const decision: AuthorizationDecision = authorize(OWNER, { operation: 'projects.list' });
  const capability: Capability = 'project.read';
  const operationClass: OperationClass = 'read';
  assert.equal(decision.capability, capability);
  assert.equal(decision.operationClass, operationClass);
});

test('the Reader whitelist is an explicit browse table with no write capability', () => {
  assert.deepEqual(Object.keys(READER_WHITELIST).sort(), [
    'files.read',
    'mcp.tool.read',
    'metadata.read',
    'projects.detail',
    'projects.list',
    'realtime.output.read',
    'sessions.detail',
    'sessions.list',
    'transcripts.read',
  ]);
  for (const [name, entry] of Object.entries(READER_WHITELIST)) {
    assert.ok(isCapability(entry.capability), `${name}: unknown capability ${entry.capability}`);
    assert.ok(isSurface(entry.surface), `${name}: unknown surface ${entry.surface}`);
    assert.doesNotMatch(entry.capability, /\.write$/, `${name}: the Reader whitelist may not carry a write capability`);
  }
});

test('reader capabilities are derived from the whitelist; writer/owner extend it explicitly', () => {
  const derived = [...new Set(Object.values(READER_WHITELIST).map((entry) => entry.capability))].sort();
  // The own-account operations (gap-shared-instance-headless-browser-session and
  // gap-shared-instance-oauth-consent-and-app-surfaces-inventory) are NOT part of the
  // browse whitelist: they are the ONE self-service table every role holds, so
  // `session.handoff` and `mcp.authorize` extend the derived set exactly once each.
  assert.deepEqual([...ROLE_CAPABILITIES.reader].sort(), [...derived, 'session.handoff', 'mcp.authorize'].sort());
  assert.equal(ROLE_CAPABILITIES.reader.filter((c) => c === 'session.handoff').length, 1);
  assert.equal(ROLE_CAPABILITIES.reader.filter((c) => c === 'mcp.authorize').length, 1);
  assert.deepEqual(
    [...ROLE_CAPABILITIES.writer].sort(),
    [...derived, 'session.handoff', 'mcp.authorize', 'message.write', 'project.write', 'session.write'].sort(),
  );
  assert.deepEqual(
    [...ROLE_CAPABILITIES.owner].sort(),
    [...derived, 'session.handoff', 'mcp.authorize', 'message.write', 'project.write', 'session.write', 'account.manage'].sort(),
  );
  assert.equal(ROLE_CAPABILITIES.reader.includes('account.manage'), false);
  assert.equal(ROLE_CAPABILITIES.writer.includes('account.manage'), false);
  assert.equal(ROLE_CAPABILITIES.owner.includes('account.manage'), true);
  assert.deepEqual([...capabilitiesFor('reader')], [...ROLE_CAPABILITIES.reader]);
  assert.deepEqual([...capabilitiesFor('root')], []);
});

test('every catalogued operation is classified with declared values', () => {
  const names = Object.keys(OPERATION_CATALOG).sort();
  assert.deepEqual(
    names,
    [
      ...Object.keys(READER_WHITELIST),
      ...Object.keys(SELF_SERVICE_OPERATIONS),
      ...Object.keys(WRITER_OPERATIONS),
      ...Object.keys(OWNER_OPERATIONS),
    ].sort(),
  );
  // MU-02's 27, plus the two Reader rows (files.read / mcp.tool.read) that landed
  // after this branch forked, plus MU-09's three transport-scoped approval decisions
  // (`approvals.decide.rest|ws|mcp`, all `message.write`), plus PW-02's Owner
  // password reset (`accounts.reset-password`, `account.manage`), plus MU-12's five
  // REST tracer-bullet operations: `providers.manage` (project.write),
  // `replySuggestions.suggest|rewrite|event` (message.write) and `settings.manage`
  // (account.manage, Owner-only — the reply-suggestions debug-log switch), plus
  // gap-shared-instance-ui-rest-access's two per-user UI writes: `drafts.write` (the
  // composer draft save) and `viewEvents.record` (one batch of viewing episodes), both
  // `message.write`, plus gap-shared-instance-ui-rest-routes-observed-denials's
  // `notificationPreferences.write` (the caller's own Settings → Notifications switches,
  // also `message.write` — a per-user mutation, not an admin settings change), plus
  // gap-shared-instance-headless-browser-session's two own-account handoff writes
  // (`browserSession.handoff-issue|revoke`, `session.handoff`): they are write-class but
  // the ONE explicit Reader-reachable self-service table, whose subject is the caller's own
  // account — see `self-service-operations.ts`; never part of the browse whitelist. Plus
  // gap-shared-instance-oauth-consent-and-app-surfaces-inventory's four own-account OAuth
  // operations (`mcp.consent.read|decide`, `mcp.grants.read|revoke`) behind `mcp.authorize`.
  assert.equal(names.length, 47);
  for (const name of names) {
    const definition = OPERATION_CATALOG[name];
    assert.ok(isOperationClass(definition.operationClass), `${name}: unknown class`);
    assert.ok(isCapability(definition.capability), `${name}: unknown capability`);
    assert.ok(isSurface(definition.surface), `${name}: unknown surface`);
    assert.equal(typeof definition.readerWhitelisted, 'boolean');
    // Only read operations are Reader-whitelisted in the BROWSE table; the self-service
    // handoff writes are the declared exception, and they are exactly that table.
    const selfService = name in SELF_SERVICE_OPERATIONS;
    assert.equal(
      definition.readerWhitelisted,
      definition.operationClass === 'read' || selfService,
      `${name}: only read operations (plus the self-service handoff table) are Reader-whitelisted`,
    );
  }
  for (const name of Object.keys(OWNER_OPERATIONS)) {
    assert.equal(OPERATION_CATALOG[name].capability, 'account.manage', `${name}: owner operations must consume account.manage`);
  }
});

test('unknown operation names and unknown classes resolve to null, never to a default allow', () => {
  assert.equal(resolveOperation('fixtures.unclassified'), null);
  assert.equal(resolveOperation(''), null);
  assert.equal(resolveOperation(undefined), null);
  assert.equal(resolveOperation(42), null);
  assert.equal(resolveOperation('projects.list')?.readerWhitelisted, true);

  for (const value of [...OPERATION_CLASSES]) {
    assert.equal(classifyOperationClass(value), value);
  }
  for (const value of ['', 'read ', 'ALL', 'mystery-class', null, undefined, 0, {}, []]) {
    assert.equal(classifyOperationClass(value), null, `classifyOperationClass(${JSON.stringify(value)}) must be null`);
  }
});

test('an unknown operation class is denied even for the Owner', () => {
  const decision = authorize(OWNER, { operation: 'projects.list', operationClass: 'mystery-class' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.reason, 'unknown-operation-class');
  assert.equal(decision.operationClass, null);
  assert.equal(decision.role, 'owner');
  assert.equal(decision.audit.userId, 'owner-1');
});

test('the type guards reject non-string and out-of-vocabulary values', () => {
  for (const guard of [isRole, isAuthMethod, isCapability, isOperationClass, isSurface]) {
    assert.equal(guard('not-in-vocabulary'), false);
    assert.equal(guard(''), false);
    assert.equal(guard(null), false);
    assert.equal(guard(1), false);
    assert.equal(guard({}), false);
  }
  assert.ok(isRole('reader'));
  assert.ok(isAuthMethod('service'));
  assert.ok(isCapability('account.manage'));
  assert.ok(isOperationClass('middleware'));
  assert.ok(isSurface('implicit-launch'));
  assert.deepEqual([...CAPABILITIES].sort(), [...new Set([...CAPABILITIES])].sort());
});
