/**
 * `cloudpit connector` argument/config parsing, hub normalization and release
 * identity. Pure Node builtins: no cloud service is constructed here.
 *
 * Contract (Pitlane connector harness):
 *   cloudpit connector --config <path> --hub <origin>
 *   cloudpit connector --version
 *
 * The config file is JSON:
 *   { "instanceName"?: string, "machineId"?: string, "hubUrl"?: string,
 *     "credentialsPath"?: string, "cloudflaredBinaryPath"?: string }
 * CLI flags override the file. `--hub` accepts either an origin
 * (`https://dev.cloudpit.dev`) or a full connector base URL
 * (`https://dev.cloudpit.dev/api/connector`).
 *
 * Hub precedence (gap-remote-access-hub-url-config):
 *   `--hub` > config `hubUrl` > `PITLANE_BASE_URL` > the shipped default.
 * `--hub` is therefore optional whenever a lower source exists.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';

import {
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
  normalizePitlaneHubUrl,
} from '../cloud/index.js';

/** The vendored contract tag this connector implements (`vendor/connector-v1/VENDOR.json`). */
export const CONNECTOR_CONTRACT = 'connector-api-v1.0.0';

export class ConnectorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectorConfigError';
  }
}

export type ConnectorConfig = {
  instanceName?: string;
  machineId?: string;
  hubUrl?: string;
  credentialsPath?: string;
  cloudflaredBinaryPath?: string;
};

export type ConnectorCommandMode = 'run' | 'version' | 'help';

export type ParsedConnectorArguments = {
  mode: ConnectorCommandMode;
  configPath?: string;
  hub?: string;
  overrides: ConnectorConfig;
};

export type ResolvedConnectorConfig = ConnectorConfig & {
  hubBaseUrl: string;
};

export type ConnectorReleaseIdentity = {
  tag: string | null;
  sha: string | null;
  source: 'git' | 'package';
  dirty: boolean;
  clientVersion: string;
  contract: string;
};

const CONFIG_FIELDS = [
  'instanceName',
  'machineId',
  'hubUrl',
  'credentialsPath',
  'cloudflaredBinaryPath',
] as const;

export function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requiredValue(
  argumentsList: readonly string[],
  index: number,
  option: string,
  inline: string | undefined,
): { value: string; nextIndex: number } {
  if (inline !== undefined) {
    if (inline.length === 0) throw new ConnectorConfigError(`Missing value for ${option}.`);
    return { value: inline, nextIndex: index };
  }
  const value = argumentsList[index + 1];
  if (value === undefined || value.startsWith('-')) {
    throw new ConnectorConfigError(`Missing value for ${option}.`);
  }
  return { value, nextIndex: index + 1 };
}

export function parseConnectorArguments(argumentsList: readonly string[]): ParsedConnectorArguments {
  const parsed: ParsedConnectorArguments = { mode: 'run', overrides: {} };

  for (let argumentIndex = 0; argumentIndex < argumentsList.length; argumentIndex += 1) {
    const argument = argumentsList[argumentIndex] ?? '';
    if (argument === '--version') {
      parsed.mode = 'version';
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      parsed.mode = 'help';
      continue;
    }
    const equalsIndex = argument.indexOf('=');
    const name = equalsIndex >= 0 ? argument.slice(0, equalsIndex) : argument;
    const inline = equalsIndex >= 0 ? argument.slice(equalsIndex + 1) : undefined;
    const take = (): string => {
      const taken = requiredValue(argumentsList, argumentIndex, name, inline);
      argumentIndex = taken.nextIndex;
      return taken.value;
    };

    switch (name) {
      case '--config':
        parsed.configPath = take();
        break;
      case '--hub':
        parsed.hub = take();
        break;
      case '--instance-name':
        parsed.overrides.instanceName = take();
        break;
      case '--machine-id':
        parsed.overrides.machineId = take();
        break;
      case '--credentials-path':
        parsed.overrides.credentialsPath = take();
        break;
      case '--cloudflared-binary-path':
        parsed.overrides.cloudflaredBinaryPath = take();
        break;
      default:
        if (argument.startsWith('-')) {
          throw new ConnectorConfigError(`Unknown option: ${argument}`);
        }
        throw new ConnectorConfigError(`Unexpected argument: ${argument}`);
    }
  }

  return parsed;
}

