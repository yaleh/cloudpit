/**
 * Connector composition factory (M2-1 + gap-remote-access-hub-url-config).
 *
 * `PITLANE_BASE_URL` is the deployment lock, an explicit `baseUrl` is the CLI's
 * resolved hub, and a caller that already resolved the server-side setting
 * passes `hub` so the same reading decides both the client and the Settings
 * report. The default is the only place in source that names the production
 * host; every request goes through one connector client, and publicOrigin /
 * verificationUri always come from the server response rather than local
 * concatenation.
 */
import { createCloudCredentialsStore } from './contract/cloud-credentials.store.js';
import { createConnectorClient } from './connector-client.service.js';
import { runDeviceFlow } from './device-flow.service.js';
import {
  DEFAULT_PITLANE_BASE_URL,
  PITLANE_BASE_URL_ENV,
} from './hub-url.js';
import type { CloudCredentialsStore, StoredConnectorCredentials } from './contract/cloud-credentials.store.js';
import type { ConnectorClient } from './contract/connector-contract.types.js';
import type { DeviceFlowInput, DeviceFlowOptions } from './device-flow.service.js';
import type { ResolvedRemoteAccessHub } from './remote-access.settings.js';

export { DEFAULT_PITLANE_BASE_URL, PITLANE_BASE_URL_ENV } from './hub-url.js';

export type CloudWiringOptions = {
  baseUrl?: string;
  /** The resolved server-side hub (source/editable/saved reading); takes precedence over env. */
  hub?: ResolvedRemoteAccessHub;
  credentialsPath?: string;
  clientVersion?: string;
  platform?: 'linux' | 'darwin' | 'win32';
  arch?: 'x64' | 'arm64';
  fetchImpl?: typeof fetch;
};

export type CloudWiring = {
  baseUrl: string;
  /** Present when the caller resolved the hub instead of passing a bare `baseUrl`. */
  hub?: ResolvedRemoteAccessHub;
  client: ConnectorClient;
  store: CloudCredentialsStore;
  startDeviceFlow(
    input?: DeviceFlowInput,
    options?: Omit<DeviceFlowOptions, 'client' | 'store'>,
  ): Promise<StoredConnectorCredentials>;
};

function normalizePlatform(value: string): 'linux' | 'darwin' | 'win32' {
  if (value === 'linux' || value === 'darwin' || value === 'win32') return value;
  throw new Error(`Unsupported connector platform: ${value}`);
}

function normalizeArch(value: string): 'x64' | 'arm64' {
  if (value === 'x64' || value === 'arm64') return value;
  throw new Error(`Unsupported connector architecture: ${value}`);
}

export function createCloudWiring(options: CloudWiringOptions = {}): CloudWiring {
  const baseUrl = options.baseUrl
    ?? options.hub?.hubUrl
    ?? process.env[PITLANE_BASE_URL_ENV]?.trim()
    ?? DEFAULT_PITLANE_BASE_URL;
  const platform = options.platform ?? normalizePlatform(process.platform);
  const arch = options.arch ?? normalizeArch(process.arch);
  const client = createConnectorClient({
    baseUrl,
    clientVersion: options.clientVersion ?? process.env.CLOUDPIT_VERSION ?? 'dev',
    platform,
    arch,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const store = createCloudCredentialsStore({ filePath: options.credentialsPath });

  return {
    baseUrl,
    ...(options.hub ? { hub: options.hub } : {}),
    client,
    store,
    startDeviceFlow(input = {}, flowOptions = {}) {
      return runDeviceFlow({ client, store, ...flowOptions }, input);
    },
  };
}
