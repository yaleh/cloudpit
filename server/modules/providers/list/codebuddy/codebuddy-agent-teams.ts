/**
 * The Agent Teams gate for the codebuddy resident host.
 *
 * codebuddy 2.190.0 enables Agent Teams unless
 * `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS` is exactly the literal `'0'`: its
 * `TeamManager.isEnabled()` returns false only for `'0'`, while unset and
 * `'false'` both leave teams on. Cloudpit cannot consume the team frames yet
 * (the normalizer reads only `session_info_update.title`; teammate transcript
 * ownership and wake-up turns are not modelled), so the launch env must pin the
 * switch closed rather than inherit the operator's ambient value.
 *
 * Opt-in precedence: `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` is Cloudpit's own
 * experiment switch and opens the gate for an isolated instance. Every other
 * value — unset, `'0'`, `'false'`, `'true'` — keeps it closed, and an ambient
 * `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=1` from the operator's shell does
 * NOT open it: the resolved launch env always overwrites that key.
 *
 * The child env is the server env (PATH/HOME/credentials) with one key
 * replaced, never a bare env object.
 */

/** codebuddy's own switch; only the literal `'0'` disables Agent Teams. */
export const CODEBUDDY_AGENT_TEAMS_ENV = 'CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS';

/** Cloudpit's opt-in for an isolated experiment; only `'1'` enables it. */
export const CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV = 'CLOUDPIT_CODEBUDDY_AGENT_TEAMS';

/**
 * Resolves the launch env for one `codebuddy --acp` process.
 *
 * Pure: the input (default `process.env`) is not mutated and a fresh object is
 * returned, so every start path can call the same helper and hand the result
 * to the driver's launch facts.
 */
export function resolveCodebuddyAgentTeamsEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const optIn = env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV];
  const enabled = typeof optIn === 'string' && optIn.trim() === '1';
  return {
    ...env,
    [CODEBUDDY_AGENT_TEAMS_ENV]: enabled ? '1' : '0',
  };
}
