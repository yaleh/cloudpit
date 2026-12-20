/**
 * AC-539 criterion: unclassified operations default to deny, on the real Gate.
 *
 * GOAL-067 requires every entry point (REST, WebSocket, MCP, proxy, file, terminal,
 * port-forward, implicit launch) to reach ONE authorization decision, with an
 * unclassified operation refused at runtime rather than merely noted in a document. This
 * file drives the shipped `authorize()` — not a stub — through the whole matrix:
 *
 *   · an operation, class, capability or surface the contract does not declare is deny,
 *     for every role including Owner;
 *   · the Reader whitelist is exactly the seven browse operations and nothing else;
 *   · Writer keeps project/session/message capability and cannot manage accounts;
 *   · Owner holds `account.manage` in addition to everything Writer holds;
 *   · every decision carries the actor/target audit fields, and a malformed principal or
 *     request cannot reach an allow.
 *
 * The matrix arm re-derives the expected answer from `ROLE_CAPABILITIES` and compares it
 * with the Gate over the full catalog, so a decision cannot drift from the contract table
 * that is supposed to be its only source.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  OPERATION_CATALOG,
  OWNER_OPERATIONS,
  READER_WHITELIST,
  ROLE_CAPABILITIES,
  ROLES,
  WRITER_OPERATIONS,
} from '../shared-instance/contract.js';
import type { Principal, Role } from '../shared-instance/contract.js';
import { authorize, isAuthorized } from '../shared-instance/gate.js';

const PRINCIPALS: Readonly<Record<Role, Principal>> = {
  reader: { userId: 'reader-1', role: 'reader', authMethod: 'session' },
  writer: { userId: 'writer-1', role: 'writer', authMethod: 'session' },
  owner: { userId: 'owner-1', role: 'owner', authMethod: 'token', tokenId: 'tok-1' },
};
const SERVICE_WRITER: Principal = {
  userId: 'scheduler',
  role: 'writer',
  authMethod: 'service',
  tokenId: 'service-timer',
};
const SERVICE_OWNER: Principal = { userId: 'ops', role: 'owner', authMethod: 'service' };

const CATALOG_NAMES = Object.keys(OPERATION_CATALOG).sort();
const WRITE_NAMES = [...Object.keys(WRITER_OPERATIONS), ...Object.keys(OWNER_OPERATIONS)].sort();

/** The contract's own expectation: the Gate may never disagree with this table. */
function expectedAllowed(role: Role, operation: string): boolean {
  const definition = OPERATION_CATALOG[operation];
  if (!definition) return false;
  if (role === 'reader') {
    return definition.readerWhitelisted && ROLE_CAPABILITIES.reader.includes(definition.capability);
  }
  return ROLE_CAPABILITIES[role].includes(definition.capability);
}

test('an unknown operation is denied for every role, including service and Owner', () => {
  for (const principal of [PRINCIPALS.reader, PRINCIPALS.writer, PRINCIPALS.owner, SERVICE_WRITER, SERVICE_OWNER]) {
    const decision = authorize(principal, { operation: 'fixtures.unclassified-surface' });
    assert.equal(decision.allowed, false, `${principal.role}: an unclassified operation must be denied`);
    assert.equal(decision.reason, 'unknown-operation');
    assert.equal(decision.operationClass, null);
    assert.equal(decision.capability, null);
    assert.equal(decision.role, principal.role);
    assert.equal(decision.audit.userId, principal.userId);
    assert.equal(decision.audit.authMethod, principal.authMethod);
    assert.equal(decision.audit.tokenId, principal.tokenId ?? null);
  }
});

test('an unknown class, capability, surface, principal or role is denied on a known operation', () => {
  const owner = PRINCIPALS.owner;
  assert.deepEqual(
    [authorize(owner, { operation: 'projects.list', operationClass: 'mystery-class' }).reason],
    ['unknown-operation-class'],
  );
  assert.deepEqual(
    [authorize(owner, { operation: 'projects.list', capability: 'mystery-capability' }).reason],
    ['unknown-capability'],
  );
  assert.deepEqual(
    [authorize(owner, { operation: 'projects.list', surface: 'grpc' }).reason],
    ['unknown-surface'],
  );
  assert.deepEqual(
    [authorize(owner, { operation: 'projects.list', entryId: 'rest:/api/projects#fixture' }).reason],
    ['allowed'],
  );
  for (const principal of [null, undefined, {}, { userId: '' }, 'owner', 42]) {
    assert.equal(authorize(principal, { operation: 'projects.list' }).reason, 'unknown-principal');
  }
  assert.equal(
    authorize({ userId: 'x', role: 'root', authMethod: 'session' }, { operation: 'projects.list' }).reason,
    'unknown-role',
  );
  assert.equal(
    authorize({ userId: 'x', role: 'owner', authMethod: 'magic' }, { operation: 'projects.list' }).reason,
    'unknown-auth-method',
  );
  assert.equal(
    authorize({ userId: 'x', role: 'reader', authMethod: 'anonymous' }, { operation: 'projects.list' }).reason,
    'anonymous-principal',
  );
});

