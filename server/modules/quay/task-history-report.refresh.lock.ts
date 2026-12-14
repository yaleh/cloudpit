import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * The cross-process single-flight lock for a project's manual report generation (THSR-005).
 *
 * Split from the refresh service so the service stays under the 260-line new-file ceiling and the
 * lock's one rule — "a dead or too-old owner is superseded" — has one home. The record lives at
 * `<runsRoot>/.refresh.lock`; it is the only file the HTTP layer writes.
 */

export type LockRecord = {
  pid: number;
  runId: string;
  startedAt: string;
  childPid: number | null;
  projectId: string | null;
};

export function lockFileOf(runsRoot: string): string {
  return path.join(runsRoot, '.refresh.lock');
}

export function readLock(file: string): LockRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return {
      pid: typeof record.pid === 'number' ? record.pid : -1,
      runId: typeof record.runId === 'string' ? record.runId : '',
      startedAt: typeof record.startedAt === 'string' ? record.startedAt : '',
      childPid: typeof record.childPid === 'number' ? record.childPid : null,
      projectId: typeof record.projectId === 'string' ? record.projectId : null,
    };
  } catch {
    return null;
  }
}

/** True for a live pid; `EPERM` means alive but not ours and still counts. */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EPERM';
  }
}

/**
 * A lock is live when its orchestrator child is alive, or when a DIFFERENT live server wrote it
 * recently. A record this process wrote is leftover: `start()` checks its in-memory claim before
 * it ever reaches the lock, so a same-pid record can only be from a finished/crashed run.
 */
export function isLockLive(
  record: LockRecord,
  nowMs: number,
  staleMs: number,
  isAlive: (pid: number) => boolean = processAlive,
): boolean {
  if (record.pid === process.pid) return false;
  if (record.childPid !== null && isAlive(record.childPid)) return true;
  if (!isAlive(record.pid)) return false;
  const started = Date.parse(record.startedAt);
  return Number.isNaN(started) || nowMs - started < staleMs;
}

export async function writeLock(file: string, record: LockRecord, exclusive: boolean): Promise<boolean> {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record), exclusive ? { flag: 'wx' } : undefined);
    return true;
  } catch (error) {
    if (exclusive && typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

/** Takes the lock, superseding a stale one; `false` means another live run owns it. */
export async function acquireLock(
  file: string,
  record: LockRecord,
  nowMs: number,
  staleMs: number,
  isAlive: (pid: number) => boolean = processAlive,
): Promise<boolean> {
  if (await writeLock(file, record, true)) return true;
  const existing = readLock(file);
  if (existing !== null && isLockLive(existing, nowMs, staleMs, isAlive)) return false;
  await fsp.rm(file, { force: true }).catch(() => undefined);
  return writeLock(file, record, true).catch(() => false);
}

/** Releases only OUR run's lock, so a superseding run's claim is never deleted. */
export async function releaseLock(file: string, runId: string): Promise<void> {
  const current = readLock(file);
  if (current !== null && current.runId === runId) await fsp.rm(file, { force: true }).catch(() => undefined);
}
