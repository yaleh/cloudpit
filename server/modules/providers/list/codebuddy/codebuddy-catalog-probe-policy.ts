/**
 * The lifecycle policy for CodeBuddy's live catalog discovery.
 *
 * The facet (`codebuddy-models.provider.ts`) owns the recorded list and the
 * fallback row; this class owns WHEN a disposable ACP probe may run. Keeping
 * the policy here leaves the facet below the architecture ratchet's new-file
 * ceiling and makes the timing rules (single-flight, success TTL, failure
 * backoff, a manual-refresh escape hatch) testable against an injected clock.
 *
 * The probe itself lives in `host/codebuddy-catalog-probe.ts`; this module only
 * accepts the injected function, so a unit test that never installs one has no
 * way to spawn a CLI.
 */

/** A live catalog read; resolves with the `models` block of a disposable `session/new`. */
export type CodebuddyCatalogProbe = () => Promise<unknown>;

export type CodebuddyCatalogProbePolicyOptions = {
  /** The facet's current row count; 0 means a cold catalog worth warming. */
  recordedCount: () => number;
  /** Records the probe's `models` block into the facet. */
  record: (models: unknown) => void;
  /** Injectable clock, so a criterion can drive the TTL/backoff windows. */
  now?: () => number;
  /** How long a successful probe is considered fresh. */
  probeTtlMs?: number;
  /** How long a failed probe suppresses the automatic cold-read retry. */
  probeFailureBackoffMs?: number;
  /** The floor between two probes, including an explicit user refresh. */
  probeMinIntervalMs?: number;
};

/** The number of rows a `models` block advertises; 0 for a malformed or absent block. */
export function countProbedModels(models: unknown): number {
  if (models === null || typeof models !== 'object') {
    return 0;
  }
  const availableModels = (models as { availableModels?: unknown }).availableModels;
  return Array.isArray(availableModels) ? availableModels.length : 0;
}

export class CodebuddyCatalogProbePolicy {
  private probe: CodebuddyCatalogProbe | null = null;

  private inFlight: Promise<void> | null = null;

  private lastAttemptAt = Number.NEGATIVE_INFINITY;

  private lastSucceededAt = Number.NEGATIVE_INFINITY;

  private lastFailedAt = Number.NEGATIVE_INFINITY;

  private readonly recordedCount: () => number;

  private readonly record: (models: unknown) => void;

  private readonly now: () => number;

  private readonly probeTtlMs: number;

  private readonly probeFailureBackoffMs: number;

  private readonly probeMinIntervalMs: number;

  constructor(options: CodebuddyCatalogProbePolicyOptions) {
    this.recordedCount = options.recordedCount;
    this.record = options.record;
    this.now = options.now ?? Date.now;
    this.probeTtlMs = options.probeTtlMs ?? 60_000;
    this.probeFailureBackoffMs = options.probeFailureBackoffMs ?? 15_000;
    this.probeMinIntervalMs = options.probeMinIntervalMs ?? 5_000;
  }

  /** Installs the discovery seam; only a server entry point calls this. */
  setProbe(probe: CodebuddyCatalogProbe): void {
    this.probe = probe;
  }

  /** Forgets the timing history so a cleared catalog may be warmed again. */
  reset(): void {
    this.lastAttemptAt = Number.NEGATIVE_INFINITY;
    this.lastSucceededAt = Number.NEGATIVE_INFINITY;
    this.lastFailedAt = Number.NEGATIVE_INFINITY;
  }

  /**
   * Warms an empty catalog from the first read, without making that read wait
   * for the CLI. The picker's `?refresh=1` path awaits {@link refresh}, which
   * shares this in-flight read.
   */
  warm(): void {
    if (this.probe === null || this.recordedCount() > 0 || this.inFlight !== null) {
      return;
    }
    void this.refresh('cold-read');
  }

  /**
   * A bounded, single-flight discovery read.
   *
   * `reason === 'user-refresh'` bypasses the success TTL and the failure
   * backoff, but never the minimum interval. A failed probe keeps the previous
   * catalog untouched: clearing it would turn a transient CLI failure into
   * "only Hy4".
   */
  async refresh(reason: string = 'unknown'): Promise<void> {
    if (this.probe === null) {
      return;
    }
    if (this.inFlight !== null) {
      await this.inFlight;
      return;
    }

    const now = this.now();
    if (now - this.lastAttemptAt < this.probeMinIntervalMs) {
      return;
    }
    if (reason !== 'user-refresh') {
      const successFresh = this.recordedCount() > 0
        && now - this.lastSucceededAt < this.probeTtlMs;
      const failureFresh = this.lastFailedAt > this.lastSucceededAt
        && now - this.lastFailedAt < this.probeFailureBackoffMs;
      if (successFresh || failureFresh) {
        return;
      }
    }

    this.lastAttemptAt = now;
    this.inFlight = (async () => {
      const startedAt = this.now();
      try {
        const models = await this.probe!();
        const count = countProbedModels(models);
        if (count === 0) {
          throw new Error('the probe returned no availableModels');
        }
        this.record(models);
        this.lastSucceededAt = this.now();
        console.log(
          `[codebuddy-models] probe reason=${reason} models=${count} ` +
            `durationMs=${this.now() - startedAt}`,
        );
      } catch (error) {
        this.lastFailedAt = this.now();
        console.warn(
          `[codebuddy-models] probe failed reason=${reason} ` +
            `durationMs=${this.now() - startedAt}: ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        this.inFlight = null;
      }
    })();
    await this.inFlight;
  }
}
