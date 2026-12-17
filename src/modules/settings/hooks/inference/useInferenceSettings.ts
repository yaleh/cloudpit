import { useEffect, useMemo, useSyncExternalStore } from 'react';

import {
  fetchInferenceReading,
  postInferenceTest,
  putInferenceSettings,
} from '@/modules/settings/hooks/inference/inferenceProfileApi';
import {
  createInferenceSettingsController,
  type InferenceSettingsSnapshot,
} from '@/modules/settings/hooks/inference/inferenceSettingsController';
import type { InferenceDraft, ProfileDraft } from '@/modules/settings/hooks/inference/inferenceProfileDraft';
import type { InferenceProfileId } from '@/modules/settings/hooks/inference/inferenceProfileModel';

/**
 * The Settings → Inference tab's React binding: one controller per tab, subscribed through
 * `useSyncExternalStore`, with the three HTTP calls as the only outside world it touches.
 * Every rule (revision-carrying save, conflict reload, write-only token, deep-link focus) lives
 * in `inferenceSettingsController`.
 */

export type UseInferenceSettingsResult = {
  snapshot: InferenceSettingsSnapshot;
  load: () => Promise<void>;
  updateProvider: (patch: Partial<Pick<InferenceDraft, 'protocol' | 'baseUrl' | 'token'>>) => void;
  updateProfile: (id: InferenceProfileId, patch: Partial<ProfileDraft>) => void;
  save: () => Promise<void>;
  test: () => Promise<void>;
};

export function useInferenceSettings(): UseInferenceSettingsResult {
  const controller = useMemo(
    () => createInferenceSettingsController({
      read: fetchInferenceReading,
      save: putInferenceSettings,
      test: postInferenceTest,
    }),
    [],
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    // React's development StrictMode cleans this effect up and sets it up again on the same
    // controller; re-arming before the read keeps that pass from leaving a dead controller.
    controller.activate();
    void controller.load();
    return () => controller.dispose();
  }, [controller]);

  return {
    snapshot,
    load: controller.load,
    updateProvider: controller.updateProvider,
    updateProfile: controller.updateProfile,
    save: controller.save,
    test: controller.test,
  };
}
