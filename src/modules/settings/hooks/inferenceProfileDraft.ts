import type {
  InferenceProfileDraft,
  InferenceProfileReading,
  InferenceSettingsReading,
} from '@/modules/settings/hooks/inferenceProfileModel';

/**
 * The editable draft projection and its validation vocabulary.
 *
 * A draft is the reading plus a write-only `secret` (always blank on load). Validation mirrors the
 * runtime's field bounds so a mistake is drawn at the field that owns it; the server still proves
 * the whole document before storing it.
 */

/** The projection used by every load and save answer; `secret` always starts blank. */
export function draftFrom(reading: InferenceProfileReading): InferenceProfileDraft {
  return {
    ...reading,
    budget: { ...reading.budget },
    capabilities: { ...reading.capabilities },
    secret: '',
  };
}

export function draftsFrom(reading: InferenceSettingsReading): InferenceProfileDraft[] {
  return reading.profiles.map(draftFrom);
}

/** A blank profile for the Add action, seeded with the runtime's own defaults. */
export function blankDraft(): InferenceProfileDraft {
  return {
    id: '',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: '',
    authScheme: '',
    apiKeyFile: '~/.config/cloudpit/gateway.key',
    apiKeyVar: '',
    timeoutMs: 120000,
    maxOutputTokens: 4000,
    temperature: 0.2,
    budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 200000 },
    capabilities: { structuredOutput: 'json-schema', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
    credential: { set: false, masked: '••••••' },
    secret: '',
  };
}

/** The PATCH a PUT carries: the writable fields only, plus the typed secret when one exists. */
export function wireProfile(draft: InferenceProfileDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {
    id: draft.id.trim(),
    protocol: draft.protocol,
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    authScheme: draft.authScheme,
    apiKeyFile: draft.apiKeyFile.trim(),
    apiKeyVar: draft.apiKeyVar.trim(),
    timeoutMs: draft.timeoutMs,
    maxOutputTokens: draft.maxOutputTokens,
    temperature: draft.temperature,
    budget: draft.budget,
    capabilities: draft.capabilities,
  };
  // Write-only: a blank field keeps the stored key and never travels in the body.
  if (draft.secret.trim() !== '') body.secret = draft.secret;
  return body;
}

const PROTOCOLS = ['anthropic', 'openai'] as const;
const AUTH_SCHEMES = ['', 'x-api-key', 'bearer'] as const;
const STRUCTURED_OUTPUT_MODES = ['json-schema', 'json-mode', 'prompt-only'] as const;

function numberProblem(value: number, minimum: number, maximum: number, integer: boolean): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a finite number';
  if (integer && !Number.isInteger(value)) return 'must be an integer';
  if (value < minimum || value > maximum) return `must be between ${minimum} and ${maximum}`;
  return null;
}

/**
 * The client-side half of validation. The server is still the authority (its save re-reads the
 * candidate through the runtime registry); this catches the mistakes the server reports as one
 * profile-wide `profile-invalid` so they can be drawn at the field that owns them.
 */
export function validateDrafts(drafts: readonly InferenceProfileDraft[]): Record<string, string> {
  const problems: Record<string, string> = {};
  const seen = new Set<string>();
  for (const draft of drafts) {
    const id = draft.id.trim();
    if (id === '') problems[`${draft.id}.id`] = 'id-required';
    else if (!/^[A-Za-z0-9._-]+$/.test(id)) problems[`${id}.id`] = 'id-invalid';
    else if (seen.has(id)) problems[`${id}.id`] = 'id-duplicate';
    seen.add(id);
    if (!PROTOCOLS.includes(draft.protocol)) problems[`${id}.protocol`] = 'protocol-invalid';
    if (!AUTH_SCHEMES.includes(draft.authScheme)) problems[`${id}.authScheme`] = 'auth-scheme-invalid';
    if (draft.baseUrl.trim() === '') problems[`${id}.baseUrl`] = 'base-url-required';
    else if (!/^https?:\/\//.test(draft.baseUrl.trim())) problems[`${id}.baseUrl`] = 'base-url-invalid';
    if (draft.model.trim() === '') problems[`${id}.model`] = 'model-required';
    if (draft.apiKeyFile.trim() === '' && draft.secret.trim() === '') problems[`${id}.apiKeyFile`] = 'credential-required';
    const numeric: Array<[string, number, number, number, boolean]> = [
      ['timeoutMs', draft.timeoutMs, 1, 600000, true],
      ['maxOutputTokens', draft.maxOutputTokens, 1, 32768, true],
      ['temperature', draft.temperature, 0, 2, false],
      ['budget.callsPerMinute', draft.budget.callsPerMinute, 1, 1_000_000, true],
      ['budget.callsPerDay', draft.budget.callsPerDay, 1, 1_000_000, true],
      ['budget.maxOutputTokensPerRun', draft.budget.maxOutputTokensPerRun, 1, 1_000_000, true],
      ['capabilities.maxContextTokens', draft.capabilities.maxContextTokens, 1, 1_000_000, true],
      ['capabilities.maxOutputTokens', draft.capabilities.maxOutputTokens, 1, 1_000_000, true],
    ];
    for (const [key, value, minimum, maximum, integer] of numeric) {
      const problem = numberProblem(value, minimum, maximum, integer);
      if (problem !== null) problems[`${id}.${key}`] = problem;
    }
    if (!STRUCTURED_OUTPUT_MODES.includes(draft.capabilities.structuredOutput)) {
      problems[`${id}.capabilities.structuredOutput`] = 'structured-output-invalid';
    }
  }
  return problems;
}

/** Maps the server's one-profile-wide message onto the field it names, when it names one. */
export function serverFieldProblem(message: string): { id: string | null; field: string | null } {
  const named = /inference profile ([A-Za-z0-9._-]+) has an invalid ([A-Za-z0-9.]+)/.exec(message);
  if (named !== null) return { id: named[1] ?? null, field: named[2] ?? null };
  const backticked = /inference profile ([A-Za-z0-9._-]+) is invalid: `([^`]+)`/.exec(message);
  if (backticked !== null) return { id: backticked[1] ?? null, field: backticked[2] ?? null };
  const plain = /inference profile ([A-Za-z0-9._-]+) is invalid: ([A-Za-z0-9.]+) must be/.exec(message);
  if (plain !== null) return { id: plain[1] ?? null, field: plain[2] ?? null };
  if (/credential named by apiKeyFile/.test(message)) return { id: null, field: 'apiKeyFile' };
  const unknown = /unknown field\(s\): ([A-Za-z0-9._,-]+)/.exec(message);
  if (unknown !== null) return { id: null, field: (unknown[1] ?? '').split(',')[0]?.trim() || null };
  return { id: null, field: null };
}
