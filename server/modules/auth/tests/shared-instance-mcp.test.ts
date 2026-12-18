/**
 * MU-06 criterion (a): the MCP surface goes through the one shared-instance gate.
 *
 * Readings, one leg each:
 *   (a) the gateway's existing `readOnlyHint` split classifies a tool as `read` / `write`,
 *       and anything unclassified stays `null` (never "guess read");
 *   (b) a Reader may CALL a read tool and is REFUSED every write tool, with the contract's
 *       own reason and capability on the decision;
 *   (c) Writer and Owner may call both;
 *   (d) the identity is the token's (`userId` + `tokenId`); a principal missing either is
 *       unbound and denied;
 *   (e) the role is resolved LIVE per call: downgrading the account loses write authority
 *       and disabling it loses everything on the very next call;
 *   (f) an UNCLASSIFIED tool is denied for every role, Owner included — default deny;
 *   (g) every decision reaches the audit sink with actor/role/capability/target/result;
 *   (h) the refusal happens BEFORE the tool body: a launch/CLI spy is never invoked for a
 *       Reader, so no process can be started by "calling the underlying spawn" through MCP;
 *   (i) single-user mode (SHARED_INSTANCE off) is a pass-through.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { MCP_TOOL_ANNOTATIONS } from '../../mcp-gateway/mcp-tool-annotations.js';
import { assertSharedInstanceToolCall } from '../../mcp-gateway/mcp-gateway.gate.js';
import type { McpEntryAuditRecord, McpToolVerdict } from '../shared-instance/mcp-gate.js';
import {
  MCP_READ_OPERATION,
  MCP_WRITE_OPERATION,
  SHARED_INSTANCE_MCP_FORBIDDEN,
  classifyMcpToolOperation,
  createMcpToolAuthorizer,
} from '../shared-instance/mcp-gate.js';

type Role = 'reader' | 'writer' | 'owner';

/** A tiny live account directory: the test mutates it to observe revocation. */
function accountDirectory(initial: Readonly<Record<string, Role | null>>) {
  const roles = new Map(Object.entries(initial));
  return {
    resolveRole: (userId: string): Role | null => roles.get(userId) ?? null,
    setRole: (userId: string, role: Role | null): void => {
      if (role === null) roles.delete(userId);
      else roles.set(userId, role);
    },
  };
}

function authorizerFor(directory: { resolveRole: (userId: string) => Role | null }, audit?: (record: McpEntryAuditRecord) => void) {
  return createMcpToolAuthorizer({ enabled: () => true, resolveRole: directory.resolveRole, audit });
}

const READER = { userId: '1', tokenId: '10', clientId: null, scopes: [] };
const WRITER = { userId: '2', tokenId: '20', clientId: null, scopes: [] };
const OWNER = { userId: '3', tokenId: '30', clientId: null, scopes: [] };

test('the annotation split maps to read/write and an absent hint is unclassified', () => {
  assert.equal(classifyMcpToolOperation(true), 'read');
  assert.equal(classifyMcpToolOperation(false), 'write');
  for (const value of [undefined, null, 'true', 1, 0, {}, []]) {
    assert.equal(classifyMcpToolOperation(value), null, `classifyMcpToolOperation(${JSON.stringify(value)}) must be null`);
  }
});

test('a Reader may call read tools and is refused every write tool', () => {
  const directory = accountDirectory({ '1': 'reader' });
  const authorizeTool = authorizerFor(directory);

  const read = authorizeTool(READER, 'session_read', 'read');
  assert.equal(read.allowed, true);
  assert.equal(read.role, 'reader');
  assert.equal(read.operation, MCP_READ_OPERATION);
  assert.equal(read.capability, 'metadata.read');

  const write = authorizeTool(READER, 'session_send', 'write');
  assert.equal(write.allowed, false);
  assert.equal(write.reason, 'reader-not-whitelisted');
  assert.equal(write.operation, MCP_WRITE_OPERATION);
  assert.equal(write.code, SHARED_INSTANCE_MCP_FORBIDDEN);
});

test('Writer and Owner may call both read and write tools', () => {
  const directory = accountDirectory({ '2': 'writer', '3': 'owner' });
  const authorizeTool = authorizerFor(directory);

  for (const principal of [WRITER, OWNER]) {
    assert.equal(authorizeTool(principal, 'session_read', 'read').allowed, true);
    assert.equal(authorizeTool(principal, 'session_send', 'write').allowed, true);
  }
});

test('the token binds to a specific userId: an unbound principal is refused', () => {
  const directory = accountDirectory({ '1': 'reader' });
  const authorizeTool = authorizerFor(directory);

  for (const principal of [
    null,
    {},
    { userId: '1' },
    { tokenId: '10' },
    { userId: '', tokenId: '10' },
    { userId: '1', tokenId: '' },
  ]) {
    const verdict = authorizeTool(principal, 'session_read', 'read');
    assert.equal(verdict.allowed, false, `principal ${JSON.stringify(principal)} must be unbound`);
    assert.equal(verdict.reason, 'unknown-principal');
  }
});

test('the role is read live: downgrade and disable take effect on the next call', () => {
  const directory = accountDirectory({ '1': 'reader' });
  const authorizeTool = authorizerFor(directory);

  assert.equal(authorizeTool(READER, 'session_send', 'write').allowed, false);
  directory.setRole('1', 'writer');
  assert.equal(authorizeTool(READER, 'session_send', 'write').allowed, true, 'a live upgrade must be observed');
  directory.setRole('1', 'reader');
  assert.equal(authorizeTool(READER, 'session_send', 'write').allowed, false, 'a downgrade must take effect');
  directory.setRole('1', null);
  const revoked = authorizeTool(READER, 'session_read', 'read');
  assert.equal(revoked.allowed, false);
  assert.equal(revoked.reason, 'unknown-role');
});