export async function loadConnectorConfigFile(configPath: string): Promise<ConnectorConfig> {
  let text: string;
  try {
    text = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    throw new ConnectorConfigError(`Cannot read config file ${configPath}: ${textOf(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ConnectorConfigError(`Config file ${configPath} is not valid JSON.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConnectorConfigError(`Config file ${configPath} must be a JSON object.`);
  }
  const record = parsed as Record<string, unknown>;
  const config: ConnectorConfig = {};
  for (const field of CONFIG_FIELDS) {
    if (!(field in record)) continue;
    const value = record[field];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new ConnectorConfigError(`Config field "${field}" must be a non-empty string.`);
    }
    config[field] = value;
  }
  return config;
}

/**
 * Canonical connector base for one hub address. The shared model owns the rules
 * (loopback http exception, fixed `/api/connector` path); the CLI keeps its own
 * error type so existing command/exit-code paths stay unchanged.
 */
export function resolveHubBaseUrl(raw: string): string {
  try {
    return normalizePitlaneHubUrl(raw).hubUrl;
  } catch (error) {
    throw new ConnectorConfigError(error instanceof Error ? error.message : String(error));
  }
}

export async function resolveConnectorConfig(
  parsed: ParsedConnectorArguments,
  options: {
    loadConfigFile?: (configPath: string) => Promise<ConnectorConfig>;
    environment?: Readonly<Record<string, string | undefined>>;
  } = {},
): Promise<ResolvedConnectorConfig> {
  if (!parsed.configPath) throw new ConnectorConfigError('Missing required --config <path>.');
  const loadConfigFile = options.loadConfigFile ?? loadConnectorConfigFile;
  const environment = options.environment ?? process.env;
  const fileConfig = await loadConfigFile(parsed.configPath);
  const merged: ConnectorConfig = { ...fileConfig };
  for (const field of CONFIG_FIELDS) {
    const override = parsed.overrides[field];
    if (override !== undefined) merged[field] = override;
  }
  const candidate = parsed.hub
    ?? merged.hubUrl
    ?? environment[PITLANE_BASE_URL_ENV]?.trim()
    ?? DEFAULT_PITLANE_BASE_URL;
  return { hubBaseUrl: resolveHubBaseUrl(candidate), ...merged };
}

export function computeConnectorReleaseIdentity(options: {
  applicationRoot: string;
  environment?: Readonly<Record<string, string | undefined>>;
  clientVersion?: string;
  runGit?: (argumentsList: readonly string[]) => string | null;
}): ConnectorReleaseIdentity {
  const environment = options.environment ?? process.env;
  const runGit = options.runGit ?? ((argumentsList: readonly string[]) => {
    try {
      return execFileSync('git', [...argumentsList], {
        cwd: options.applicationRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  });
  const gitSha = runGit(['rev-parse', 'HEAD']);
  const sha = gitSha && gitSha.length > 0 ? gitSha : null;
  const describedTag = runGit(['describe', '--tags', '--exact-match', 'HEAD']);
  const tag = describedTag && describedTag.length > 0 ? describedTag : null;
  const status = runGit(['status', '--porcelain']);
  const dirty = status === null ? false : status.length > 0;
  const clientVersion = options.clientVersion ?? environment.CLOUDPIT_VERSION?.trim() ?? 'dev';
  return {
    tag,
    sha,
    source: sha ? 'git' : 'package',
    dirty,
    clientVersion,
    contract: CONNECTOR_CONTRACT,
  };
}
