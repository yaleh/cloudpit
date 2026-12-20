/**
 * The shared-instance authorization contract (GOAL-067 / MU-02).
 *
 * Three local roles: a Reader browses projects/sessions/transcripts/read-only live output
 * and metadata; a Writer keeps every single-user operation; an Owner adds account, role and
 * revocation management. Every entry point (REST, WebSocket, MCP, proxy, file, terminal,
 * port-forward, implicit launch) reaches ONE decision table; an absent operation is denied.
 *
 * This file is the source of truth for that vocabulary, with no I/O: `gate.ts` makes the
 * decision, `route-definition.ts` names the operations per route, and the entry inventory
 * (`docs/security/shared-instance-entry-inventory.json`) classifies every entry with one of the
 * `OPERATION_CLASSES` declared here. `scripts/shared-instance/permission-ratchet.mjs` fails on
 * an undeclared class or a Reader decision outside the explicit whitelist.
 * DEFAULT DENY: `resolveOperation()` answers `null` for anything not in `OPERATION_CATALOG`, so a new surface stays refused until named here; `READER_WHITELIST` is the browse table.
 *
 * NON-GOALS, enforced by absence of such code: no project ACL, workspace, multi-tenant partition or Pitlane.
 */
/** The three local roles. A service/timer principal carries writer or owner capability. */
export const ROLES = ['reader', 'writer', 'owner'] as const;
export type Role = (typeof ROLES)[number];
/** How the request proved identity. `anonymous` never satisfies a role check. */
export const AUTH_METHODS = ['session', 'token', 'service', 'anonymous'] as const;
export type AuthMethod = (typeof AUTH_METHODS)[number];

/** The actor a decision is made for. `tokenId` is present for CLI/MCP token identity. */
export type Principal = {
  readonly userId: string;
  readonly role: Role;
  readonly authMethod: AuthMethod;
  readonly tokenId?: string;
};

