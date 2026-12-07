import path from 'node:path';

import type { AnyRecord } from '@/shared/types.js';

/**
 * The launch facts one agy ACP process is spawned with.
 *
 * `agy acp` takes its working directory as `session/new`'s `cwd`, not as a
 * process flag, but the process itself is still started in the session's
 * project directory so relative tool paths and the CLI's own cwd agree. Model,
 * effort and permission mode are applied through ACP verbs after the session
 * is created; only the executable and its environment belong here.
 */
export type AgyResidentLaunchFacts = {
  /** Executable name or absolute path (`AGY_BIN` overrides the default). */
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
};

/** Reads a non-empty string off the options bag. */
function optionString(options: AnyRecord, key: string): string | null {
  const value = options[key];
  return typeof value === 'string' && value ? value : null;
}

/** The project directory a turn or launch should work in. */
export function agyResidentCwd(options: AnyRecord): string {
  return optionString(options, 'cwd')
    ?? optionString(options, 'projectPath')
    ?? process.cwd();
}

/** The model a turn asked for, or null when the session's own default stands. */
export function agyResidentModel(options: AnyRecord): string | null {
  return optionString(options, 'model');
}

/**
 * Compiles the launch for one session from the options the next turn would
 * have carried.
 *
 * `mcpServers` is deliberately empty at the protocol level: the M1 MCP facet is
 * user-scoped configuration the CLI reads itself, and `session/new`'s list is
 * for servers the *client* proxies. Sending the app's own list here would claim
 * a transport this milestone does not build.
 */
export function agyResidentLaunchFacts(options: AnyRecord): AgyResidentLaunchFacts {
  const env: NodeJS.ProcessEnv = { ...process.env };
  return {
    command: process.env.AGY_BIN || 'agy',
    args: ['acp'],
    cwd: path.resolve(agyResidentCwd(options)),
    env,
  };
}
