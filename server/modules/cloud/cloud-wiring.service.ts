/**
 * Connector composition factory (M2-1).
 *
 * `PITLANE_BASE_URL` is the single control-plane override. The default is the
 * only place in source that names the production host; every request goes
 * through one connector client, and publicOrigin / verificationUri always come
 * from the server response rather than local concatenation.
 */
import { createCloudCredentialsStore } from './cloud-credentials.store.js';
import { createConnectorClient } from './connector-client.service.js';
import { runDeviceFlow } from './device-flow.service.js';
import type { CloudCredentialsStore, StoredConnectorCredentials } from './cloud-credentials.store.js';
import type { ConnectorClient } from './connector-contract.types.js';
import type { DeviceFlowInput, DeviceFlowOptions } from './device-flow.service.js';

export type CloudWiringOptions = {
  baseUrl?: string;
  credentialsPath?: string;
  clientVersion?: string;
  platform?: 'linux' | 'darwin' | 'win32';
  arch?: 'x64' | 'arm64';
  fetchImpl?: typeof fetch;
};

export type CloudWiring = {
  baseUrl: string;
  client: ConnectorClient;
  store: CloudCredentialsStore;
  startDeviceFlow(
    input?: DeviceFlowInput,
    options?: Omit<DeviceFlowOptions, 'client' | 'store'>,
  ): Promise<StoredConnectorCredentials>;
};

export const PITLANE_BASE_URL_ENV = 'PITLANE_BASE_URL';
export const DEFAULT_PITLANE_BASE_URL = 'https://hub.cloudpit.dev/api/connector';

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
    client,
    store,
    startDeviceFlow(input = {}, flowOptions = {}) {
      return runDeviceFlow({ client, store, ...flowOptions }, input);
    },
  };
}
