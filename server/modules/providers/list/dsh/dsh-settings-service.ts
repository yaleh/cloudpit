import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import { writeSettingsFileAtomically } from '@/shared/settings-file.js';
import { AppError, isRecord } from '@/shared/utils.js';

const OFFICIAL_BASE_URL = 'https://api.deepseek.com/anthropic';
const DEFAULT_MODEL = 'deepseek-v4-flash';
const SECRET_REF_PATTERN = /^secret-[a-f0-9-]+\.key$/;
const MASKED_SECRET = '••••••';

type DshEndpoint = {
  kind: 'official' | 'litellm';
  baseURL: string;
  model: string;
};

export type DshSettingsProfile = {
  endpoint: DshEndpoint;
  credentialRef: string | null;
};

export type DshSettingsReading = {
  profile: DshSettingsProfile;
  revision: string;
  credential: { set: boolean; masked: string; filePath?: string };
  path: string;
  warnings: string[];
};

export type DshSettingsWriteInput = {
  expectedRevision: string;
  profile: unknown;
  apiKey?: string;
  removeCredential?: boolean;
};

export type DshHostProfileSnapshot = {
  endpoint: DshEndpoint;
  apiKey: string;
  revision: string;
  dshHome: string;
};

export type DshSettingsSource = {
  read(): DshSettingsReading;
  readForHost(): DshHostProfileSnapshot;
  write(input: DshSettingsWriteInput): Promise<DshSettingsReading>;
  listCredentialFiles(): string[];
};

export type DshSettingsSourceOptions = {
  settingsPath?: string;
  secretsDir?: string;
  dshHome?: string;
  homeDir?: string;
  userId?: number;
};

type StoredDocument = { version: 1; endpoint: DshEndpoint; credentialRef: string | null };

function invalid(message: string, code = 'DSH_PROFILE_INVALID'): never {
  throw new AppError(message, { code, statusCode: 400 });
}

function normalizeEndpoint(value: unknown): DshEndpoint {
  if (!isRecord(value)) invalid('profile.endpoint must be an object');
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'baseURL,kind,model') invalid('profile.endpoint has unsupported or missing fields');
  const { kind, baseURL, model } = value;
  if (kind !== 'official' && kind !== 'litellm') invalid('endpoint.kind must be official or litellm');
  if (typeof baseURL !== 'string' || baseURL.trim() !== baseURL) invalid('endpoint.baseURL must be a trimmed URL', 'DSH_PROFILE_URL_INVALID');
  if (typeof model !== 'string' || model.trim() !== model || model.length < 1 || model.length > 128 || /[\u0000- ]/.test(model)) {
    invalid('endpoint.model must be 1-128 visible characters', 'DSH_PROFILE_MODEL_INVALID');
  }
  if (kind === 'official') {
    if (baseURL !== OFFICIAL_BASE_URL) invalid('The official endpoint is fixed to the DeepSeek Messages API', 'DSH_PROFILE_URL_INVALID');
  } else {
    let url: URL;
    try {
      url = new URL(baseURL);
    } catch {
      invalid('endpoint.baseURL must be a valid HTTP(S) URL', 'DSH_PROFILE_URL_INVALID');
    }
    const loopback = url.hostname === 'localhost'
      || url.hostname === '[::1]'
      || (isIP(url.hostname) === 4 && url.hostname.startsWith('127.'));
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
      || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== ''
      || url.hostname === '' || url.pathname === '/') {
      invalid('LiteLLM requires HTTPS, except HTTP loopback; credentials, query and fragment are forbidden', 'DSH_PROFILE_URL_INVALID');
    }
  }
  return { kind, baseURL, model };
}

function normalizeProfile(value: unknown): DshSettingsProfile {
  if (!isRecord(value)) invalid('profile must be an object');
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'credentialRef,endpoint') invalid('profile has unsupported or missing fields');
  const endpoint = normalizeEndpoint(value.endpoint);
  const credentialRef = value.credentialRef;
  if (credentialRef !== null && (typeof credentialRef !== 'string' || !SECRET_REF_PATTERN.test(credentialRef))) {
    invalid('profile.credentialRef is invalid');
  }
  return { endpoint, credentialRef };
}

function defaultDocument(): StoredDocument {
  return {
    version: 1,
    endpoint: { kind: 'official', baseURL: OFFICIAL_BASE_URL, model: DEFAULT_MODEL },
    credentialRef: null,
  };
}

