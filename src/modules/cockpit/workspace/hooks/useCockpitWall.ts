import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import type { NavigateFunction } from 'react-router-dom';

import type { InitiativeReadingConnection } from '@/modules/cockpit/hooks/useInitiatives';
import { decideInitiative } from '@/modules/cockpit/hooks/useInitiatives';
import type {
  ObservationWallEntry,
  ObservationWallView,
} from '@/modules/cockpit/hooks/useObservationWall';
import {
  markObservationSeen,
  observationPinnedUris,
  toggleObservationPin,
  useObservationWall,
} from '@/modules/cockpit/hooks/useObservationWall';
import { parseObservationUri } from '@/modules/cockpit/contract/observationUri';
import type { CockpitEcho } from '@/modules/cockpit/workspace/hooks/useCockpitEcho';

/** How often the wall's liveness labels are re-derived ("3 min ago" must not freeze). */
const LIVENESS_TICK_MS = 30_000;

export type CockpitWallInput = {
  t: TFunction;
  initiative: InitiativeReadingConnection;
  navigate: NavigateFunction;
  setEcho: Dispatch<SetStateAction<CockpitEcho | null>>;
};

/**
 * The observation wall (GET /api/observation/wall): the cockpit's home.
 *
 * The wall's read, its in-place preview, its pin writes and the initiative/pin actions that
 * share the wall's pin cache all live here. Both the pin and the preview are transitions the
 * page performs itself — an observation URI is not a board address, so it is not the hub's.
 */