/** What a role may do, independent of transport; deliberately coarse (no per-project scoping). */
export const CAPABILITIES = [
  'project.read',
  'project.write',
  'session.read',
  'session.write',
  'message.write',
  'transcript.read',
  'realtime.read',
  'metadata.read',
  'account.manage',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** The shared classification vocabulary; `middleware`/`static` keep mounts and assets auditable. */
export const OPERATION_CLASSES = ['read', 'write', 'middleware', 'mixed', 'static'] as const;
export type OperationClass = (typeof OPERATION_CLASSES)[number];

/** Inventory classes that may carry a Reader-readable row; `mixed` is read-only, not a blanket allow. */
export const READER_READABLE_CLASSES = ['read', 'static', 'mixed'] as const;
export type ReaderReadableClass = (typeof READER_READABLE_CLASSES)[number];

/** The entry transports the inventory and the ratchet enumerate. */
export const SURFACES = ['rest', 'ws', 'mcp', 'proxy', 'file', 'terminal', 'port-forward', 'implicit-launch'] as const;
export type Surface = (typeof SURFACES)[number];

/** The two tab-registration frames: `write`-class, but only the caller's own identity changes. */
export const READER_ENTRY_ALLOWLIST = ['ws-message:ui.hello', 'ws-message:cockpit.hello'] as const;

/** Why a decision came out the way it did. `allowed` is the only non-deny reason. */
export const DECISION_REASONS = [
  'allowed',
  'unknown-operation',
  'unknown-operation-class',
  'unknown-capability',
  'unknown-surface',
  'unknown-principal',
  'unknown-role',
  'unknown-auth-method',
  'anonymous-principal',
  'operation-class-mismatch',
  'capability-mismatch',
  'surface-mismatch',
  'reader-not-whitelisted',
  'capability-not-granted',
] as const;
export type DecisionReason = (typeof DECISION_REASONS)[number];

/** The audit fields every decision carries; no secret, cookie or token value. */
export type DecisionAudit = {
  readonly userId: string | null;
  readonly authMethod: AuthMethod | null;
  readonly tokenId: string | null;
  readonly surface: Surface | null;
  readonly entryId: string | null;
};

/** The single decision shape every adapter returns and audits. */
export type AuthorizationDecision = {
  readonly allowed: boolean;
  readonly reason: DecisionReason;
  readonly operation: string;
  readonly operationClass: OperationClass | null;
  readonly capability: Capability | null;
  readonly role: Role | null;
  readonly audit: DecisionAudit;
};

/** A browse operation a Reader may perform. */
export type ReaderWhitelistEntry = {
  readonly capability: Capability;
  readonly surface: Surface;
};

/**
 * The explicit Reader whitelist: project list/detail, session list/detail, historical
 * transcripts, the read-only live output and the necessary metadata. Nothing else.
 */
export const READER_WHITELIST = {
  'projects.list': { capability: 'project.read', surface: 'rest' },
  'projects.detail': { capability: 'project.read', surface: 'rest' },
  'sessions.list': { capability: 'session.read', surface: 'rest' },
  'sessions.detail': { capability: 'session.read', surface: 'rest' },
  'transcripts.read': { capability: 'transcript.read', surface: 'rest' },
  'realtime.output.read': { capability: 'realtime.read', surface: 'ws' },
  'metadata.read': { capability: 'metadata.read', surface: 'rest' },
  'mcp.tool.read': { capability: 'metadata.read', surface: 'mcp' },
  'files.read': { capability: 'project.read', surface: 'file' },
} as const satisfies Readonly<Record<string, ReaderWhitelistEntry>>;

/** A non-browse operation and the capability it consumes. */
export type OperationEntry = {
  readonly capability: Capability;
  readonly surface: Surface;
};

/** Writer operations: the project/session/message surface the single-user app already has. */
export const WRITER_OPERATIONS = {
  'projects.create': { capability: 'project.write', surface: 'rest' },
  'projects.update': { capability: 'project.write', surface: 'rest' },
  'projects.delete': { capability: 'project.write', surface: 'rest' },
  'sessions.create': { capability: 'session.write', surface: 'rest' },
  'sessions.update': { capability: 'session.write', surface: 'rest' },
  'sessions.delete': { capability: 'session.write', surface: 'rest' },
  'messages.send': { capability: 'message.write', surface: 'ws' },
  'messages.edit': { capability: 'message.write', surface: 'ws' },
  'messages.stop': { capability: 'message.write', surface: 'ws' },
  'files.write': { capability: 'project.write', surface: 'file' },
  'terminal.create': { capability: 'session.write', surface: 'terminal' },
  'port-forward.open': { capability: 'session.write', surface: 'port-forward' },
  'proxy.request': { capability: 'project.write', surface: 'proxy' },
  'mcp.tool.write': { capability: 'project.write', surface: 'mcp' },
  'agents.launch': { capability: 'message.write', surface: 'implicit-launch' },
  'approvals.decide.rest': { capability: 'message.write', surface: 'rest' },
  'approvals.decide.ws': { capability: 'message.write', surface: 'ws' },
  'approvals.decide.mcp': { capability: 'message.write', surface: 'mcp' },
  'providers.manage': { capability: 'project.write', surface: 'rest' },
  'replySuggestions.suggest': { capability: 'message.write', surface: 'rest' },
  'replySuggestions.rewrite': { capability: 'message.write', surface: 'rest' },
  'replySuggestions.event': { capability: 'message.write', surface: 'rest' },
  'drafts.write': { capability: 'message.write', surface: 'rest' }, // caller's own draft
  // Settings → Notifications saves the caller's OWN channel/event switches. Like a
  // draft, it is per-user state carrying no project/session/admin capability — but it
  // is a mutation, so it stays outside the Reader browse whitelist.
  'notificationPreferences.write': { capability: 'message.write', surface: 'rest' },
  'viewEvents.record': { capability: 'message.write', surface: 'rest' }, // caller's own view batch
} as const satisfies Readonly<Record<string, OperationEntry>>;
/** Owner operations: account creation, role changes, disabling and revocation. */
export const OWNER_OPERATIONS = {
  'accounts.list': { capability: 'account.manage', surface: 'rest' },
  'accounts.create': { capability: 'account.manage', surface: 'rest' },
  'accounts.update-role': { capability: 'account.manage', surface: 'rest' },
  'accounts.disable': { capability: 'account.manage', surface: 'rest' },
  'accounts.revoke': { capability: 'account.manage', surface: 'rest' },
  'accounts.reset-password': { capability: 'account.manage', surface: 'rest' },
  'settings.manage': { capability: 'account.manage', surface: 'rest' },
} as const satisfies Readonly<Record<string, OperationEntry>>;

/** One catalogued operation as the gate sees it. */
export type OperationDefinition = OperationEntry & {
  readonly operationClass: OperationClass;
  readonly readerWhitelisted: boolean;
};

/** The single operation table. Anything absent is unclassified and therefore denied. */
function defineOperationCatalog(): Readonly<Record<string, OperationDefinition>> {
  const catalog: Record<string, OperationDefinition> = {};
  for (const [name, entry] of Object.entries(READER_WHITELIST)) {
    catalog[name] = { ...entry, operationClass: 'read', readerWhitelisted: true };
  }
  for (const [name, entry] of Object.entries(WRITER_OPERATIONS)) {
    catalog[name] = { ...entry, operationClass: 'write', readerWhitelisted: false };
  }
  for (const [name, entry] of Object.entries(OWNER_OPERATIONS)) {
    catalog[name] = { ...entry, operationClass: 'write', readerWhitelisted: false };
  }
  return Object.freeze(catalog);
}

/** The operation catalog shared by every gate. */
export const OPERATION_CATALOG: Readonly<Record<string, OperationDefinition>> =
  defineOperationCatalog();

/**
 * Capabilities each role holds. Reader's row is DERIVED from `READER_WHITELIST` — there is
 * no second place that could widen it — and Writer/Owner extend it by name.
 */
function defineRoleCapabilities(): Readonly<Record<Role, readonly Capability[]>> {
  const reader: Capability[] = [];
  for (const entry of Object.values(READER_WHITELIST)) {
    if (!reader.includes(entry.capability)) reader.push(entry.capability);
  }
  const writer: Capability[] = [...reader, 'project.write', 'session.write', 'message.write'];
  const owner: Capability[] = [...writer, 'account.manage'];
  return Object.freeze({
    reader: Object.freeze(reader),
    writer: Object.freeze(writer),
    owner: Object.freeze(owner),
  });
}

/** The role matrix every gate reads. */
export const ROLE_CAPABILITIES: Readonly<Record<Role, readonly Capability[]>> =
  defineRoleCapabilities();

/** @returns true when `value` names one of the three roles. */
export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** @returns true when `value` names a supported identity proof. */
export function isAuthMethod(value: unknown): value is AuthMethod {
  return typeof value === 'string' && (AUTH_METHODS as readonly string[]).includes(value);
}

/** @returns true when `value` names a capability. */
export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value);
}

/** @returns true when `value` names an operation class. */
export function isOperationClass(value: unknown): value is OperationClass {
  return typeof value === 'string' && (OPERATION_CLASSES as readonly string[]).includes(value);
}

/** @returns true when `value` names an entry surface. */
export function isSurface(value: unknown): value is Surface {
  return typeof value === 'string' && (SURFACES as readonly string[]).includes(value);
}

/**
 * Resolves a declared class to a known one. `null` is the unclassified answer, and every
 * caller must treat it as deny — never as "no restriction declared".
 */
export function classifyOperationClass(value: unknown): OperationClass | null {
  return isOperationClass(value) ? value : null;
}

/**
 * Looks an operation up in the single table. `null` means unclassified: the gate denies
 * it, and a new surface stays refused until it is named here.
 */
export function resolveOperation(name: unknown): OperationDefinition | null {
  if (typeof name !== 'string' || name.length === 0) return null;
  const definition = OPERATION_CATALOG[name];
  return definition ?? null;
}

/** @returns the capabilities a role holds, or an empty list for an unknown role. */
export function capabilitiesFor(role: unknown): readonly Capability[] {
  return isRole(role) ? ROLE_CAPABILITIES[role] : [];
}