function revisionOf(document: StoredDocument): string {
  return createHash('sha256').update(JSON.stringify(document)).digest('hex');
}

function readDocument(settingsPath: string): { document: StoredDocument; revision: string } {
  if (!existsSync(settingsPath)) {
    const document = defaultDocument();
    return { document, revision: revisionOf(document) };
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));
    if (!isRecord(parsed) || Object.keys(parsed).sort().join(',') !== 'credentialRef,endpoint,version'
      || parsed.version !== 1) throw new Error('unsupported document shape');
    const profile = normalizeProfile({ endpoint: parsed.endpoint, credentialRef: parsed.credentialRef });
    const document: StoredDocument = { version: 1, ...profile };
    return { document, revision: revisionOf(document) };
  } catch (failure) {
    throw new AppError(`DSH settings document is invalid: ${failure instanceof Error ? failure.message : 'parse failure'}`, {
      code: 'DSH_PROFILE_SETTINGS_INVALID', statusCode: 500,
    });
  }
}

function ensurePrivateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

function withSettingsLock<T>(settingsPath: string, operation: () => Promise<T>): Promise<T> {
  const lockPath = `${settingsPath}.lock`;
  const deadline = Date.now() + 10_000;
  const acquire = async (): Promise<number> => {
    while (Date.now() < deadline) {
      try {
        const fd = openSync(lockPath, 'wx', 0o600);
        writeSync(fd, `${process.pid}\n`);
        return fd;
      } catch (failure) {
        if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') throw failure;
        let owner: number | null = null;
        try {
          owner = Number(readFileSync(lockPath, 'utf8').trim());
        } catch {
          // The owner may be between creating the lock and writing its PID.
        }
        if (Number.isInteger(owner) && owner! > 0) {
          try {
            process.kill(owner!, 0);
          } catch (probeFailure) {
            if ((probeFailure as NodeJS.ErrnoException).code === 'ESRCH') rmSync(lockPath, { force: true });
          }
        }
        await delay(20);
      }
    }
    throw new AppError('Timed out waiting for DSH settings lock', { code: 'DSH_SETTINGS_LOCK_TIMEOUT', statusCode: 503 });
  };
  return acquire().then(async (fd) => {
    try {
      return await operation();
    } finally {
      closeSync(fd);
      rmSync(lockPath, { force: true });
    }
  });
}

function secretPath(secretsDir: string, credentialRef: string): string {
  if (!SECRET_REF_PATTERN.test(credentialRef)) throw new Error('invalid DSH credential reference');
  return path.join(secretsDir, credentialRef);
}

function readSecret(filePath: string): string | null {
  try {
    const value = readFileSync(filePath, 'utf8');
    return value === '' ? null : value;
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new AppError('Could not read the configured DSH credential file', { code: 'DSH_CREDENTIAL_READ_FAILED', statusCode: 500 });
  }
}

