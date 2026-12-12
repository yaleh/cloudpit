import {
  startAcpProcess,
  type AcpChild,
  type AcpLaunch,
  type AcpProcess,
  type AcpStopResult,
} from '@/modules/providers/shared/base/acp-transport.js';

/**
 * Owner of one `agy acp` child and of the process group it leads.
 *
 * `agy acp` is the Antigravity CLI's ACP stdio server. It is a native launcher
 * that may start worker processes (`--process-per-session` is a documented
 * mode), so stopping only the direct child can leave descendants holding the
 * conversation's state files. The spawn/group machine is shared with every
 * other ACP learner in `shared/base/acp-transport.ts`; only the default command
 * (`agy acp`) is agy's own.
 *
 * Consumed by `agy-acp-connection.ts` (the only production caller) and by the
 * M2 criterion, which spawns the fake `agy` through this same path and then
 * probes the group for residue.
 */

export type AgyAcpProcessOptions = AcpLaunch;

export type AgyAcpStopResult = AcpStopResult;

/** The standard descriptor shape the connection reads: stdin, stdout and stderr all piped. */
export type AgyAcpChild = AcpChild;

export type AgyAcpProcess = AcpProcess;

/** Starts `agy acp` as the leader of its own process group. */
export function startAgyAcpProcess(options: AgyAcpProcessOptions = {}): AgyAcpProcess {
  return startAcpProcess(options, { command: 'agy', args: ['acp'] });
}
