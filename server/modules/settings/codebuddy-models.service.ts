/**
 * The Settings → Agents → CodeBuddy → Models transport operations.
 *
 * WHY A SIBLING FILE. `settings.service.ts` is the assembled application service;
 * this file-management surface has its own contract (a version-guarded full
 * replacement, a write-only secret rule and ONE billable connection probe), so it
 * lives here and is composed into the assembled service exactly like the Codex
 * provider registry. The file stays behind {@link CodebuddyModelsSource}, so the
 * service never imports the filesystem itself.
 *
 * WHAT THE SERVICE OWNS. Transport validation only: the body must be an object,
 * `models` must be an array, the version proof must be present, and the probe
 * request may only name a SAVED model id. Row validation is the file layer's job,
 * because the same rules must hold when the file is read at picker time.
 *
 * THE PROBE IS BILLABLE AND SAYS SO. `POST /codebuddy/models/test` sends one real
 * Chat Completions request through the saved entry's url and key, so the answer
 * always carries `billable:true` and the sentence the panel shows BEFORE the
 * button is pressed. The response text is sanitized of the key before it becomes
 * `detail`, so a provider echoing the Authorization value cannot leak it.
 */
import { readExpectedVersion } from '@/shared/settings-file.js';
import { AppError, errorMessage, isRecord } from '@/shared/utils.js';

import type { CodebuddyModelsReading, CodebuddyModelsSource } from './codebuddy-models.settings.js';

/** The body keys a save may carry; everything else is refused rather than ignored. */
const WRITE_FIELDS: readonly string[] = ['expectedVersion', 'models'];

/** The body keys a probe may carry. */
const TEST_FIELDS: readonly string[] = ['id'];

/** Shown beside the probe button; also returned so the panel never restates it. */
export const CODEBUDDY_MODEL_BILLING_NOTE =
  'This connection test sends one real Chat Completions request; your provider may bill it.';

const PROBE_TIMEOUT_MS = 10_000;

export type CodebuddyModelProbeOutcome =
  | 'ok'
  | 'dns'
  | 'unauthorized'
  | 'not-found'
  | 'rejected'
  | 'server-error'
  | 'timeout'
  | 'unreachable';

/** One probe answer. `billable` is a literal because the probe is always a real request. */
export type CodebuddyModelProbe = {
  outcome: CodebuddyModelProbeOutcome;
  ok: boolean;
  url: string;
  status?: number;
  billable: true;
  billingNote: string;
  detail: string;
};

/** The file seam behind these endpoints; supplied by `settings.module.ts`. */
export type CodebuddyModelsPort = Pick<
  CodebuddyModelsSource,
  'read' | 'write' | 'resolveForTest'
>;

const probeBody = (modelId: string): string => JSON.stringify({
  model: modelId,
  messages: [{ role: 'user', content: 'Reply with the single word: OK' }],
  max_tokens: 1,
  stream: false,
});

/** Strips the key from any text a provider returned, so `detail` can never leak it. */
function redact(text: string, secret: string): string {
  return secret === '' ? text : text.split(secret).join('[redacted]');
}

function outcomeForStatus(status: number): CodebuddyModelProbeOutcome {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not-found';
  if (status >= 500) return 'server-error';
  return 'rejected';
}

function outcomeForFailure(failure: unknown): CodebuddyModelProbeOutcome {
  const name = typeof failure === 'object' && failure !== null
    ? String((failure as { name?: unknown }).name ?? '')
    : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  const code = typeof failure === 'object' && failure !== null
    ? String((failure as { cause?: { code?: unknown } }).cause?.code ?? '')
    : '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns';
  return 'unreachable';
}

/**
 * Sends ONE real Chat Completions request to a saved model's endpoint.
 *
 * The URL was validated when the row was saved; it is validated again here
 * because this function is reachable from the probe route and a hand-edited file
 * may carry anything. A network failure is an OUTCOME, never an exception.
 */