test('an unclassified tool is denied for every role, Owner included', () => {
  const directory = accountDirectory({ '1': 'reader', '2': 'writer', '3': 'owner' });
  const authorizeTool = authorizerFor(directory);

  for (const principal of [READER, WRITER, OWNER]) {
    const verdict = authorizeTool(principal, 'mystery_tool', null);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.reason, 'unknown-operation');
    assert.equal(verdict.code, SHARED_INSTANCE_MCP_FORBIDDEN);
  }
});

test('every decision records actor, role, capability, target and result', () => {
  const records: McpEntryAuditRecord[] = [];
  const directory = accountDirectory({ '1': 'reader', '2': 'writer' });
  const authorizeTool = authorizerFor(directory, (record) => records.push(record));

  authorizeTool(READER, 'session_read', 'read');
  authorizeTool(READER, 'session_send', 'write');
  authorizeTool(WRITER, 'session_send', 'write');

  assert.equal(records.length, 3);
  const [allow, deny, writerAllow] = records;
  assert.deepEqual(
    { result: allow.result, role: allow.role, capability: allow.capability, target: allow.target, actor: allow.actor },
    { result: 'allow', role: 'reader', capability: 'metadata.read', target: 'session_read', actor: { userId: '1', tokenId: '10' } },
  );
  assert.deepEqual(
    { result: deny.result, role: deny.role, capability: deny.capability, target: deny.target, reason: deny.reason },
    { result: 'deny', role: 'reader', capability: 'project.write', target: 'session_send', reason: 'reader-not-whitelisted' },
  );
  assert.deepEqual(
    { result: writerAllow.result, role: writerAllow.role, capability: writerAllow.capability, target: writerAllow.target },
    { result: 'allow', role: 'writer', capability: 'project.write', target: 'session_send' },
  );
});

test('a refused implicit launch never reaches the tool body (no spawn)', () => {
  const directory = accountDirectory({ '1': 'reader', '2': 'writer' });
  const authorizeTool = authorizerFor(directory);
  let spawns = 0;
  const launchAgentCli = (): void => {
    spawns += 1;
  };
  const callTool = (verdict: McpToolVerdict): void => {
    const gate = (_principal: unknown, _tool: string, operationClass: 'read' | 'write' | null): McpToolVerdict =>
      operationClass === 'write' ? verdict : { allowed: true, code: null, reason: 'allowed', operation: MCP_READ_OPERATION, role: 'reader', capability: 'metadata.read', operationClass: 'read' };
    assertSharedInstanceToolCall(gate, READER, 'session_create', false);
    launchAgentCli();
  };

  const refused = authorizeTool(READER, 'session_create', 'write');
  assert.throws(() => callTool(refused), (error: unknown) => {
    assert.equal((error as { code?: string }).code, SHARED_INSTANCE_MCP_FORBIDDEN);
    return true;
  });
  assert.equal(spawns, 0, 'a denied launch must not start a process');

  const allowed = authorizeTool(WRITER, 'session_create', 'write');
  callTool(allowed);
  assert.equal(spawns, 1, 'an allowed Writer launch reaches the body once');
});

test('single-user mode is a pass-through for every tool and role', () => {
  const records: McpEntryAuditRecord[] = [];
  const disabled = createMcpToolAuthorizer({
    enabled: () => false,
    resolveRole: () => {
      throw new Error('single-user mode must not consult the account directory');
    },
    audit: (record) => records.push(record),
  });

  assert.equal(disabled(READER, 'session_send', 'write').allowed, true);
  assert.equal(disabled(null, 'session_send', 'write').allowed, true);
  assert.equal(disabled(OWNER, 'mystery_tool', null).allowed, true);
  assert.equal(records.length, 0, 'single-user mode produces no shared-instance record');
});

test('every registered gateway tool carries a read/write classification', () => {
  const names = Object.keys(MCP_TOOL_ANNOTATIONS);
  assert.ok(names.length >= 30, `expected the full tool table, saw ${names.length} names`);
  for (const name of names) {
    const operationClass = classifyMcpToolOperation(MCP_TOOL_ANNOTATIONS[name as keyof typeof MCP_TOOL_ANNOTATIONS].readOnlyHint);
    assert.ok(operationClass === 'read' || operationClass === 'write', `${name} has no read/write classification`);
  }
});

test('the transport enforces the gate BEFORE the tool body on every registration', () => {
  const transportPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../mcp-gateway/mcp-gateway.transport.ts',
  );
  const source = readFileSync(transportPath, 'utf8');
  const gateCall = source.indexOf(
    'assertSharedInstanceToolCall(sharedInstance, principal, name, annotations?.readOnlyHint ?? null);',
  );
  const bodyCall = source.indexOf('return guarded(args as Record<string, unknown>);');
  assert.ok(gateCall >= 0, 'the audited seam must call the shared-instance gate');
  assert.ok(bodyCall > gateCall, 'the gate call must run before the tool body');
  assert.ok(
    source.includes('sharedInstance: SharedInstanceToolGate | undefined'),
    'the mount must accept and thread the gate',
  );
});
