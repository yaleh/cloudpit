/**
 * `cloudpit connector install-cloudflared` — non-interactive installer for the
 * SHA-256-pinned cloudflared binary.
 *
 * The command is a thin argument/output shell over
 * `cloudflared-installer.service.ts`: it resolves `--root` over
 * `CLOUDFLARED_BINARY_ROOT` (the same precedence the binary resolver uses),
 * forwards `--version`/`--force`, prints ONE machine-readable JSON line and maps
 * the installer's stable error codes onto stable exit codes. It never prompts,
 * never reads a TTY, never asks for sudo and never touches a tunnel/instance
 * secret.
 */
import type { CliOutput } from '@/shared/types.js';

import {
  CLOUDFLARED_BINARY_ROOT_ENV,
  CloudflaredInstallError,
  installCloudflared,
  type CloudflaredInstallErrorCode,
  type InstallCloudflaredOptions,
  type InstalledCloudflaredBinary,
} from '../cloud/index.js';

/** Stable exit codes per installer failure class (usage errors are always 2). */
export const CLOUDFLARED_INSTALL_EXIT_CODES: Readonly<Record<CloudflaredInstallErrorCode, number>> = {
  'unsupported-platform': 3,
  'asset-missing': 4,
  'checksum-mismatch': 5,
  'existing-binary-corrupt': 6,
  'download-failed': 7,
  'install-failed': 8,
};

export type ConnectorInstallDependencies = {
  output: CliOutput;
  environment?: Readonly<Record<string, string | undefined>>;
  /** Test seam: replace the installer (defaults to the shipped one). */
  install?: (options: InstallCloudflaredOptions) => Promise<InstalledCloudflaredBinary>;
  /** Test seam: point the installer at a local fake release host. */
  releaseBaseUrl?: string;
  pins?: InstallCloudflaredOptions['pins'];
  fetchAsset?: InstallCloudflaredOptions['fetchAsset'];
  platform?: string;
  arch?: string;
};

type ParsedInstallArguments =
  | { mode: 'help' }
  | { mode: 'install'; rootDir?: string; version?: string; force: boolean };

class InstallUsageError extends Error {}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function usageText(): string {
  return `Usage:
  cloudpit connector install-cloudflared [options]

Options:
  --root <dir>       Install root (default: ${CLOUDFLARED_BINARY_ROOT_ENV} or ~/.cloudpit/bin/cloudflared)
  --version <tag>    Pinned cloudflared release to install (default: the shipped pin)
  --force            Reinstall even when the installed binary already verifies;
                     a corrupt existing binary is otherwise refused, never replaced silently
  --json             Accepted for scripting symmetry (output is always one JSON line)
  -h, --help         Show this help

The installer downloads the official release asset, verifies its SHA-256 before
writing anything and installs atomically at <root>/<version>/cloudflared (0755).
It needs no sudo, no TTY and no interactive prompt.`;
}

function parseInstallArguments(argumentsList: readonly string[]): ParsedInstallArguments {
  const parsed: ParsedInstallArguments = { mode: 'install', force: false };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index] ?? '';
    if (argument === '--help' || argument === '-h') return { mode: 'help' };
    if (argument === '--force') {
      parsed.force = true;
      continue;
    }
    if (argument === '--json') continue;
    const equalsIndex = argument.indexOf('=');
    const name = equalsIndex >= 0 ? argument.slice(0, equalsIndex) : argument;
    const inline = equalsIndex >= 0 ? argument.slice(equalsIndex + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) {
        if (inline.length === 0) throw new InstallUsageError(`Missing value for ${name}.`);
        return inline;
      }
      const next = argumentsList[index + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new InstallUsageError(`Missing value for ${name}.`);
      }
      index += 1;
      return next;
    };
    switch (name) {
      case '--root':
        parsed.rootDir = value();
        break;
      case '--version':
        parsed.version = value();
        break;
      default:
        throw new InstallUsageError(
          argument.startsWith('-')
            ? `Unknown option: ${argument}`
            : `Unexpected argument: ${argument}`,
        );
    }
  }
  return parsed;
}

export function createConnectorInstallCommand(
  dependencies: ConnectorInstallDependencies,
): { execute(argumentsList: string[]): Promise<number> } {
  const output = dependencies.output;
  const environment = dependencies.environment ?? process.env;
  const install = dependencies.install ?? installCloudflared;

  async function execute(argumentsList: string[]): Promise<number> {
    let parsed: ParsedInstallArguments;
    try {
      parsed = parseInstallArguments(argumentsList);
    } catch (error) {
      output.error(JSON.stringify({ ok: false, code: 'usage', message: textOf(error) }));
      return 2;
    }
    if (parsed.mode === 'help') {
      output.log(usageText());
      return 0;
    }
    const environmentRoot = environment[CLOUDFLARED_BINARY_ROOT_ENV]?.trim();
    const rootDir = parsed.rootDir ?? (environmentRoot ? environmentRoot : undefined);
    try {
      const result = await install({
        ...(rootDir ? { rootDir } : {}),
        ...(parsed.version ? { version: parsed.version } : {}),
        ...(parsed.force ? { force: true } : {}),
        ...(dependencies.releaseBaseUrl ? { releaseBaseUrl: dependencies.releaseBaseUrl } : {}),
        ...(dependencies.pins ? { pins: dependencies.pins } : {}),
        ...(dependencies.fetchAsset ? { fetchAsset: dependencies.fetchAsset } : {}),
        ...(dependencies.platform ? { platform: dependencies.platform } : {}),
        ...(dependencies.arch ? { arch: dependencies.arch } : {}),
      });
      output.log(JSON.stringify({
        ok: true,
        path: result.path,
        version: result.version,
        sha256: result.sha256,
        platform: result.platform,
        arch: result.arch,
        releaseAsset: result.releaseAsset,
        reused: result.reused,
      }));
      return 0;
    } catch (error) {
      const code: CloudflaredInstallErrorCode = error instanceof CloudflaredInstallError
        ? error.code
        : 'install-failed';
      output.error(JSON.stringify({ ok: false, code, message: textOf(error) }));
      return CLOUDFLARED_INSTALL_EXIT_CODES[code];
    }
  }

  return { execute };
}