test('a malformed request can never reach an allow', () => {
  const owner = PRINCIPALS.owner;
  for (const request of [null, undefined, {}, [], 'projects.list', 7, { operation: '' }, { operation: 42 }]) {
    const decision = authorize(owner, request);
    assert.equal(decision.allowed, false);
    assert.equal(decision.reason, 'unknown-operation');
    assert.equal(decision.operation, '');
  }
});

test('an adapter declaration that disagrees with the catalog is denied', () => {
  const writer = PRINCIPALS.writer;
  assert.equal(
    authorize(writer, { operation: 'projects.list', operationClass: 'write' }).reason,
    'operation-class-mismatch',
  );
  assert.equal(
    authorize(writer, { operation: 'projects.create', operationClass: 'read' }).reason,
    'operation-class-mismatch',
  );
  assert.equal(
    authorize(writer, { operation: 'projects.list', capability: 'account.manage' }).reason,
    'capability-mismatch',
  );
  assert.equal(
    authorize(writer, { operation: 'projects.create', capability: 'project.read' }).reason,
    'capability-mismatch',
  );
  assert.equal(
    authorize(writer, { operation: 'projects.create', surface: 'ws' }).reason,
    'surface-mismatch',
  );
  assert.equal(
    authorize(writer, { operation: 'projects.create', operationClass: 'write', capability: 'project.write', surface: 'rest' })
      .allowed,
    true,
  );
});

test('Reader is allowed exactly the declared browse operations', () => {
  const reader = PRINCIPALS.reader;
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
    const decision = authorize(reader, { operation: name });
    assert.equal(decision.allowed, true, `Reader must be allowed ${name}: ${decision.reason}`);
    assert.equal(decision.reason, 'allowed');
    assert.equal(decision.operationClass, 'read');
    assert.equal(decision.capability, entry.capability);
    assert.equal(decision.role, 'reader');
  }
  assert.equal(isAuthorized(reader, { operation: 'projects.list' }), true);
});

test('the own-account OAuth consent/grant operations are self-service for every role', () => {
  const shapes: readonly [string, 'read' | 'write'][] = [
    ['mcp.consent.read', 'read'],
    ['mcp.consent.decide', 'write'],
    ['mcp.grants.read', 'read'],
    ['mcp.grants.revoke', 'write'],
  ];
  for (const role of ROLES) {
    for (const [name, operationClass] of shapes) {
      const decision = authorize(PRINCIPALS[role], { operation: name });
      assert.equal(decision.allowed, true, `${role} must reach its own ${name}: ${decision.reason}`);
      assert.equal(decision.operationClass, operationClass, `${name} must stay ${operationClass}-class`);
      assert.equal(decision.capability, 'mcp.authorize');
    }
  }
  // An adapter that relabels the read half as a write is denied, so a consent READ
  // cannot be re-described as a decision.
  assert.equal(
    authorize(PRINCIPALS.reader, { operation: 'mcp.consent.read', operationClass: 'write' }).reason,
    'operation-class-mismatch',
  );
});

test('the own-account Settings personal operations are self-service for every role', () => {
  // gap-shared-instance-settings-rest-parity: every role reaches its OWN tokens,
  // credentials, preferences, onboarding, git identity, push and notification switches.
  // Each subject is derived from the authenticated principal, never a client id, so this
  // is own-account access and not a widening of the Reader browse whitelist.
  const shapes: readonly [string, 'read' | 'write'][] = [
    ['personal.tokens.list', 'read'],
    ['personal.tokens.issue', 'write'],
    ['personal.tokens.revoke', 'write'],
    ['personal.credentials.list', 'read'],
    ['personal.credentials.create', 'write'],
    ['personal.credentials.delete', 'write'],
    ['personal.credentials.toggle', 'write'],
    ['personal.push.key', 'read'],
    ['personal.push.subscribe', 'write'],
    ['personal.push.unsubscribe', 'write'],
    ['personal.mcpGateway.read', 'read'],
    ['personal.mcpAudit.read', 'read'],
    ['personal.preferences.read', 'read'],
    ['personal.preferences.write', 'write'],
    ['personal.onboarding.complete', 'write'],
    ['personal.gitConfig.read', 'read'],
    ['personal.gitConfig.write', 'write'],
    ['notificationPreferences.write', 'write'],
  ];
  for (const role of ROLES) {
    for (const [name, operationClass] of shapes) {
      const decision = authorize(PRINCIPALS[role], { operation: name });
      assert.equal(decision.allowed, true, `${role} must reach its own ${name}: ${decision.reason}`);
      assert.equal(decision.operationClass, operationClass, `${name} must stay ${operationClass}-class`);
      assert.ok(
        decision.capability === 'personal.manage' || decision.capability === 'metadata.read',
        `${name} must consume personal.manage (or the metadata read)`,
      );
    }
  }
  // The two personal capabilities are held by every role exactly once.
  for (const role of ROLES) {
    assert.equal(ROLE_CAPABILITIES[role].filter((c) => c === 'personal.manage').length, 1, `${role} holds personal.manage once`);
  }
  // `notificationPreferences.write` is own-account state, not a Writer operation; a
  // composer draft save stays a Writer operation.
  assert.equal(authorize(PRINCIPALS.reader, { operation: 'notificationPreferences.write' }).allowed, true);
  assert.equal(authorize(PRINCIPALS.reader, { operation: 'drafts.write' }).reason, 'reader-not-whitelisted');
  assert.equal(authorize(PRINCIPALS.writer, { operation: 'drafts.write' }).allowed, true);
  assert.ok(Object.hasOwn(WRITER_OPERATIONS, 'drafts.write'), 'drafts.write stays a Writer operation');
  assert.equal(Object.hasOwn(WRITER_OPERATIONS, 'notificationPreferences.write'), false);
});

