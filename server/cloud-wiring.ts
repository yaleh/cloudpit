/**
 * Composition seam for the Cloudpit connector (M2-1).
 *
 * The Settings surface (M2-5) should build one wiring and reuse it; nothing
 * here mounts routes or starts cloudflared. `startDeviceFlow` resolves only
 * after credentials are persisted atomically, which is the caller's signal
 * that starting cloudflared is safe. The base URL is overridable for local and
 * staging control planes via `CLOUD_CONNECTOR_BASE_URL`.
 */
import {
  createCloudCredentialsStore,
  createConnectorClient,
  runDeviceFlow,
  type CloudCredentialsStore,
  type ConnectorClient,
  type DeviceFlowInput,
  type DeviceFlowOptions,
  type StoredConnectorCredentials,
} from '@/modules/cloud/index.js';

export type CloudWiringOptions = {
  baseUrl?: string;
  credentialsPath?: string;
  clientVersion?: string;
  platform?: 'linux' | 'darwin' | 'win32';
  arch?: 'x64' | 'arm64';
  fetchImpl?: typeof fetch;
};

export type CloudWiring = {
  client: ConnectorClient;
  store: CloudCredentialsStore;
  startDeviceFlow(
    input?: DeviceFlowInput,
    options?: Omit<DeviceFlowOptions, 'client' | 'store'>,
  ): Promise<StoredConnectorCredentials>;
};

export const CLOUD_CONNECTOR_BASE_URL_ENV = 'CLOUD_CONNECTOR_BASE_URL';
export const DEFAULT_CLOUD_CONNECTOR_BASE_URL = 'https://hub.cloudpit.dev/api/connector';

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
    ?? process.env[CLOUD_CONNECTOR_BASE_URL_ENV]?.trim()
    ?? DEFAULT_CLOUD_CONNECTOR_BASE_URL;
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
    client,
    store,
    startDeviceFlow(input = {}, flowOptions = {}) {
      return runDeviceFlow({ client, store, ...flowOptions }, input);
    },
  };
}
