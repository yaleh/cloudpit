/**
 * The command-receipt RETENTION schedule and its operator reading
 * (gap-command-receipt-retention-observability).
 *
 * `command_receipts` carries a bounded `retain_until` and the repository exposes `sweepExpired`, but
 * nothing scheduled it: rows grew without bound and no reading said how many lived or when the last
 * sweep ran. This module is the ONE scheduler — a pass at boot (deferred off the boot path when the
 * caller asks) and one every interval — plus the diagnostics projection the settings surface
 * reports: how many receipts exist, the oldest accept instant, the retention bound and the last
 * sweep's instant, deleted count and failure. A sweep or a read that throws is logged and leaves the
 * process running. Nothing here replays a command or deletes a receipt before its bound: the sweep
 * is the repository's strict `retain_until < at`, and a row already in `unknown` is never
 * transitioned by this module.
 *
 * No module-level mutable state: the production accessor keeps its active handle in a closure, so
 * the architecture ratchet's module-state reading stays zero.
 */
import { errorMessage } from '@/shared/utils.js';

import type { DurableCommandReceiptRepository } from './durable-command-receipt-repository.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The shipped sweep cadence: once a day, matching the other retention passes. */
export const DEFAULT_COMMAND_RECEIPT_SWEEP_INTERVAL_MS = MS_PER_DAY;

/** One sweep's outcome as an operator reads it. `at` is the sweep instant (ISO-8601). */
export type CommandReceiptSweepOutcome = {
  at: string;
  swept: number;
  ok: boolean;
  error: string | null;
};

/** The diagnostics reading the settings surface reports. */
export type CommandReceiptRetentionDiagnostics = {
  /** How many receipts exist right now; null when the read itself failed. */
  total: number | null;
  /** The oldest surviving receipt's accept instant (ISO-8601), or null when none/read failed. */
  oldestAcceptedAt: string | null;
  /** The retention bound this process applies to a newly accepted receipt. */
  retentionMs: number;
  /** The most recent sweep, or null before the first one. */
  lastSweep: CommandReceiptSweepOutcome | null;
  /** Why the live count/oldest read failed, or null. */
  error: string | null;
};

/** The reads the scheduler needs; the production repository supplies all three. */
export type CommandReceiptRetentionSource = Pick<
  DurableCommandReceiptRepository,
  'sweepExpired' | 'countReceipts' | 'oldestAcceptedAt'
>;

export type CommandReceiptRetentionOptions = {
  source: CommandReceiptRetentionSource;
  /** The retention bound being applied (reported; the repository owns the persisted bound). */
  retentionMs: number;
  intervalMs?: number;
  now?: () => number;
  /** Delay before the first (startup) sweep. 0 runs it immediately (a caller already past DB init). */
  startupDelayMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  /** Where a sweep or read failure is reported; defaults to `console.warn`. */
  log?: (message: string) => void;
};

export type CommandReceiptRetention = {
  diagnostics(): CommandReceiptRetentionDiagnostics;
  sweepNow(): CommandReceiptSweepOutcome;
  stop(): void;
};

/** A timer handle's `unref` when it has one; a fake injected by a test need not. */
function unref(handle: unknown): void {
  if (
    typeof handle === 'object' &&
    handle !== null &&
    'unref' in handle &&
    typeof (handle as { unref?: unknown }).unref === 'function'
  ) {
    (handle as { unref: () => void }).unref();
  }
}

/**
 * Starts the retention schedule: one pass at boot and one every `intervalMs`. Both timers are
 * unref'd so a waiting sweep can never keep a shutting-down process alive. A throwing sweep is
 * recorded on `lastSweep.ok = false` and logged; it never propagates, so the server stays up.
 */
export function startCommandReceiptRetention(
  options: CommandReceiptRetentionOptions,
): CommandReceiptRetention {
  const now = options.now ?? (() => Date.now());
  const intervalMs = options.intervalMs ?? DEFAULT_COMMAND_RECEIPT_SWEEP_INTERVAL_MS;
  const startupDelayMs = options.startupDelayMs ?? 0;
  const schedule = options.setInterval ?? ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
  const defer = options.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const log = options.log ?? ((message: string) => console.warn(message));

  let lastSweep: CommandReceiptSweepOutcome | null = null;

  const sweepNow = (): CommandReceiptSweepOutcome => {
    const at = now();
    const stamp = new Date(at).toISOString();
    try {
      const swept = options.source.sweepExpired(at);
      lastSweep = { at: stamp, swept, ok: true, error: null };
    } catch (error) {
      const message = errorMessage(error);
      lastSweep = { at: stamp, swept: 0, ok: false, error: message };
      log(`[WARN] Command receipt retention sweep failed: ${message}`);
    }
    return lastSweep;
  };

  const diagnostics = (): CommandReceiptRetentionDiagnostics => {
    try {
      const total = options.source.countReceipts();
      const oldestAcceptedAt = options.source.oldestAcceptedAt();
      return { total, oldestAcceptedAt, retentionMs: options.retentionMs, lastSweep, error: null };
    } catch (error) {
      const message = errorMessage(error);
      log(`[WARN] Command receipt diagnostics read failed: ${message}`);
      return {
        total: null,
        oldestAcceptedAt: null,
        retentionMs: options.retentionMs,
        lastSweep,
        error: message,
      };
    }
  };

  if (startupDelayMs <= 0) {
    sweepNow();
  } else {
    unref(defer(sweepNow, startupDelayMs));
  }
  const intervalHandle = schedule(sweepNow, intervalMs);
  unref(intervalHandle);

  return {
    diagnostics,
    sweepNow,
    stop() {
      globalThis.clearInterval(intervalHandle as ReturnType<typeof globalThis.setInterval>);
    },
  };
}

/**
 * The process's ONE retention schedule, owned in a closure so a reader running before the schedule
 * starts (a bare route test) sees null instead of a half-built handle.
 */
type CommandReceiptRetentionRegistry = {
  start(options: CommandReceiptRetentionOptions): CommandReceiptRetention;
  read(): CommandReceiptRetentionDiagnostics | null;
};

function createCommandReceiptRetentionRegistry(): CommandReceiptRetentionRegistry {
  let active: CommandReceiptRetention | null = null;
  return {
    start(options) {
      const retention = startCommandReceiptRetention(options);
      active = retention;
      return retention;
    },
    read() {
      return active === null ? null : active.diagnostics();
    },
  };
}

const productionCommandReceiptRetention = createCommandReceiptRetentionRegistry();

/** Starts the process's ONE retention schedule; the settings surface reads it back below. */
export function startProductionCommandReceiptRetention(
  options: CommandReceiptRetentionOptions,
): CommandReceiptRetention {
  return productionCommandReceiptRetention.start(options);
}

/** The diagnostics the settings surface reports, or null before the schedule started. */
export function readCommandReceiptRetentionDiagnostics(): CommandReceiptRetentionDiagnostics | null {
  return productionCommandReceiptRetention.read();
}