export function useCockpitWall({ t, initiative, navigate, setEcho }: CockpitWallInput) {
  // The observation wall (GET /api/observation/wall): the cockpit's home.
  const observation = useObservationWall();
  // The initiative whose pin write is in flight, so its button states it is busy.
  const [initiativePinPendingUri, setInitiativePinPendingUri] = useState<string | null>(null);
  // The wall's liveness labels ("3 min ago") are re-derived on a slow tick, so a timestamp is a
  // reading about now rather than about the moment the page happened to mount.
  const [now, setNow] = useState(() => Date.now());
  // The object whose in-place preview is open; `null` when the stage shows the list alone.
  const [wallPreviewUri, setWallPreviewUri] = useState<string | null>(null);
  // The object whose pin write is in flight.
  const [wallPinPendingUri, setWallPinPendingUri] = useState<string | null>(null);

  // The observation wall's reading, and the entries the stage draws (empty while loading).
  const wallView: ObservationWallView = observation.view;
  const wallEntries = useMemo(
    () => (wallView.status === 'loaded' ? wallView.wall.entries : []),
    [wallView],
  );

  // The wall's liveness labels are re-derived on a slow tick ("3 min ago" must not freeze).
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), LIVENESS_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  // The preview's entry, resolved from the live wall. A tile a re-read removes closes the
  // preview instead of leaving a stale object on the stage.
  const wallPreviewEntry = useMemo<ObservationWallEntry | null>(
    () =>
      wallPreviewUri === null
        ? null
        : wallEntries.find((entry) => entry.object.uri === wallPreviewUri) ?? null,
    [wallEntries, wallPreviewUri],
  );
  useEffect(() => {
    if (wallPreviewUri !== null && wallView.status === 'loaded' && wallPreviewEntry === null) {
      setWallPreviewUri(null);
    }
  }, [wallPreviewEntry, wallPreviewUri, wallView.status]);

  /**
   * Opening a tile's preview. THE OPEN IS THE SEE: one `POST /seen` for this open, then the
   * local wall drops the object's deltas (the cursor is the server's, so they clear on every
   * device). 「稍后再看」 closes without this call — that is the whole difference.
   */
  const openWallEntry = useCallback(
    (uri: string) => {
      const entry = wallEntries.find((candidate) => candidate.object.uri === uri);
      if (entry === undefined) return;
      setWallPreviewUri(uri);
      void markObservationSeen(entry.object.uri, entry.object.revision)
        .then(() => observation.applySeen(entry.object.uri, entry.object.revision))
        .catch((error) => {
          setEcho({
            kind: 'refused',
            text: t('cockpit.observationSeenFailed'),
            reason: error instanceof Error ? error.message : '',
            next: t('cockpit.observationSeenNext'),
          });
        });
    },
    [observation, t, wallEntries, setEcho],
  );

  const closeWallPreview = useCallback(() => setWallPreviewUri(null), []);

  /**
   * Pin / unpin one initiative on the observation wall. The URI is the fleet's reserved
   * address; the wall's read is re-run afterwards so the shared pin cache — the one source the
   * sidebar and the cockpit's buttons both read — reflects the write.
   */
  const toggleInitiativePin = useCallback(
    async (uri: string) => {
      setInitiativePinPendingUri(uri);
      try {
        await toggleObservationPin(uri, !observationPinnedUris().has(uri));
        await observation.reload();
      } catch (error) {
        setEcho({
          kind: 'refused',
          text: t('cockpit.initiativePinFailed'),
          reason: error instanceof Error ? error.message : '',
          next: t('cockpit.initiativePinNext'),
        });
      } finally {
        setInitiativePinPendingUri(null);
      }
    },
    [observation, t, setEcho],
  );

  /**
   * The decision queue's only write. It goes through the server's decide route (which pins
   * provenance to a human fact) and re-reads the initiatives on success so the queue is the
   * server's reading rather than a local guess.
   */
  const decidePort = useCallback(
    async (request: Parameters<typeof decideInitiative>[0]) => {
      const outcome = await decideInitiative(request);
      if (outcome.ok) {
        await initiative.reload();
      }
      return outcome;
    },
    [initiative],
  );

  /** Pin / unpin one wall object. The wall is re-read so the tile's residency is the server's. */
  const toggleWallPin = useCallback(
    async (uri: string) => {
      const entry = wallEntries.find((candidate) => candidate.object.uri === uri);
      if (entry === undefined) return;
      setWallPinPendingUri(uri);
      try {
        await toggleObservationPin(uri, !entry.pinned);
        await observation.reload();
        setEcho({
          kind: 'done',
          text: t(entry.pinned ? 'cockpit.observationUnpinnedEcho' : 'cockpit.observationPinnedEcho', {
            title: entry.object.title,
          }),
        });
      } catch (error) {
        setEcho({
          kind: 'refused',
          text: t('cockpit.observationPinFailed'),
          reason: error instanceof Error ? error.message : '',
          next: t('cockpit.observationPinNext'),
        });
      } finally {
        setWallPinPendingUri(null);
      }
    },
    [observation, t, wallEntries, setEcho],
  );

  /** A session tile's one door into the conversation, and its reason when it has no id. */
  const openWallSession = useCallback(() => {
    if (wallPreviewEntry === null) return;
    const parsed = parseObservationUri(wallPreviewEntry.object.uri);
    if (parsed === null || parsed.kind !== 'session') return;
    navigate(`/session/${encodeURIComponent(parsed.id)}`);
  }, [navigate, wallPreviewEntry]);

  /**
   * Architecture tiles open the architecture tab with the changed entity focused
   * (`?entity=` is the tab's own deep-link parameter). The digest carries the session the
   * graph was read from; without it there is no tab to open, and the preview states that.
   */
  const wallArchitectureSessionId = useMemo(() => {
    if (wallPreviewEntry === null || wallPreviewEntry.object.kind !== 'architecture') return null;
    const digest = wallPreviewEntry.object.digest;
    for (const key of ['sessionId', 'session', 'sourceSessionId']) {
      const value = digest[key];
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    return null;
  }, [wallPreviewEntry]);

  const openWallArchitecture = useCallback(() => {
    if (wallArchitectureSessionId === null) return;
    const digest = wallPreviewEntry?.object.digest ?? {};
    const entityCandidate = [digest.entityId, digest.entity, digest.focusEntity].find(
      (value): value is string => typeof value === 'string' && value.trim() !== '',
    );
    const search = new URLSearchParams();
    if (entityCandidate !== undefined) search.set('entity', entityCandidate);
    // The architecture tile's structural diff travels as package-level deep-link parameters
    // (`diffPkg` / `diffPkgEdge`), which the tab marks on the drawing. Only well-typed entries
    // are forwarded: a malformed digest must not break the link.
    const diffPackages = Array.isArray(digest.diffPackages)
      ? digest.diffPackages.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      : [];
    for (const packageId of diffPackages) search.append('diffPkg', packageId.trim());
    const diffPackageEdges = Array.isArray(digest.diffPackageEdges) ? digest.diffPackageEdges : [];
    for (const edge of diffPackageEdges) {
      if (edge === null || typeof edge !== 'object') continue;
      const from = (edge as { from?: unknown }).from;
      const to = (edge as { to?: unknown }).to;
      if (typeof from !== 'string' || typeof to !== 'string') continue;
      if (from.trim() === '' || to.trim() === '') continue;
      search.append('diffPkgEdge', `${from.trim()}->${to.trim()}`);
    }
    const suffix = search.toString();
    navigate(
      `/session/${encodeURIComponent(wallArchitectureSessionId)}/architecture${suffix === '' ? '' : `?${suffix}`}`,
    );
  }, [navigate, wallArchitectureSessionId, wallPreviewEntry]);

  return {
    observation,
    now,
    wallView,
    wallEntries,
    wallPreviewUri,
    wallPreviewEntry,
    wallPinPendingUri,
    initiativePinPendingUri,
    openWallEntry,
    closeWallPreview,
    toggleInitiativePin,
    toggleWallPin,
    openWallSession,
    wallArchitectureSessionId,
    openWallArchitecture,
    decidePort,
  };
}
