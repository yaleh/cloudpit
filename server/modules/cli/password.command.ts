/**
 * `cloudpit passwd` — local password change and recovery. It drives the SAME
 * shared-instance credential use cases as the Web/API (`AccountCredentials` /
 * `PasswordChange`), so hashing, policy and the atomic `session_version` write stay
 * one implementation — and it works while the HTTP server is stopped.
 *
 * Security: a password is never accepted on argv (`--password` is refused);
 * interactive input is read with echo off; automation is `--reset --password-stdin`
 * only; `--reset` authorizes through the Owner gate with a local service principal.
 * Cross-process limit: cookies are refused on their NEXT request/frame; explicit
 * CLI/MCP bearer tokens are not auto-revoked.
 * Exit codes: 0 success, 1 authentication/runtime failure, 2 usage refusal.
 */
import type { CliOutput } from '@/shared/types.js';
import type { AccountCredentials, PasswordChangeService, Principal } from '@/modules/auth/index.js';

import {
  PasswordPromptCancelled,
  PasswordPromptRequiresTerminal,
  type SecretReader,
  type StdinSecretReader,
} from './password-prompt.js';

export type PasswordCommandServices = {
  credentials: AccountCredentials;
  passwordChange: PasswordChangeService;
  findUserIdByUsername(username: string): number | null;
  listActiveUsernames(): string[];
};

export type PasswordCommandDependencies = {
  output: CliOutput;
  createServices(databasePath: string | null): Promise<PasswordCommandServices>;
  readSecret: SecretReader;
  readSecretFromStdin: StdinSecretReader;
  /** Override for the criterion; production is the local-operator service identity. */
  servicePrincipal?: Principal;
};

/** Local operators already hold write access to `auth.db`; that IS the authorization. */
const SERVICE_PRINCIPAL: Principal = { userId: 'cli', role: 'owner', authMethod: 'service' };

type ParsedPasswordArguments = {
  username: string | null;
  reset: boolean;
  passwordStdin: boolean;
  databasePath: string | null;
  help: boolean;
  error: string | null;
};

function passwordHelpText(): string {
  return `Usage:
  cloudpit passwd [username]
  cloudpit passwd --user <name> --reset [--password-stdin]

Self-service (terminal prompt, echo off): cloudpit passwd [alice]
Owner-style reset (no current password):  cloudpit passwd --user alice --reset

Options:
  --user <name>           Account to operate on
  --reset                 Reset without the target's current password
  --password-stdin        New password from stdin (requires --reset)
  --database-path <path>  Auth database (default: the configured install)
  -h, --help              Show this help

Passwords are never accepted on the command line: argv is visible in process lists
and shell history. Automation must pipe the value to --reset --password-stdin.
Exit codes: 0 success, 1 authentication or runtime failure, 2 usage refusal.`;
}

function parsePasswordArguments(argumentsList: string[]): ParsedPasswordArguments {
  const parsed: ParsedPasswordArguments = {
    username: null, reset: false, passwordStdin: false, databasePath: null, help: false, error: null,
  };
  const positional: string[] = [];
  const takeValue = (flag: string, index: number): string | null => {
    const value = argumentsList[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith('-')) {
      parsed.error = `${flag} needs a value`;
      return null;
    }
    return value;
  };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === '--help' || argument === '-h') parsed.help = true;
    else if (argument === '--reset') parsed.reset = true;
    else if (argument === '--password-stdin') parsed.passwordStdin = true;
    else if (argument === '--user' || argument.startsWith('--user=')) {
      const value = argument === '--user' ? takeValue('--user', index) : argument.slice('--user='.length);
      if (value === null) return parsed;
      if (argument === '--user') index += 1;
      parsed.username = value.length === 0 ? null : value;
      if (parsed.username === null) parsed.error = '--user needs a value';
    } else if (argument === '--database-path' || argument.startsWith('--database-path=')) {
      const value = argument === '--database-path'
        ? takeValue('--database-path', index)
        : argument.slice('--database-path='.length);
      if (value === null) return parsed;
      if (argument === '--database-path') index += 1;
      parsed.databasePath = value;
    } else if (argument === '--password' || argument.startsWith('--password=')) {
      parsed.error = 'passwords must not be passed on the command line (argv is visible in '
        + 'process lists and shell history); use the interactive prompt or --reset --password-stdin';
      return parsed;
    } else if (argument.startsWith('-')) {
      parsed.error = `unknown option "${argument}"`;
      return parsed;
    } else positional.push(argument);
  }
  if (parsed.username !== null && positional.length > 0) {
    parsed.error = 'specify the username either positionally or with --user, not both';
  }
  if (positional.length > 1) parsed.error = `unexpected argument "${positional[1]}"`;
  if (parsed.username === null && positional.length === 1) parsed.username = positional[0];
  return parsed;
}

