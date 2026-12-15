/**
 * agy's launch-metadata strategy: the (model, service profile) pair a session
 * was created under.
 *
 * A profile-only binding is not an identity agy can restore — the model is half
 * of the offer the session was created under — so a selection missing either
 * half writes nothing. The restore read answers the row's recorded profile (or
 * null), never the picker's current value and never the profiles' configured
 * order: the row is the sole source.
 *
 * Mounted as `AgyProvider.launchMetadata`, so the creation route and the
 * restore assembly ask the provider registry and never name agy.
 */
import { sessionProfileBindingDb } from '@/modules/database/index.js';
import type { IProviderLaunchMetadata } from '@/shared/types.js';

export class AgyLaunchMetadataProvider implements IProviderLaunchMetadata {
  bindSessionMetadata({ sessionId, selection }: {
    sessionId: string;
    selection: { model?: string | null; serviceProfileId?: string | null };
  }): void {
    if (!selection.model || !selection.serviceProfileId) {
      return;
    }

    sessionProfileBindingDb.write(sessionId, {
      model: selection.model,
      serviceProfileId: selection.serviceProfileId,
    });
  }

  recordedServiceProfileId(sessionId: string): string | null {
    const recorded = sessionProfileBindingDb.read(sessionId)?.service_profile_id;
    return typeof recorded === 'string' && recorded.trim() !== '' ? recorded.trim() : null;
  }
}
