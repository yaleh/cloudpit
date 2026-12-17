/**
 * The remote-access hub-address controller (gap-remote-access-hub-url-config).
 *
 * Split from `remote-access.service.ts` so both files stay under the 260-line
 * ceiling. The controller owns the effective hub reading and the switch
 * transition; the coordinator supplies the live state it needs (the current
 * wiring, the phase, and the `disconnect`/`ensureStarted` transitions), so the
 * credential clearing and the client rebuild happen in exactly one order:
 * disconnect/revoke the old hub, clear the 0600 file, install the new client,
 * remain `disconnected`.
 */
import { AppError } from '@/shared/utils.js';

import { DEFAULT_PITLANE_BASE_URL, normalizePitlaneHubUrl } from './hub-url.js';
import type { CloudWiring } from './cloud-wiring.service.js';
import type { ResolvedRemoteAccessHub } from './remote-access.settings.js';
import type { RemoteAccessHubConfig, RemoteAccessStatus } from './remote-access.types.js';

/** The wiring surface the coordinator actually drives. */
export type RemoteAccessWiring = Pick<
  CloudWiring,
  'baseUrl' | 'client' | 'store' | 'startDeviceFlow'
>;

export type RemoteAccessHubControllerOptions = {
  /** The resolved server-side hub reading; absent derives a default-only view. */
  hub?: ResolvedRemoteAccessHub;
  getWiring(): RemoteAccessWiring;
  installWiring(wiring: RemoteAccessWiring): void;
  /** Rebuilds the wiring for `setHubUrl`; absent means the process cannot reconfigure. */
  createWiring?: (hubUrl: string) => RemoteAccessWiring;
  getPhase(): RemoteAccessStatus;
  ensureStarted(): Promise<void>;
  disconnect(): Promise<unknown>;
};

export type RemoteAccessHubController = {
  /** The effective hub address and its source (env lock / saved setting / default). */
  current(): RemoteAccessHubConfig;
  /**
   * Rebuild the connector against a new hub. Allowed only while `disconnected`.
   * The caller persists the setting; this method owns the transition.
   */
  setHubUrl(raw: string): Promise<RemoteAccessHubConfig>;
};

export function createRemoteAccessHubController(
  options: RemoteAccessHubControllerOptions,
): RemoteAccessHubController {
  let hub: ResolvedRemoteAccessHub | null = options.hub ?? null;

  function current(): RemoteAccessHubConfig {
    if (hub) {
      return {
        hubUrl: hub.hubUrl,
        hubOrigin: hub.hubOrigin,
        source: hub.source,
        editable: hub.editable,
        defaultHubUrl: hub.defaultHubUrl,
        savedHubUrl: hub.savedHubUrl,
      };
    }
    const wiring = options.getWiring();
    let hubOrigin = '';
    try {
      hubOrigin = new URL(wiring.baseUrl).origin;
    } catch {
      hubOrigin = '';
    }
    return {
      hubUrl: wiring.baseUrl,
      hubOrigin,
      source: 'default',
      editable: true,
      defaultHubUrl: DEFAULT_PITLANE_BASE_URL,
      savedHubUrl: null,
    };
  }

  async function setHubUrl(rawHubUrl: string): Promise<RemoteAccessHubConfig> {
    let normalized: ReturnType<typeof normalizePitlaneHubUrl>;
    try {
      normalized = normalizePitlaneHubUrl(rawHubUrl);
    } catch (error) {
      throw new AppError(error instanceof Error ? error.message : String(error), {
        code: 'INVALID_HUB_URL',
        statusCode: 400,
      });
    }
    const before = current();
    if (before.source === 'env') {
      throw new AppError('The Pitlane hub URL is managed by PITLANE_BASE_URL on this deployment.', {
        code: 'HUB_URL_MANAGED_BY_ENV',
        statusCode: 409,
      });
    }
    await options.ensureStarted();
    if (options.getPhase() !== 'disconnected') {
      throw new AppError('Disconnect remote access before switching hubs.', {
        code: 'REMOTE_ACCESS_DISCONNECT_FIRST',
        statusCode: 409,
      });
    }
    if (!options.createWiring) {
      throw new AppError('Remote access cannot be reconfigured in this process.', {
        code: 'REMOTE_ACCESS_CONFIG_UNAVAILABLE',
        statusCode: 500,
      });
    }
    // Disconnect/revoke on the OLD hub and clear its local credentials before the
    // new client exists, so nothing minted by the old hub can be replayed.
    await options.disconnect();
    options.installWiring(options.createWiring(normalized.hubUrl));
    const isDefault = normalized.hubUrl === before.defaultHubUrl;
    hub = {
      hubUrl: normalized.hubUrl,
      hubOrigin: normalized.hubOrigin,
      source: isDefault ? 'default' : 'setting',
      editable: true,
      defaultHubUrl: before.defaultHubUrl,
      savedHubUrl: isDefault ? null : normalized.hubUrl,
      problems: [],
    };
    return current();
  }

  return { current, setHubUrl };
}
