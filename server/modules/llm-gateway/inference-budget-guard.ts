/**
 * The per-profile budget guard: sliding-window call caps and a per-run output-token
 * ceiling.
 *
 * WHY BEFORE THE CALL. A refusal must not spend an upstream call, so `assertAllowed`
 * runs first and throws a typed `budget-exceeded`. `recordCall` then counts the
 * attempt; `recordOutputTokens` adds what the upstream reported. The guard owns the
 * clock (injectable) so a criterion can advance a minute without sleeping.
 *
 * IN-MEMORY BY DESIGN. The budget is a guard against a runaway feature in this
 * process, not a billing ledger; the usage ledgers stay the durable record.
 */
import { inferenceError } from './inference-errors.js';
import type { InferenceProfile } from './inference-profile.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type InferenceBudgetGuardOptions = {
  now?: () => number;
};

export class InferenceBudgetGuard {
  readonly #now: () => number;
  readonly #calls = new Map<string, number[]>();
  readonly #runTokens = new Map<string, number>();

  constructor(options: InferenceBudgetGuardOptions = {}) {
    this.#now = options.now ?? (() => Date.now());
  }

  /** Throw `budget-exceeded` when this profile/run may not make another call. */
  assertAllowed(profile: InferenceProfile, runId: string | null): void {
    const now = this.#now();
    const calls = (this.#calls.get(profile.id) ?? []).filter((at) => now - at < DAY_MS);
    this.#calls.set(profile.id, calls);
    const inMinute = calls.filter((at) => now - at < MINUTE_MS).length;
    if (inMinute >= profile.budget.callsPerMinute) {
      throw inferenceError('budget-exceeded', `the inference profile has used its ${profile.budget.callsPerMinute}-call minute budget`, 'calls-per-minute');
    }
    if (calls.length >= profile.budget.callsPerDay) {
      throw inferenceError('budget-exceeded', `the inference profile has used its ${profile.budget.callsPerDay}-call daily budget`, 'calls-per-day');
    }
    const spent = this.#runTokens.get(this.#runKey(profile, runId)) ?? 0;
    const runCeiling = profile.budget.maxOutputTokensPerRun;
    if (runCeiling !== undefined && spent >= runCeiling) {
      throw inferenceError(
        'budget-exceeded',
        `this run has used its ${runCeiling}-token output budget`,
        'output-tokens-per-run',
      );
    }
  }

  /** Count one attempt; called after `assertAllowed` and immediately before the call. */
  recordCall(profile: InferenceProfile): void {
    const calls = this.#calls.get(profile.id) ?? [];
    calls.push(this.#now());
    this.#calls.set(profile.id, calls);
  }

  /** Add the tokens the upstream reported to this run's ceiling. */
  recordOutputTokens(profile: InferenceProfile, runId: string | null, tokens: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const key = this.#runKey(profile, runId);
    this.#runTokens.set(key, (this.#runTokens.get(key) ?? 0) + tokens);
  }

  /** The tokens already spent by one run (a criterion reads it; callers do not). */
  runOutputTokens(profileId: string, runId: string | null): number {
    return this.#runTokens.get(`${profileId}:${runId ?? 'default'}`) ?? 0;
  }

  #runKey(profile: InferenceProfile, runId: string | null): string {
    return `${profile.id}:${runId ?? 'default'}`;
  }
}
