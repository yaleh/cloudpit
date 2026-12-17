/**
 * The editable projection of the v2 inference document, and the ONE validator the panel uses.
 *
 * NUMBERS TRAVEL AS STRINGS while editing (an `<input>` can be empty or half-typed), so every
 * numeric knob is parsed back here before a save. The bounds mirror the server's validator
 * (`server/modules/llm-gateway/inference-settings.profiles.ts`), so an obvious mistake never
 * makes a round trip; the server remains the authority.
 *
 * THE SAVE BODY IS THE DOCUMENT. There is one `{ provider, profiles }` shape and one revision:
 * a provider save, a reply-suggestions save and a task-history save all PUT the same whole
 * document. A blank token is omitted (keep the stored one), never sent as an empty secret.
 */
import type {
  InferenceBudget,
  InferenceProfileId,
  InferenceProfileSettings,
  InferenceSettingsReading,
} from '@/modules/settings/hooks/inference/inferenceProfileModel';

export type ProfileDraft = {
  model: string;
  timeoutMs: string;
  maxOutputTokens: string;
  temperature: string;
  callsPerMinute: string;
  callsPerDay: string;
  batchSize: string;
  maxSectionChars: string;
  maxOutputTokensPerRun: string;
};

export type InferenceDraft = {
  protocol: 'anthropic' | 'openai';
  baseUrl: string;
  /** Starts blank: a blank save keeps the stored token, and the value is never read back. */
  token: string;
  default: ProfileDraft;
  'task-history': ProfileDraft;
};

/** The field key a card reads for its error marker (`default.model`, `baseUrl`, …). */
export function profileFieldKey(id: InferenceProfileId, field: keyof ProfileDraft): string {
  return `${id}.${field}`;
}

function profileDraft(settings: InferenceProfileSettings): ProfileDraft {
  return {
    model: settings.model,
    timeoutMs: String(settings.timeoutMs),
    maxOutputTokens: String(settings.maxOutputTokens),
    temperature: String(settings.temperature),
    callsPerMinute: String(settings.budget.callsPerMinute),
    callsPerDay: String(settings.budget.callsPerDay),
    batchSize: settings.batchSize === undefined ? '' : String(settings.batchSize),
    maxSectionChars: settings.maxSectionChars === undefined ? '' : String(settings.maxSectionChars),
    maxOutputTokensPerRun: settings.budget.maxOutputTokensPerRun === undefined
      ? ''
      : String(settings.budget.maxOutputTokensPerRun),
  };
}

/** The reading, projected into the three cards' editable strings. */
export function draftFromReading(reading: InferenceSettingsReading): InferenceDraft {
  return {
    protocol: reading.provider.protocol,
    baseUrl: reading.provider.baseUrl,
    token: '',
    default: profileDraft(reading.profiles.default),
    'task-history': profileDraft(reading.profiles['task-history']),
  };
}

/** A required integer in `[minimum, maximum]`, or `null` when the text is not one. */
function integerText(value: string, minimum: number, maximum: number): number | null {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) return null;
  return parsed;
}

function temperatureText(value: string): number | null {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) return null;
  return parsed;
}

function validateProfile(id: InferenceProfileId, draft: ProfileDraft): Record<string, string> {
  const problems: Record<string, string> = {};
  const set = (field: keyof ProfileDraft): void => {
    problems[profileFieldKey(id, field)] = 'invalid';
  };
  if (draft.model.trim() === '') set('model');
  if (integerText(draft.timeoutMs, 1, 600_000) === null) set('timeoutMs');
  if (integerText(draft.maxOutputTokens, 1, 32_768) === null) set('maxOutputTokens');
  if (temperatureText(draft.temperature) === null) set('temperature');
  if (integerText(draft.callsPerMinute, 1, 100_000) === null) set('callsPerMinute');
  if (integerText(draft.callsPerDay, 1, 1_000_000) === null) set('callsPerDay');
  if (id === 'task-history') {
    if (integerText(draft.batchSize, 1, 100) === null) set('batchSize');
    if (integerText(draft.maxSectionChars, 1, 1_000_000) === null) set('maxSectionChars');
    // The run cap is optional: blank keeps the shipped/default value rather than sending 0.
    if (draft.maxOutputTokensPerRun.trim() !== '' && integerText(draft.maxOutputTokensPerRun, 1, 100_000_000) === null) {
      set('maxOutputTokensPerRun');
    }
  }
  return problems;
}

/** Every field problem the panel can catch without a request; `{}` means "safe to save". */
export function validateDraft(draft: InferenceDraft): Record<string, string> {
  if (draft.baseUrl.trim() === '') return { baseUrl: 'invalid' };
  return {
    ...validateProfile('default', draft.default),
    ...validateProfile('task-history', draft['task-history']),
  };
}

function budgetOf(draft: ProfileDraft, id: InferenceProfileId): InferenceBudget {
  const budget: InferenceBudget = {
    callsPerMinute: Number(draft.callsPerMinute),
    callsPerDay: Number(draft.callsPerDay),
  };
  if (id === 'task-history' && draft.maxOutputTokensPerRun.trim() !== '') {
    budget.maxOutputTokensPerRun = Number(draft.maxOutputTokensPerRun);
  }
  return budget;
}

function profileBody(id: InferenceProfileId, draft: ProfileDraft): Record<string, unknown> {
  const profile: Record<string, unknown> = {
    model: draft.model.trim(),
    timeoutMs: Number(draft.timeoutMs),
    maxOutputTokens: Number(draft.maxOutputTokens),
    temperature: Number(draft.temperature),
    budget: budgetOf(draft, id),
  };
  if (id === 'task-history') {
    profile.batchSize = Number(draft.batchSize);
    profile.maxSectionChars = Number(draft.maxSectionChars);
  }
  return profile;
}

/**
 * The exact `PUT` body. Call it only after `validateDraft` answered `{}` — the number parses
 * below assume a validated draft. A blank token is omitted, not sent as an empty string.
 */
export function draftBody(
  expectedRevision: string,
  draft: InferenceDraft,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    expectedRevision,
    provider: { protocol: draft.protocol, baseUrl: draft.baseUrl.trim() },
    profiles: {
      default: profileBody('default', draft.default),
      'task-history': profileBody('task-history', draft['task-history']),
    },
  };
  const token = draft.token.trim();
  if (token !== '') body.token = token;
  return body;
}

/** The draft after one card-level patch; the other cards are untouched. */
export function withProviderPatch(
  draft: InferenceDraft,
  patch: Partial<Pick<InferenceDraft, 'protocol' | 'baseUrl' | 'token'>>,
): InferenceDraft {
  return { ...draft, ...patch };
}

export function withProfilePatch(
  draft: InferenceDraft,
  id: InferenceProfileId,
  patch: Partial<ProfileDraft>,
): InferenceDraft {
  return { ...draft, [id]: { ...draft[id], ...patch } };
}
