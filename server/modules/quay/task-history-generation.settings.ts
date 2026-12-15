/**
 * The task-history feature block of the shared inference contract (v2).
 *
 * THE DOCUMENT IS THE ONLY SOURCE. `profiles.task-history` in
 * `~/.config/cloudpit/inference.settings.json` carries the model, timeout, output ceiling,
 * temperature, budget, batch size and section cap. THSR-010 deleted
 * `task-history-report.settings.json`, its project-local `.quay` override and the Settings
 * route that edited them, so there is no second file the run could read or the page could
 * disagree with.
 *
 * NO FILE IS REQUIRED HERE. This module no longer opens one: it projects the validated
 * profile the reader already resolved into the run's feature knobs. The profile layer decides
 * whether the document and the token exist and surfaces a stable typed reason when not.
 */

/** The fixed profile the report always resolves. */
export const TASK_HISTORY_PROFILE_ID = 'task-history' as const;

/** The shipped batch plan, applied when the document leaves the knob absent. */
export const DEFAULT_BATCH_SIZE = 4;

/** The shipped section cap, applied when the document leaves the knob absent. */
export const DEFAULT_MAX_SECTION_CHARS = 4000;

export type TaskHistoryFeatureSettings = {
  profileId: typeof TASK_HISTORY_PROFILE_ID;
  batchSize: number;
  maxSectionChars: number;
};

/** Projects the resolved `task-history` profile into the run's feature knobs. */
export function taskHistoryFeatureSettings(
  profile: { batchSize?: number | undefined; maxSectionChars?: number | undefined },
): TaskHistoryFeatureSettings {
  return {
    profileId: TASK_HISTORY_PROFILE_ID,
    batchSize: profile.batchSize ?? DEFAULT_BATCH_SIZE,
    maxSectionChars: profile.maxSectionChars ?? DEFAULT_MAX_SECTION_CHARS,
  };
}
