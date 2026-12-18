/**
 * Local credential store for the Cloudpit connector (M2-1).
 *
 * The file is the only place the tunnel token and instance secret live on the
 * machine. A save is an atomic sibling-temp + rename with mode 0600, and a load
 * refuses a file that is group/world readable. Nothing here logs the payload;
 * callers must not log the returned credentials either.
 *
 * Default location: `<directory beside auth.db>/cloud-connector/credentials.json`
 * (never a hard-coded home path), overridable with
 * `CLOUD_CONNECTOR_CREDENTIALS_PATH` for tests and deployments.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { resolveDirectoryBesideDatabase } from '@/shared/data-root.js';

import type { ConnectorCredentials } from './connector-contract.types.js';

export const CLOUD_CONNECTOR_CREDENTIALS_ENV = 'CLOUD_CONNECTOR_CREDENTIALS_PATH';
const STORE_VERSION = 1;
const STORE_FILE_NAME = 'credentials.json';

export type StoredConnectorCredentials = ConnectorCredentials & {
  savedAt: string;
};

export type CloudCredentialsStore = {
  readonly path: string;
  save(credentials: ConnectorCredentials): Promise<StoredConnectorCredentials>;
  load(): Promise<StoredConnectorCredentials | null>;
  clear(): Promise<void>;
};

export class CloudCredentialsStoreError extends Error {
  readonly code: 'invalid_shape' | 'insecure_permissions' | 'write_failed';

  constructor(code: CloudCredentialsStoreError['code'], message: string) {
    super(message);
    this.name = 'CloudCredentialsStoreError';
    this.code = code;
  }
}

export function defaultCloudConnectorCredentialsPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = env[CLOUD_CONNECTOR_CREDENTIALS_ENV]?.trim();
  if (explicit) return explicit;
  const directory = resolveDirectoryBesideDatabase(undefined, env.DATABASE_PATH, 'cloud-connector');
  return path.join(directory, STORE_FILE_NAME);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isConnectorCredentials(value: unknown): value is ConnectorCredentials {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return isNonEmptyString(record.instanceId)
    && isNonEmptyString(record.instanceName)
    && isNonEmptyString(record.slug)
    && isNonEmptyString(record.publicOrigin)
    && isNonEmptyString(record.tunnelToken)
    && isNonEmptyString(record.instanceSecret)
    && record.connectorApiVersion === 1;
}

function validatePayload(parsed: unknown): StoredConnectorCredentials {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CloudCredentialsStoreError('invalid_shape', 'Credential file is not an object.');
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== STORE_VERSION
    || !isNonEmptyString(record.savedAt)
    || !isConnectorCredentials(record.credentials)) {
    throw new CloudCredentialsStoreError('invalid_shape', 'Credential file does not match the v1 store shape.');
  }
  return { ...record.credentials, savedAt: record.savedAt };
}

export function createCloudCredentialsStore(options: {
  filePath?: string;
  now?: () => Date;
} = {}): CloudCredentialsStore {
  const filePath = options.filePath ?? defaultCloudConnectorCredentialsPath();
  const now = options.now ?? (() => new Date());

  async function save(credentials: ConnectorCredentials): Promise<StoredConnectorCredentials> {
    if (!isConnectorCredentials(credentials)) {
      throw new CloudCredentialsStoreError(
        'invalid_shape',
        'Refusing to persist incomplete connector credentials.',
      );
    }
    const directory = path.dirname(filePath);
    const stored: StoredConnectorCredentials = { ...credentials, savedAt: now().toISOString() };
    const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.writeFile(tempPath, `${JSON.stringify({
        version: STORE_VERSION,
        savedAt: stored.savedAt,
        credentials,
      }, null, 2)}\n`, {
        mode: 0o600,
        flag: 'wx',
      });
      await fs.chmod(tempPath, 0o600);
      await fs.rename(tempPath, filePath);
      await fs.chmod(filePath, 0o600);
      return stored;
    } catch (error) {
      await fs.unlink(tempPath).catch(() => undefined);
      if (error instanceof CloudCredentialsStoreError) throw error;
      throw new CloudCredentialsStoreError(
        'write_failed',
        `Could not persist connector credentials atomically: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function load(): Promise<StoredConnectorCredentials | null> {
    let text: string;
    try {
      const stat = await fs.stat(filePath);
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
        throw new CloudCredentialsStoreError(
          'insecure_permissions',
          'Connector credential file is group/world readable; run chmod 600.',
        );
      }
      text = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (error instanceof CloudCredentialsStoreError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      throw new CloudCredentialsStoreError('invalid_shape', 'Credential file is not valid JSON.');
    }
    return validatePayload(parsed);
  }

  async function clear(): Promise<void> {
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  return { path: filePath, save, load, clear };
}