test('Reader is denied every writer and owner operation', () => {
  const reader = PRINCIPALS.reader;
  for (const name of WRITE_NAMES) {
    const decision = authorize(reader, { operation: name });
    assert.equal(decision.allowed, false, `Reader must be denied ${name}`);
    assert.equal(decision.reason, 'reader-not-whitelisted', name);
    assert.equal(decision.operationClass, 'write');
  }
  assert.equal(isAuthorized(reader, { operation: 'projects.create' }), false);
});

test('Writer keeps project/session/message operations and cannot manage accounts', () => {
  const writer = PRINCIPALS.writer;
  for (const name of Object.keys(OPERATION_CATALOG)) {
    const decision = authorize(writer, { operation: name });
    if (Object.hasOwn(OWNER_OPERATIONS, name)) {
      assert.equal(decision.allowed, false, `Writer must be denied ${name}`);
      assert.equal(decision.reason, 'capability-not-granted', name);
      assert.equal(decision.capability, 'account.manage');
      continue;
    }
    assert.equal(decision.allowed, true, `Writer must keep ${name}: ${decision.reason}`);
  }
  for (const name of Object.keys(WRITER_OPERATIONS)) {
    assert.equal(authorize(writer, { operation: name }).allowed, true, name);
  }
  const service = authorize(SERVICE_WRITER, { operation: 'sessions.create' });
  assert.equal(service.allowed, true);
  assert.equal(service.audit.authMethod, 'service');
  assert.equal(authorize(SERVICE_WRITER, { operation: 'accounts.revoke' }).allowed, false);
});

test('Owner holds the whole catalog, including account management', () => {
  const owner = PRINCIPALS.owner;
  for (const name of CATALOG_NAMES) {
    const decision = authorize(owner, { operation: name });
    assert.equal(decision.allowed, true, `Owner must be allowed ${name}: ${decision.reason}`);
    assert.equal(decision.reason, 'allowed');
    assert.equal(decision.role, 'owner');
  }
  assert.equal(authorize(SERVICE_OWNER, { operation: 'accounts.revoke' }).allowed, true);
});

test('the Gate agrees with the contract matrix over the full catalog', () => {
  for (const role of ROLES) {
    const principal = PRINCIPALS[role];
    for (const name of CATALOG_NAMES) {
      const decision = authorize(principal, { operation: name });
      assert.equal(
        decision.allowed,
        expectedAllowed(role, name),
        `${role} × ${name}: Gate=${decision.allowed} (${decision.reason}) contract=${expectedAllowed(role, name)}`,
      );
      assert.equal(decision.reason === 'allowed', decision.allowed);
    }
  }
});

test('every decision carries actor, target and resolved classification for the audit', () => {
  const decision = authorize(PRINCIPALS.owner, {
    operation: 'projects.create',
    entryId: 'rest:/api/projects#POST',
  });
  assert.deepEqual(decision, {
    allowed: true,
    reason: 'allowed',
    operation: 'projects.create',
    operationClass: 'write',
    capability: 'project.write',
    role: 'owner',
    audit: {
      userId: 'owner-1',
      authMethod: 'token',
      tokenId: 'tok-1',
      surface: 'rest',
      entryId: 'rest:/api/projects#POST',
    },
  });

  const denied = authorize(PRINCIPALS.reader, { operation: 'projects.create', entryId: 'rest:/api/projects#POST' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.audit.userId, 'reader-1');
  assert.equal(denied.audit.entryId, 'rest:/api/projects#POST');
  assert.equal(denied.audit.surface, 'rest');
  assert.equal(denied.audit.tokenId, null);
});

test('the decision is pure: re-running, or flipping SHARED_INSTANCE, cannot widen it', () => {
  const before = process.env.SHARED_INSTANCE;
  try {
    const first = authorize(PRINCIPALS.reader, { operation: 'projects.list' });
    process.env.SHARED_INSTANCE = '1';
    const second = authorize(PRINCIPALS.reader, { operation: 'projects.list' });
    process.env.SHARED_INSTANCE = '';
    const third = authorize(PRINCIPALS.reader, { operation: 'projects.list' });
    assert.deepEqual(first, second);
    assert.deepEqual(second, third);
    assert.equal(authorize(PRINCIPALS.reader, { operation: 'projects.delete' }).allowed, false);
  } finally {
    if (before === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = before;
  }
});
