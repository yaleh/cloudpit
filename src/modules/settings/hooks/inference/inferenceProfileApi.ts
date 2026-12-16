import { authenticatedFetch, readApiJson } from '@/shared/api';
import {
  INFERENCE_SETTINGS_ROUTE,
  INFERENCE_TEST_ROUTE,
} from '@/modules/settings/hooks/inference/inferenceProfileModel';
import type {
  InferenceProfileId,
  InferenceSettingsReading,
  InferenceTestReading,
} from '@/modules/settings/hooks/inference/inferenceProfileModel';
import {
  draftBody,
  type InferenceDraft,
} from '@/modules/settings/hooks/inference/inferenceProfileDraft';

/**
 * The three HTTP calls Settings → Inference makes, each unwrapped through the shared error
 * envelope. The route strings live in `inferenceProfileModel.ts`; the body shapes are the
 * server's write vocabulary, so a criterion can stub `authenticatedFetch` and read them back.
 *
 * GET and PUT are the SAME document; PUT proves the revision the reading arrived with. `/test`
 * takes a profile id only — the panel tests the provider through the `default` profile.
 */

export async function fetchInferenceReading(): Promise<InferenceSettingsReading> {
  return readApiJson<InferenceSettingsReading>(await authenticatedFetch(INFERENCE_SETTINGS_ROUTE));
}

export async function putInferenceSettings(
  expectedRevision: string,
  draft: InferenceDraft,
): Promise<InferenceSettingsReading> {
  return readApiJson<InferenceSettingsReading>(await authenticatedFetch(INFERENCE_SETTINGS_ROUTE, {
    method: 'PUT',
    body: JSON.stringify(draftBody(expectedRevision, draft)),
  }));
}

export async function postInferenceTest(profileId: InferenceProfileId): Promise<InferenceTestReading> {
  return readApiJson<InferenceTestReading>(await authenticatedFetch(INFERENCE_TEST_ROUTE, {
    method: 'POST',
    body: JSON.stringify({ profileId }),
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

export function failureStatus(failure: unknown): number | null {
  const status = (failure as { status?: unknown })?.status;
  return typeof status === 'number' ? status : null;
}
