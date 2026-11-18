/**
 * The registration and dispatch seam for Claude's resident host readings — the
 * BEHAVIOUR half of the extension point.
 *
 * `ClaudeResidentHostDriver` is the single file every resident behaviour used to
 * be added to. The readings it answers — what a live host holds, what the CLI's
 * queue says, what the ledger recorded — are all *reads of host state*, and they
 * were inlined in a 6k-line class, so adding one meant editing the centre. This
 * file is the escape hatch: a reading is a handler with a name, a source, and a
 * `handle(context, appSessionId)` body, registered from outside the driver.
 *
 * The driver keeps its public method signatures (`IProviderHostDriver` is
 * unchanged) and the bodies become one-line delegations to {@link
 * ClaudeResidentOutcomeRegistry.dispatch}. Nothing about the readings changes:
 * the shipped handlers are the previous bodies moved verbatim into
 * `claude-resident-outcome-handlers.ts`, and the criterion in
 * `tests/claude-resident-outcome-registry.test.ts` holds a spot reading of each
 * simple one to the old answer.
 *
 * ## The data half is a leaf — the dependency runs one way
 *
 * The reading API types and the shipped handler TABLE live in
 * `claude-resident-outcome-handlers.ts`, which imports the registry module for
 * nothing: the direction is registry → handlers only. This file imports the
 * table and the types from it, owns {@link ClaudeResidentOutcomeRegistry} and
 * `createDefaultClaudeResidentOutcomeRegistry()` (the factory that assembles the
 * shipped set), and re-exports the types so existing consumers keep their import
 * path. The one-way direction — and the resulting absence of both files from the
 * package's file-level SCC — is pinned by case (k) in
 * `server/shared/tests/server-import-cycle-budget.test.ts`.
 *
 * ## Registration is outside the driver, deliberately
 *
 * {@link ClaudeResidentOutcomeRegistry} holds no default handlers of its own, and
 * this file imports nothing from the driver except types. The shipped set is
 * built by `createDefaultClaudeResidentOutcomeRegistry()` from the table in the
 * sibling handler file — so "a reading exists" is answered by a file next to the
 * driver rather than by the driver itself, and a criterion can register a probe
 * handler from a third file and watch the driver dispatch to it (handler source
 * ≠ driver path).
 *
 * ## Dispatch when nothing is registered
 *
 * `dispatch` returns `null` rather than throwing. Every reading the driver
 * exposes already answers `null` for "cannot say" (a session this driver is not
 * hosting), so an unregistered reading degrades to the same conservative answer
 * instead of turning a read into a crash. The negative-control arm of the
 * criterion is exactly this: unregister a handler, dispatch again, and the
 * handler must not run.
 *
 * Consumers: `claude-host-driver.provider.ts` (the dispatch half and the default
 * registry factory) and `tests/claude-resident-outcome-registry.test.ts` (the
 * criterion).
 */
import {
  CLAUDE_RESIDENT_OUTCOME_HANDLERS,
  type ClaudeResidentOutcomeContext,
  type ClaudeResidentOutcomeDispatch,
  type ClaudeResidentOutcomeHandler,
  type ClaudeResidentOutcomeName,
} from './claude-resident-outcome-handlers.js';

// The reading API types are declared in the leaf data module; re-exported here
// so existing consumers (the driver, the criteria, the compatibility barrel)
// keep one import path for the whole extension point.
export type {
  ClaudeResidentOutcomeContext,
  ClaudeResidentOutcomeDispatch,
  ClaudeResidentOutcomeHandler,
  ClaudeResidentOutcomeName,
} from './claude-resident-outcome-handlers.js';

/**
 * A registry of reading handlers, keyed by the kind each answers.
 *
 * `register` replaces an existing handler for the same kind (that is how a
 * criterion installs a probe over the shipped one) and `unregister` removes it.
 * `dispatch` is the only execution path: without a registered handler it
 * returns `null` and never calls anything.
 */
export class ClaudeResidentOutcomeRegistry {
  private readonly handlers = new Map<ClaudeResidentOutcomeName, ClaudeResidentOutcomeHandler>();

  /** Installs (or replaces) the handler for the kind it names; returns this registry. */
  register(handler: ClaudeResidentOutcomeHandler): ClaudeResidentOutcomeRegistry {
    this.handlers.set(handler.name, handler);
    return this;
  }

  /** Removes the handler for a kind. Returns whether one was registered. */
  unregister(name: ClaudeResidentOutcomeName): boolean {
    return this.handlers.delete(name);
  }

  /** Whether a kind currently has a handler. */
  has(name: ClaudeResidentOutcomeName): boolean {
    return this.handlers.has(name);
  }

  /** The handler for a kind, or `null` when none is registered. */
  handlerFor<TResult = unknown>(name: ClaudeResidentOutcomeName): ClaudeResidentOutcomeHandler<TResult> | null {
    return (this.handlers.get(name) as ClaudeResidentOutcomeHandler<TResult> | undefined) ?? null;
  }

  /** The kinds that currently have a handler, in registration order. */
  names(): ClaudeResidentOutcomeName[] {
    return [...this.handlers.keys()];
  }

  /**
   * Runs the handler registered for `name` and reports what it answered.
   *
   * `null` means "nothing is registered for this kind" — the handler was never
   * registered or was unregistered — and in that case no handler body runs. The
   * driver turns that into its own conservative `null` reading.
   */
  dispatch<TResult = unknown>(
    name: ClaudeResidentOutcomeName,
    context: ClaudeResidentOutcomeContext,
    appSessionId: string,
  ): ClaudeResidentOutcomeDispatch<TResult> | null {
    const handler = this.handlerFor<TResult>(name);
    if (!handler) {
      return null;
    }
    return { handler, value: handler.handle(context, appSessionId) };
  }
}

/**
 * Builds the registry the driver ships with.
 *
 * A fresh registry per driver (not a module-level singleton): a criterion's
 * probe registration must not leak into another driver, and the shipped set is
 * re-registered from {@link CLAUDE_RESIDENT_OUTCOME_HANDLERS} so the default
 * dispatch path is exactly the leaf data module's list.
 *
 * This factory is the one piece of behaviour that used to live with the table:
 * it belongs here because it constructs a {@link ClaudeResidentOutcomeRegistry},
 * and keeping it in the data file is what made handlers ↔ registry a two-way
 * import. The table itself stays in the leaf; this side only reads it.
 *
 * Consumers: `ClaudeResidentHostDriver`'s constructor, and the criterion, which
 * builds its own registry to register a probe over a shipped handler.
 */
export function createDefaultClaudeResidentOutcomeRegistry(): ClaudeResidentOutcomeRegistry {
  const registry = new ClaudeResidentOutcomeRegistry();
  for (const handler of CLAUDE_RESIDENT_OUTCOME_HANDLERS) {
    registry.register(handler);
  }
  return registry;
}
