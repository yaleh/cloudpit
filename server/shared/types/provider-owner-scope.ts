/**
 * How one provider scopes its session artifacts.
 *
 * `required` means an artifact belongs to one application user and every read
 * is an authorization decision: the caller must name the owner, and a missing
 * or foreign owner is refused. `none` means the artifacts belong to the
 * process; an owner id carries no meaning and must not narrow the read.
 */
export type ProviderOwnerScope = 'required' | 'none';

/**
 * The owner-scope declaration of every mounted provider.
 *
 * Stated once, as data, so the persistence layer, the session services and the
 * provider's own artifact strategy read the same fact. A provider-name equality
 * branch at any of those call sites is exactly the copy-paste this table
 * removes: the next owner-scoped provider adds its row and nothing else — no
 * SQL builder, no service, no watcher gains a new branch.
 *
 * The `debug` row is the debug agent: the registry mounts it under its own id
 * (outside the `LLMProvider` union) when `DEBUG_AGENT` is set, and its sessions
 * live in a process-local scratch root owned by nobody. It is declared here
 * explicitly for the same reason every other provider is — fail-closed means an
 * undeclared id reads as `required`, and the debug agent's creation path
 * carries no application user.
 */
const PROVIDER_OWNER_SCOPE: Readonly<Record<string, ProviderOwnerScope | undefined>> = {
  claude: 'none',
  codex: 'none',
  cursor: 'none',
  opencode: 'none',
  agy: 'none',
  codebuddy: 'none',
  dsh: 'required',
  debug: 'none',
};

/**
 * The owner-scope declaration of `provider`.
 *
 * FAIL-CLOSED: only an EXPLICIT `none` row means process scope. An unknown
 * provider has no row, and reading it as `none` is the silent widening this
 * function exists to prevent — the read would fall back to process-global rows
 * with no owner filter applied at all. An unknown provider therefore reads as
 * `required`, which makes every caller refuse until the provider declares.
 */
export function readProviderOwnerScope(provider: string): ProviderOwnerScope {
  return PROVIDER_OWNER_SCOPE[provider] === 'none' ? 'none' : 'required';
}

/** Whether one provider's artifacts are scoped to (and authorized by) an owner. */
export function isOwnerScopedProvider(provider: string): boolean {
  return readProviderOwnerScope(provider) === 'required';
}
