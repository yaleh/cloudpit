import { authenticatedFetch, readApiJson } from '@/shared/api';
import {
  INFERENCE_DRAFT_ROUTE,
  INFERENCE_SETTINGS_ROUTE,
  INFERENCE_TEST_ROUTE,
} from '@/modules/settings/hooks/inferenceProfileModel';
import type {
  InferenceDraftReading,
  InferenceProfileDraft,
  InferenceSettingsReading,
  InferenceTestReading,
} from '@/modules/settings/hooks/inferenceProfileModel';
import { wireProfile } from '@/modules/settings/hooks/inferenceProfileDraft';

/**
 * The four HTTP calls Settings → Inference makes, each unwrapped through the shared error
 * envelope. The route strings live in `inferenceProfileModel.ts`; the body shapes are the
 * server's write vocabulary, so a criterion can stub `authenticatedFetch` and read them back.
 */

export async function fetchInferenceReading(): Promise<InferenceSettingsReading> {
  return readApiJson<InferenceSettingsReading>(await authenticatedFetch(INFERENCE_SETTINGS_ROUTE));
}

export async function postInitialDraft(source: 'defaults' | 'legacy'): Promise<InferenceDraftReading> {
  return readApiJson<InferenceDraftReading>(await authenticatedFetch(INFERENCE_DRAFT_ROUTE, {
    method: 'POST',
    body: JSON.stringify({ source }),
  }));
}

export async function putInferenceSettings(
  expectedRevision: string,
  drafts: readonly InferenceProfileDraft[],
): Promise<InferenceSettingsReading> {
  return readApiJson<InferenceSettingsReading>(await authenticatedFetch(INFERENCE_SETTINGS_ROUTE, {
    method: 'PUT',
    body: JSON.stringify({ expectedRevision, profiles: drafts.map(wireProfile) }),
  }));
}

export async function postInferenceTest(draft: InferenceProfileDraft): Promise<InferenceTestReading> {
  return readApiJson<InferenceTestReading>(await authenticatedFetch(INFERENCE_TEST_ROUTE, {
    method: 'POST',
    body: JSON.stringify({ profile: wireProfile(draft) }),
  }));
}

/** A one-line failure text; deliberately not one of the pinned cross-file helper-copy names. */
export function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export function errorCode(failure: unknown): string | null {
  const code = (failure as { code?: unknown })?.code;
  return typeof code === 'string' ? code : null;
}