export function createPasswordCommand(
  dependencies: PasswordCommandDependencies,
): { execute(argumentsList: string[]): Promise<number> } {
  const { output } = dependencies;
  const servicePrincipal = dependencies.servicePrincipal ?? SERVICE_PRINCIPAL;

  function reportPromptError(error: unknown): number {
    if (error instanceof PasswordPromptRequiresTerminal) {
      output.error('passwd: interactive password input requires a terminal; '
        + 'for automation use --reset --password-stdin');
      return 2;
    }
    if (error instanceof PasswordPromptCancelled) {
      output.error('passwd: cancelled');
      return 1;
    }
    output.error(`passwd: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  async function readNewPasswordPair(): Promise<{ value: string } | { exitCode: number }> {
    try {
      const value = await dependencies.readSecret('New password: ');
      const confirmation = await dependencies.readSecret('Confirm new password: ');
      if (value === confirmation) return { value };
      output.error('passwd: the new passwords do not match');
      return { exitCode: 1 };
    } catch (error) {
      return { exitCode: reportPromptError(error) };
    }
  }

  async function execute(argumentsList: string[]): Promise<number> {
    const parsed = parsePasswordArguments(argumentsList);
    if (parsed.error !== null) {
      output.error(`passwd: ${parsed.error}`);
      return 2;
    }
    if (parsed.help) {
      output.log(passwordHelpText());
      return 0;
    }
    if (parsed.passwordStdin && !parsed.reset) {
      output.error('passwd: --password-stdin is only valid with --reset '
        + '(self-service needs the current password and cannot guess it from stdin)');
      return 2;
    }
    if (parsed.reset && parsed.username === null) {
      output.error('passwd: --reset requires --user <name> (or a username argument)');
      return 2;
    }
    let services: PasswordCommandServices;
    try {
      services = await dependencies.createServices(parsed.databasePath);
    } catch (error) {
      output.error(`passwd: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    return parsed.reset
      ? resetPassword(services, parsed.username as string, parsed.passwordStdin)
      : changeOwnPassword(services, parsed.username);
  }

  async function changeOwnPassword(
    services: PasswordCommandServices,
    requestedUsername: string | null,
  ): Promise<number> {
    let username = requestedUsername;
    if (username === null) {
      const active = services.listActiveUsernames();
      if (active.length !== 1) {
        output.error(active.length === 0
          ? 'passwd: no active accounts exist'
          : `passwd: multiple accounts exist; name one of: ${active.join(', ')}`);
        return 2;
      }
      [username] = active;
    }
    const userId = services.findUserIdByUsername(username);
    if (userId === null) {
      output.error(`passwd: account "${username}" not found`);
      return 1;
    }
    let currentPassword: string;
    try {
      currentPassword = await dependencies.readSecret('Current password: ');
    } catch (error) {
      return reportPromptError(error);
    }
    const next = await readNewPasswordPair();
    if ('exitCode' in next) return next.exitCode;
    try {
      await services.credentials.changeOwn(userId, currentPassword, next.value);
    } catch (error) {
      output.error(`passwd: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    output.log(`Password updated for "${username}".`);
    return 0;
  }

  async function resetPassword(
    services: PasswordCommandServices,
    username: string,
    passwordStdin: boolean,
  ): Promise<number> {
    const targetId = services.findUserIdByUsername(username);
    if (targetId === null) {
      output.error(`passwd: account "${username}" not found`);
      return 1;
    }
    let newPassword: string;
    if (passwordStdin) {
      try {
        newPassword = await dependencies.readSecretFromStdin();
      } catch (error) {
        return reportPromptError(error);
      }
    } else {
      const next = await readNewPasswordPair();
      if ('exitCode' in next) return next.exitCode;
      newPassword = next.value;
    }
    try {
      await services.passwordChange.resetByOwner(servicePrincipal, targetId, newPassword);
    } catch (error) {
      output.error(`passwd: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    output.log(`Password reset for "${username}".`);
    output.log('Existing sessions are refused on their next request or frame; '
      + 'CLI/MCP bearer tokens are not auto-revoked.');
    return 0;
  }

  return { execute };
}
