import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { authenticatedFetch, readApiJson } from '@/shared/api';
import {
  createCodebuddyModelsController,
  type CodebuddyModelDraft,
  type CodebuddyModelProbe,
  type CodebuddyModelWrite,
  type CodebuddyModelsReading,
  type CodebuddyModelsSnapshot,
} from '@/modules/settings/utils/codebuddyModelsController';

/**
 * The Settings → Agents → CodeBuddy → Models panel's React binding: one controller
 * per panel, subscribed through `useSyncExternalStore`, with the settings API as the
 * only outside world. Every rule (drafts from the server reading, version-carrying
 * full replacement, conflict handling, the saved-entry probe) lives in
 * `codebuddyModelsController`.
 *
 * THE ROUTE IS NAMED HERE rather than in `src/shared/api/index.ts`: that file is an
 * oversize-ratchet file whose baseline may only fall, and these three calls are this
 * panel's whole transport surface. `authenticatedFetch`/`readApiJson` keep auth and
 * the error envelope identical to every other settings call.
 */

/** The one route this panel reads and replaces (and probes below it). */
const CODEBUDDY_MODELS_ROUTE = '/api/settings/codebuddy/models';

async function readCodebuddyModels(): Promise<CodebuddyModelsReading> {
  return readApiJson<CodebuddyModelsReading>(await authenticatedFetch(CODEBUDDY_MODELS_ROUTE));
}

async function saveCodebuddyModels(input: {
  models: CodebuddyModelWrite[];
  expectedVersion: string;
}): Promise<CodebuddyModelsReading> {
  return readApiJson<CodebuddyModelsReading>(await authenticatedFetch(CODEBUDDY_MODELS_ROUTE, {
    method: 'PUT',
    body: JSON.stringify(input),
  }));
}

async function testCodebuddyModel(modelId: string): Promise<CodebuddyModelProbe> {
  return readApiJson<CodebuddyModelProbe>(
    await authenticatedFetch(`${CODEBUDDY_MODELS_ROUTE}/test`, {
      method: 'POST',
      body: JSON.stringify({ id: modelId }),
    }),
  );
}

export type UseCodebuddyModelsResult = {
  snapshot: CodebuddyModelsSnapshot;
  load: () => Promise<void>;
  addDraft: () => void;
  updateDraft: (index: number, patch: Partial<CodebuddyModelDraft>) => void;
  removeDraft: (index: number) => void;
  save: () => Promise<void>;
  testModel: (modelId: string) => Promise<void>;
};

export function useCodebuddyModels(): UseCodebuddyModelsResult {
  const controller = useMemo(
    () => createCodebuddyModelsController({
      read: readCodebuddyModels,
      save: saveCodebuddyModels,
      testModel: testCodebuddyModel,
    }),
    [],
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    // React's development StrictMode cleans this effect up and sets it up again on the
    // same controller; re-arming before the read keeps that pass from leaving a dead
    // controller.
    controller.activate();
    void controller.load();
    return () => controller.dispose();
  }, [controller]);

  return {
    snapshot,
    load: controller.load,
    addDraft: controller.addDraft,
    updateDraft: controller.updateDraft,
    removeDraft: controller.removeDraft,
    save: controller.save,
    testModel: controller.testModel,
  };
}
