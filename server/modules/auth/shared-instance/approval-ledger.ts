/**
 * The shared-instance approval/operation ledger (GOAL-067 / MU-09).
 *
 * WHY IT EXISTS. A multi-user install has to answer "who approved this?" and
 * "did that approval take effect twice?". The provider runtimes keep a bounded
 * in-memory decision ledger for the live process, but nothing durable and
 * nothing attributable to a Principal. This module is that durable record: one
 * append-only table every approval surface (REST, WebSocket
 * `chat.permission-response`, MCP `approval_answer`) writes through, plus the
 * account-management actions MU-11 audits.
 *
 * ONE GATE, ONE LEDGER. `decide()` resolves the caller's Principal from the
 * account row, asks the shared-instance gate (`./gate.ts`) for the surface's
 * approval operation, and only then lets the caller apply the decision. A
 * Reader is refused before any business state is touched. The operation
 * vocabulary lives in `contract.ts` (`approvals.decide.rest|ws|mcp`), so this
 * file carries no second role judgment.
 *
 * IDEMPOTENT BY CONSTRUCTION. `idempotency_key` is UNIQUE. A repeated
 * submission finds the first row and returns `idempotent` WITHOUT applying
 * again — that is what makes two concurrent decisions collapse onto one
 * effective approval. The row records no request payload (no tool input,
 * message or answers), only the target id, so an export cannot leak a secret.
 *
 * APPEND-ONLY. `schema.ts` installs `BEFORE UPDATE` / `BEFORE DELETE` triggers
 * that abort; the store exposes no mutating verb beyond `insert`.
 *
 * SINGLE-USER MODE. `mode.ts` gates the whole ledger: when shared-instance is
 * disabled, `decide()` applies the decision directly and writes nothing, so the
 * single-user approval behaviour is byte-for-byte what it was.
 */

import { userDb } from '@/modules/database/index.js';

import { authorize } from './gate.js';
import { isSharedInstanceEnabled } from './mode.js';
import { createSqliteApprovalLedgerStore } from './approval-ledger.store.js';
import type {
  ApprovalDecisionValue,
  ApprovalInsertResult,
  ApprovalLedgerEntry,
  ApprovalLedgerQuery,
  ApprovalLedgerStore,
  ApprovalResult,
  ApprovalSurface,
} from './approval-ledger.store.js';
import type { AuthMethod, Capability, DecisionReason, Principal, Role } from './contract.js';

export {
  APPROVAL_DECISIONS,
  APPROVAL_RESULTS,
  APPROVAL_SURFACES,
} from './approval-ledger.store.js';
export type {
  ApprovalDecisionValue,
  ApprovalInsertResult,
  ApprovalLedgerEntry,
  ApprovalLedgerQuery,
  ApprovalLedgerStore,
  ApprovalResult,
  ApprovalSurface,
} from './approval-ledger.store.js';

/** The gate operation each transport classifies its decision under. */
export const APPROVAL_OPERATIONS: Readonly<Record<ApprovalSurface, string>> = Object.freeze({
  rest: 'approvals.decide.rest',
  ws: 'approvals.decide.ws',
  mcp: 'approvals.decide.mcp',
});

/** What a caller asks the ledger to decide. */
export type ApprovalDecideInput = {
  readonly userId: string | number | null;
  readonly authMethod?: AuthMethod;
  readonly tokenId?: string | null;
  readonly surface: ApprovalSurface;
  readonly target: string;
  readonly idempotencyKey: string;
  readonly decision: ApprovalDecisionValue;
  /** The gate operation; defaults to the surface's approval operation. */
  readonly operation?: string;
};

/** The outcome of one decision. `applyResult` is the caller's own verdict, when it ran. */
export type ApprovalDecideOutcome = {
  readonly status: ApprovalResult;
  readonly entry: ApprovalLedgerEntry | null;
  readonly applyResult: ApprovalResult | undefined;
  readonly reason: DecisionReason | null;
};

/** The result of a management event recorded without applying business state. */
export type ApprovalRecordInput = ApprovalDecideInput & { readonly result?: ApprovalResult };

export type ApprovalLedgerDependencies = {
  readonly store?: ApprovalLedgerStore;
  readonly now?: () => Date;
  readonly enabled?: () => boolean;
  readonly resolveAccount?: (userId: number) => { role: Role; status: string } | null;
};

function defaultResolveAccount(userId: number): { role: Role; status: string } | null {
  const account = userDb.findAccountById(userId);
  return account === undefined ? null : { role: account.role, status: account.status };
}

/**
 * Builds the ledger over its store. The production singleton is below; a
 * criterion constructs its own over the real migrated database.
 */