export async function probeCodebuddyModelConnection(
  target: { url: string; modelId: string; apiKey: string },
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<CodebuddyModelProbe> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = {
    url: target.url,
    billable: true as const,
    billingNote: CODEBUDDY_MODEL_BILLING_NOTE,
  };
  let response: Response;
  try {
    response = await fetchImpl(target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${target.apiKey}`,
      },
      body: probeBody(target.modelId),
      signal: AbortSignal.timeout(options.timeoutMs ?? PROBE_TIMEOUT_MS),
    });
  } catch (failure) {
    return {
      ...base,
      outcome: outcomeForFailure(failure),
      ok: false,
      detail: redact(errorMessage(failure, 'request failed'), target.apiKey),
    };
  }
  const text = await response.text().catch(() => '');
  const snippet = redact(text, target.apiKey).slice(0, 300);
  const outcome = outcomeForStatus(response.status);
  return {
    ...base,
    outcome,
    ok: outcome === 'ok',
    status: response.status,
    detail: snippet === ''
      ? `HTTP ${response.status} ${response.statusText}`.trim()
      : `HTTP ${response.status}: ${snippet}`,
  };
}

/**
 * Creates the CodeBuddy models operations over one file source. A missing source
 * is a visible 500, never an empty panel that would read as "no custom models".
 *
 * Consumers: `settings.service.ts`, which spreads these methods in.
 */
export function createCodebuddyModelsOperations(port: CodebuddyModelsPort | undefined) {
  const requirePort = (): CodebuddyModelsPort => {
    if (!port) {
      throw new AppError('CodeBuddy model settings are not configured', {
        code: 'CODEBUDDY_MODELS_UNAVAILABLE',
        statusCode: 500,
      });
    }
    return port;
  };

  return {
    /** The file reading plus its path/mode/version; never a secret value. */
    getCodebuddyModels(): CodebuddyModelsReading {
      return requirePort().read();
    },
    /**
     * Replaces the `models` array. `expectedVersion` (or `If-Match`) proves the
     * editor read the file it replaces; a stale value is the file layer's 409.
     */
    updateCodebuddyModels(input: {
      body: unknown;
      headerVersion?: string | undefined;
    }): CodebuddyModelsReading {
      const source = requirePort();
      if (!isRecord(input.body)) {
        throw new AppError('body must be a JSON object', {
          code: 'INVALID_BODY',
          statusCode: 400,
        });
      }
      const unknownFields = Object.keys(input.body)
        .filter((field) => !WRITE_FIELDS.includes(field));
      if (unknownFields.length > 0) {
        throw new AppError(`unknown field(s): ${unknownFields.join(', ')}`, {
          code: 'UNKNOWN_FIELD',
          statusCode: 400,
          details: { fields: unknownFields },
        });
      }
      const expectedVersion = readExpectedVersion(input.body, input.headerVersion);
      if (input.body.models === undefined) {
        throw new AppError('models is required', {
          code: 'CODEBUDDY_MODELS_REQUIRED',
          statusCode: 400,
        });
      }
      return source.write({ models: input.body.models, expectedVersion });
    },
    /**
     * Probes one SAVED model. Only the id travels: the server resolves the file's
     * url and key itself, so an unsaved draft is never tested and no secret is
     * ever sent from the browser.
     */
    async testCodebuddyModel(input: { body: unknown }): Promise<CodebuddyModelProbe> {
      const source = requirePort();
      if (!isRecord(input.body)) {
        throw new AppError('body must be a JSON object', {
          code: 'INVALID_BODY',
          statusCode: 400,
        });
      }
      const unknownFields = Object.keys(input.body).filter((field) => !TEST_FIELDS.includes(field));
      if (unknownFields.length > 0) {
        throw new AppError(`unknown field(s): ${unknownFields.join(', ')}`, {
          code: 'UNKNOWN_FIELD',
          statusCode: 400,
          details: { fields: unknownFields },
        });
      }
      if (typeof input.body.id !== 'string' || input.body.id.trim() === '') {
        throw new AppError('id must name a saved model', {
          code: 'CODEBUDDY_MODEL_TEST_ID_REQUIRED',
          statusCode: 400,
        });
      }
      const id = input.body.id.trim();
      const target = source.resolveForTest(id);
      if (!target.ok) {
        throw new AppError(`cannot test model "${id}": ${target.problem}`, {
          code: 'CODEBUDDY_MODEL_TEST_UNRESOLVED',
          statusCode: 400,
        });
      }
      return probeCodebuddyModelConnection(target);
    },
  };
}