export function createDshSettingsSource(options: DshSettingsSourceOptions = {}): DshSettingsSource {
  const home = options.homeDir ?? process.env.HOME ?? '';
  if (options.userId !== undefined && (!Number.isSafeInteger(options.userId) || options.userId <= 0)) {
    throw new AppError('DSH settings require a valid internal user id.', { code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 401 });
  }
  const accountRoot = options.userId === undefined
    ? path.join(home, '.config', 'cloudpit', 'dsh')
    : path.join(home, '.config', 'cloudpit', 'dsh', 'users', String(options.userId));
  const settingsPath = options.settingsPath ?? path.join(accountRoot, 'profile.json');
  const secretsDir = options.secretsDir ?? path.join(accountRoot, 'secrets');
  const dshHome = options.dshHome ?? (options.userId === undefined
    ? path.join(home, '.dsh')
    : path.join(home, '.local', 'share', 'cloudpit', 'dsh', 'users', String(options.userId)));

  const read = (): DshSettingsReading => {
    const { document, revision } = readDocument(settingsPath);
    const credentialFile = document.credentialRef === null ? null : secretPath(secretsDir, document.credentialRef);
    const secret = credentialFile === null ? null : readSecret(credentialFile);
    const warnings = credentialFile !== null && secret === null ? ['The configured DSH credential file is missing or empty.'] : [];
    const credential: DshSettingsReading['credential'] = secret === null
      ? { set: false, masked: MASKED_SECRET }
      : { set: true, masked: MASKED_SECRET };
    if (credentialFile !== null && secret !== null) {
      Object.defineProperty(credential, 'filePath', { value: credentialFile, enumerable: false });
    }
    return {
      profile: { endpoint: document.endpoint, credentialRef: document.credentialRef },
      revision,
      credential,
      path: settingsPath,
      warnings,
    };
  };

  return {
    read,
    readForHost(): DshHostProfileSnapshot {
      const { document, revision } = readDocument(settingsPath);
      if (document.credentialRef === null) {
        throw new AppError('Configure a DSH API key in Settings before starting a DSH session.', {
          code: 'DSH_CREDENTIAL_MISSING', statusCode: 409,
        });
      }
      const apiKey = readSecret(secretPath(secretsDir, document.credentialRef));
      if (apiKey === null) {
        throw new AppError('The configured DSH credential is missing or empty; save it again in Settings.', {
          code: 'DSH_CREDENTIAL_MISSING', statusCode: 409,
        });
      }
      return { endpoint: document.endpoint, apiKey, revision, dshHome };
    },
    async write(input): Promise<DshSettingsReading> {
      if (!isRecord(input.profile)) invalid('profile must be an object');
      const profileKeys = Object.keys(input.profile).sort();
      if (profileKeys.join(',') !== 'endpoint' && profileKeys.join(',') !== 'credentialRef,endpoint') {
        invalid('profile has unsupported fields');
      }
      if ('credentialRef' in input.profile && input.profile.credentialRef !== null && typeof input.profile.credentialRef !== 'string') {
        invalid('profile.credentialRef must be a string or null');
      }
      const endpoint = normalizeEndpoint(input.profile.endpoint);
      if (typeof input.expectedRevision !== 'string' || input.expectedRevision.trim() === '') {
        invalid('expectedRevision is required', 'VERSION_REQUIRED');
      }
      if (input.apiKey !== undefined && typeof input.apiKey !== 'string') invalid('apiKey must be a string', 'DSH_CREDENTIAL_INVALID');
      if (input.removeCredential !== undefined && typeof input.removeCredential !== 'boolean') invalid('removeCredential must be a boolean');
      const apiKey = input.apiKey?.trim() ?? '';
      if (apiKey.includes('\n') || apiKey.includes('\r') || apiKey.length > 4096) invalid('apiKey must be a single line under 4096 characters', 'DSH_CREDENTIAL_INVALID');
      if (input.removeCredential === true && apiKey !== '') invalid('apiKey and removeCredential cannot be used together');

      ensurePrivateDirectory(path.dirname(settingsPath));
      return withSettingsLock(settingsPath, async () => {
        const current = readDocument(settingsPath);
        if (current.revision !== input.expectedRevision) {
          throw new AppError('DSH settings changed since they were read; reload and save again.', {
            code: 'REVISION_CONFLICT', statusCode: 409,
            details: { expectedRevision: input.expectedRevision, currentRevision: current.revision },
          });
        }
        const oldRef = current.document.credentialRef;
        let nextRef = oldRef;
        let stagedFile: string | null = null;
        if (apiKey !== '') {
          ensurePrivateDirectory(secretsDir);
          nextRef = `secret-${randomUUID()}.key`;
          stagedFile = secretPath(secretsDir, nextRef);
          try {
            writeSettingsFileAtomically(stagedFile, apiKey, { mode: 0o600 });
          } catch {
            throw new AppError('Could not save the DSH credential securely', { code: 'DSH_CREDENTIAL_WRITE_FAILED', statusCode: 500 });
          }
        } else if (input.removeCredential === true) {
          nextRef = null;
        }

        const nextDocument: StoredDocument = { version: 1, endpoint, credentialRef: nextRef };
        try {
          writeSettingsFileAtomically(settingsPath, `${JSON.stringify(nextDocument, null, 2)}\n`, { mode: 0o600 });
        } catch {
          if (stagedFile !== null) rmSync(stagedFile, { force: true });
          throw new AppError('Could not save DSH profile settings', { code: 'DSH_PROFILE_WRITE_FAILED', statusCode: 500 });
        }
        if (oldRef !== null && oldRef !== nextRef) rmSync(secretPath(secretsDir, oldRef), { force: true });
        return read();
      });
    },
    listCredentialFiles(): string[] {
      try {
        return requireListFiles(secretsDir);
      } catch {
        return [];
      }
    },
  };
}

function requireListFiles(directory: string): string[] {
  return readdirSync(directory).filter((name) => SECRET_REF_PATTERN.test(name)).map((name) => path.join(directory, name));
}
