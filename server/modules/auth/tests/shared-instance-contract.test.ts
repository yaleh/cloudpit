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
  // The own-account operations (headless handoff, OAuth consent/grants and the Settings →
  // API personal rows from gap-shared-instance-settings-rest-parity) are NOT part of the
  // browse whitelist: they are the ONE self-service table every role holds, so
  // `session.handoff`, `mcp.authorize` and `personal.manage` extend the derived set once each.
  assert.deepEqual(
    [...ROLE_CAPABILITIES.reader].sort(),
    [...derived, 'session.handoff', 'mcp.authorize', 'personal.manage'].sort(),
  );
  assert.equal(ROLE_CAPABILITIES.reader.filter((c) => c === 'session.handoff').length, 1);
  assert.equal(ROLE_CAPABILITIES.reader.filter((c) => c === 'mcp.authorize').length, 1);
  assert.equal(ROLE_CAPABILITIES.reader.filter((c) => c === 'personal.manage').length, 1);
  assert.deepEqual(
    [...ROLE_CAPABILITIES.writer].sort(),
    [...derived, 'session.handoff', 'mcp.authorize', 'personal.manage', 'message.write', 'project.write', 'session.write'].sort(),
  );
  assert.deepEqual(
    [...ROLE_CAPABILITIES.owner].sort(),
    [...derived, 'session.handoff', 'mcp.authorize', 'personal.manage', 'message.write', 'project.write', 'session.write', 'account.manage'].sort(),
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
  // The count grows only with a named operation. MU-02's table plus the tracer bullets
  // is 47; gap-shared-instance-settings-rest-parity moves `notificationPreferences.write`
  // from Writer into the self-service table (+0) and adds the eighteen own-account
  // personal operations (tokens, credentials, push, preferences, onboarding, git
  // config, gateway/audit reads): 64 catalogued operations. The personal rows are
  // write-capable for every role but their subject is always the caller's OWN account,
  // so they live in the self-service table and never in the browse whitelist.
  // gap-shared-instance-app-ui-rest-parity moves `viewEvents.record` into that same
  // own-account table (+0) and adds three named operations: the cockpit card action
  // (`cockpit.cards.act`) and the observation seen cursor/watch pins
  // (`personal.observation.seen`/`.watch`): 67 catalogued operations.
  // gap-shared-instance-mcp-device-flow adds the two device-authorization own-account
  // operations (`.device-read`/`.device-decide`): 69 catalogued operations.
  // gap-shared-instance-asset-upload-rest-parity adds the composer attachment upload
  // (`attachments.upload`, Writer/`message.write`): 70 catalogued operations.
  assert.equal(names.length, 70);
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
