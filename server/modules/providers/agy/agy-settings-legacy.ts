/**
 * The legacy single-endpoint document, read for migration only.
 *
 * `agy-custom-endpoint.json` (`{ endpoint: {...} }`) predates the named service profiles.
 * The profiles source reads it so the operator still SEES what is configured, and the first
 * profiles save migrates it into the new document as a `gemini-compatible` profile. It is
 * never written here, and it is never reinterpreted as an ACP gateway: `GOOGLE_GEMINI_BASE_URL`
 * / `GEMINI_API_KEY` is a different route from `AGY_LLM_GATEWAY_*`.
 *
 * A malformed legacy document is a WARNING on the reading, never a 500: a broken old file
 * must not make the new settings page unreachable.
 *
 * Consumers: `agy-settings-service.ts`.
 */
import { readFileSync } from 'node:fs';

import { errorMessage, isRecord } from '@/shared/utils.js';

/** The legacy single-endpoint document, reduced to the fields a migration understands. */
export type LegacyAgyEndpointReading = {
  endpoint: {
    id: string;
    enabled: boolean;
    baseUrl: string;
    modelProvider: string;
    modelName: string;
    customModels: Record<string, unknown>;
    secretFile: string;
  } | null;
  /** A human-readable problem when the legacy file exists but cannot be read; never throws. */
  problem: string | null;
};

/**
 * Reads the legacy document for migration. A malformed legacy document is a WARNING on the
 * new reading rather than a 500: the legacy route already reports its own error, and a broken
 * old file must not make the new settings page unreachable.
 */
export function readLegacyAgyEndpoint(filePath: string): LegacyAgyEndpointReading {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { endpoint: null, problem: null };
    }
    return { endpoint: null, problem: `could not read legacy endpoint ${filePath}: ${errorMessage(failure)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (failure) {
    return { endpoint: null, problem: `legacy endpoint ${filePath} is not valid JSON: ${errorMessage(failure)}` };
  }
  if (!isRecord(parsed) || !isRecord(parsed.endpoint)) {
    return { endpoint: null, problem: `legacy endpoint ${filePath} has no endpoint object` };
  }
  const raw = parsed.endpoint;
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : '';
  if (id === '' || !/^[A-Za-z0-9._-]+$/.test(id)) {
    return { endpoint: null, problem: `legacy endpoint ${filePath} has an invalid id` };
  }
  return {
    endpoint: {
      id,
      enabled: raw.enabled === true,
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '',
      modelProvider: typeof raw.modelProvider === 'string' && raw.modelProvider.trim() !== ''
        ? raw.modelProvider.trim()
        : 'gemini',
      modelName: typeof raw.modelName === 'string' ? raw.modelName.trim() : '',
      customModels: isRecord(raw.customModels) ? { ...raw.customModels } : {},
      secretFile: typeof raw.secretFile === 'string' ? raw.secretFile.trim() : '',
    },
    problem: null,
  };
}