export function createApprovalLedger(dependencies: ApprovalLedgerDependencies = {}) {
  const store = dependencies.store ?? createSqliteApprovalLedgerStore();
  const now = dependencies.now ?? (() => new Date());
  const enabled = dependencies.enabled ?? isSharedInstanceEnabled;
  const resolveAccount = dependencies.resolveAccount ?? defaultResolveAccount;

  function resolvePrincipal(input: ApprovalDecideInput): Principal | null {
    if (input.userId === null || input.userId === undefined) return null;
    const raw = String(input.userId).trim();
    const numeric = Number(raw);
    if (raw.length === 0 || !Number.isSafeInteger(numeric) || numeric <= 0) return null;
    const account = resolveAccount(numeric);
    if (account === null || account.status !== 'active') return null;
    return {
      userId: raw,
      role: account.role,
      authMethod: input.authMethod ?? 'session',
      ...(input.tokenId ? { tokenId: input.tokenId } : {}),
    };
  }

  function insert(
    input: ApprovalDecideInput,
    principal: Principal | null,
    capability: Capability | null,
    result: ApprovalResult,
    reason: string | null,
  ): ApprovalInsertResult {
    return store.insert({
      at: now().toISOString(),
      actorUserId: principal?.userId ?? null,
      actorRole: principal?.role ?? null,
      capability,
      surface: input.surface,
      operation: input.operation ?? APPROVAL_OPERATIONS[input.surface],
      target: input.target,
      decision: input.decision,
      result,
      reason,
      idempotencyKey: input.idempotencyKey,
    });
  }

  return {
    enabled,

    /**
     * Decides one approval and, only when the gate allows and the key is new,
     * runs `apply`.
     *
     * IDEMPOTENCY IS SYNCHRONOUS. The row is reserved (inserted) BEFORE
     * `apply` is awaited, so two concurrent submissions with one key cannot
     * both reach the effect: the first reserves synchronously, the second reads
     * the reservation back as `idempotent` and applies nothing. The row's
     * `result` therefore records the FIRST effective submission; the returned
     * `status`/`applyResult` carry the transport's own business verdict. A
     * Reader is `denied` before `apply` is reached.
     *
     * ACROSS PROCESSES the read above is not the guarantee — two processes can
     * both see "no row" and race the insert. The store reports whether THIS
     * call inserted the row, and a loser (another process's reservation won)
     * applies nothing and answers `idempotent`. Without that check both
     * processes would apply the decision, which is the duplicate approval the
     * ledger exists to prevent.
     */
    async decide(
      input: ApprovalDecideInput,
      apply: () => ApprovalResult | Promise<ApprovalResult>,
      precheck?: () => ApprovalResult | null,
    ): Promise<ApprovalDecideOutcome> {
      if (!enabled()) {
        const applyResult = await apply();
        return { status: applyResult, entry: null, applyResult, reason: null };
      }
      const operation = input.operation ?? APPROVAL_OPERATIONS[input.surface];
      const principal = resolvePrincipal(input);
      const gate = authorize(principal, { operation });
      const existing = store.findByIdempotencyKey(input.idempotencyKey);
      if (existing !== null) {
        return { status: 'idempotent', entry: existing, applyResult: undefined, reason: null };
      }
      if (!gate.allowed) {
        const { entry, inserted } = insert(input, principal, gate.capability, 'denied', gate.reason);
        if (!inserted) return { status: 'idempotent', entry, applyResult: undefined, reason: null };
        return { status: 'denied', entry, applyResult: undefined, reason: gate.reason };
      }
      // A surface whose business layer can answer synchronously (another caller
      // already settled this request) records that verdict instead of claiming
      // an application that will not happen.
      const prechecked = precheck?.() ?? null;
      if (prechecked !== null && prechecked !== 'applied') {
        const { entry, inserted } = insert(input, principal, gate.capability, prechecked, null);
        if (!inserted) return { status: 'idempotent', entry, applyResult: undefined, reason: null };
        return { status: prechecked, entry, applyResult: prechecked, reason: null };
      }
      // Reserve synchronously; the `await` below is where a competing caller
      // would otherwise slip in.
      const { entry, inserted } = insert(input, principal, gate.capability, 'applied', null);
      if (!inserted) {
        // Another process reserved this key first. It owns the effect; this
        // caller must not apply a second time.
        return { status: 'idempotent', entry, applyResult: undefined, reason: null };
      }
      const applyResult = await apply();
      return { status: applyResult, entry, applyResult, reason: null };
    },

    /** Records a management event (no business state to apply). */
    record(input: ApprovalRecordInput): ApprovalDecideOutcome {
      if (!enabled()) return { status: 'applied', entry: null, applyResult: undefined, reason: null };
      const operation = input.operation ?? APPROVAL_OPERATIONS[input.surface];
      const principal = resolvePrincipal(input);
      const gate = authorize(principal, { operation });
      const existing = store.findByIdempotencyKey(input.idempotencyKey);
      if (existing !== null) {
        return { status: 'idempotent', entry: existing, applyResult: undefined, reason: null };
      }
      if (!gate.allowed) {
        const { entry, inserted } = insert(input, principal, gate.capability, 'denied', gate.reason);
        if (!inserted) return { status: 'idempotent', entry, applyResult: undefined, reason: null };
        return { status: 'denied', entry, applyResult: undefined, reason: gate.reason };
      }
      const result = input.result ?? 'applied';
      const { entry, inserted } = insert(input, principal, gate.capability, result, null);
      if (!inserted) return { status: 'idempotent', entry, applyResult: undefined, reason: null };
      return { status: result, entry, applyResult: result, reason: null };
    },

    /** Rows matching an auditor's filter, oldest first. */
    query(filter: ApprovalLedgerQuery = {}): ApprovalLedgerEntry[] {
      return store.query(filter);
    },

    /** The auditable export MU-11 may pin: no payload, no secret, just the rows. */
    exportLedger(filter: ApprovalLedgerQuery = {}) {
      return {
        format: 'shared-instance-approval-ledger/v1',
        exportedAt: now().toISOString(),
        entries: store.query(filter),
      };
    },
  };
}

/** The process-wide ledger every approval surface writes through. */
export const approvalLedger = createApprovalLedger();
