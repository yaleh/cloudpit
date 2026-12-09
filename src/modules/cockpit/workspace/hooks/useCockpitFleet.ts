import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';

import { api } from '@/shared/api';
import type { QuayFleetCliState, QuayFleetSummary } from '@/shared/types';
import { projectNameFromPath } from '@/modules/cockpit/contract/cockpitView';
import type { CockpitProject } from '@/modules/cockpit/contract/cockpitView';
import type {
  CockpitFleetPort,
  CockpitFleetReading,
  CockpitFleetWriteResult,
} from '@/modules/cockpit/contract/cockpitFleetPort';

/** One fleet reading; the discriminated union keeps a failed read from being drawn as empty. */
export type FleetReading =
  | { status: 'loading' }
  | {
      status: 'loaded';
      projects: CockpitProject[];
      /** Whether the server could ask quay-fleet at all (false = the CLI is missing or incompatible). */
      fleetAvailable: boolean;
      /** The server's reason the fleet CLI could not be asked. */
      fleetReason: string | null;
      /**
       * The locator's state, when the server reported one. `null` for an older server that
       * only sends `{available, reason}`; the page must not invent a state it was not given.
       */
      fleetState: QuayFleetCliState | null;
      /** The binary the server selected, shown beside the notice. */
      fleetBinPath: string | null;
      /** The CLI's self-reported version, shown beside the notice. */
      fleetVersion: string | null;
    }
  | { status: 'error'; message: string };

/**
 * The deploy strip's queue reading: `ready + todo` over the SAME project reading the cards use.
 *
 * Declared structurally instead of importing `DeployQueueReading` from `workspace/DeployReadiness`:
 * a hook in `workspace/hooks` importing its parent directory is exactly the directory edge the
 * frontend cycle ratchet pins to zero. The page hands this to `<DeployReadiness>` and structural
 * typing matches its prop.
 */
export type CockpitQueueReading = { ready: number; todo: number };

/**
 * The fleet reading behind the project strip and the fleet tiles (`GET /api/quay/fleet-summary`),
 * the deploy queue summed over it, the fleet-CLI gate, and the production binding of the fleet
 * registry seam.
 */
export function useCockpitFleet(t: TFunction) {
  const [fleet, setFleet] = useState<FleetReading>({ status: 'loading' });

  const loadFleet = useCallback(async () => {
    setFleet({ status: 'loading' });
    try {
      const response = await api.quayFleetSummary();
      if (!response.ok) {
        setFleet({ status: 'error', message: `HTTP ${response.status}` });
        return;
      }
      const summary = (await response.json()) as QuayFleetSummary;
      setFleet({
        status: 'loaded',
        projects: summary.projects.map((project) => ({
          projectId: project.projectId,
          // The fleet registry id is the ONLY project segment the wall mints; an unregistered
          // project keeps `null` and therefore declares no addressable object.
          fleetProjectId: project.fleetProjectId ?? null,
          name: projectNameFromPath(project.projectPath, project.projectId),
          projectPath: project.projectPath,
          driverState: project.driver.state,
          tasks: project.tasks,
          // The tile's pulse strip. Absent on an older server: the stage draws no strip rather
          // than an empty one, so "not reported" never reads as "nothing happened".
          pulse: project.pulse ?? null,
          cached: project.cached,
          error: project.error,
        })),
        // An older server omits `fleet`; that is not the same as "the CLI is missing", so it
        // reads as available and the per-project ids carry the whole story.
        fleetAvailable: summary.fleet?.available !== false,
        fleetReason: summary.fleet?.reason ?? null,
        fleetState: summary.fleet?.state ?? null,
        fleetBinPath: summary.fleet?.binPath ?? null,
        fleetVersion: summary.fleet?.version ?? null,
      });
    } catch (error) {
      setFleet({
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to read the quay fleet',
      });
    }
  }, []);

  useEffect(() => {
    void loadFleet();
  }, [loadFleet]);

  const projects = useMemo<CockpitProject[]>(
    () => (fleet.status === 'loaded' ? fleet.projects : []),
    [fleet],
  );

  // The queue the deploy strip prints as `todo N`: ready + todo over the SAME project reading the
  // cards use — one source, not a second read; `null` when unknown, so no false 0 is drawn.
  const queueReading = useMemo<CockpitQueueReading | null>(
    () => (fleet.status === 'loaded'
      ? projects.reduce<CockpitQueueReading>(
          (sum, p) => ({ ready: sum.ready + p.tasks.ready, todo: sum.todo + p.tasks.todo }),
          { ready: 0, todo: 0 },
        )
      : null),
    [fleet.status, projects],
  );

  // The reading the project strip's gate is drawn from. The stage gets the same two values, so
  // the strip's tooltip and the stage's missing-CLI notice cannot tell two different stories.
  const fleetAvailable = fleet.status === 'loaded' ? fleet.fleetAvailable : true;
  const fleetReason = fleet.status === 'loaded' ? fleet.fleetReason : null;

  /**
   * Why a project cannot be opened, or `null` when it can. Two causes, and they are NOT the same
   * sentence: 「未登记」 is a registry action (`quay-fleet registry add`), 「驱动不可用」 is a
   * runtime one. A project whose root the fleet does not know has no `quay://` segment to open,
   * and a registered project whose driver did not answer has nothing to show behind its board.
   */
  const projectBlock = useCallback(
    (project: CockpitProject): { reason: string; next: string } | null => {
      if (!fleetAvailable) {
        return {
          reason: t('cockpit.fleetCliMissing', { reason: fleetReason ?? '' }),
          next: t('cockpit.fleetCliMissingNext'),
        };
      }
      if ((project.fleetProjectId ?? null) === null) {
        return {
          reason: t('cockpit.projectNotRegistered'),
          next: t('cockpit.projectUnregisteredNext'),
        };
      }
      if (project.driverState === 'unavailable') {
        return {
          reason: t('cockpit.projectDriverUnavailable'),
          next: t('cockpit.projectDriverUnavailableNext'),
        };
      }
      return null;
    },
    [fleetAvailable, fleetReason, t],
  );

  /**
   * The fleet registry seam's production binding: the server route that spawns the fleet CLI.
   * A failed request is `{ok:false, reason}` rather than a throw, so the cockpit can say the pin
   * could not be read and fall back instead of blanking the stage.
   */
  const fleetPort = useMemo<CockpitFleetPort>(
    () => ({
      async readInterfaceSession(projectId) {
        const response = await api.quayInterfaceSession(projectId);
        if (!response.ok) return { ok: false, reason: `http-${response.status}` };
        return (await response.json()) as CockpitFleetReading;
      },
      async writeInterfaceSession(projectId, sessionId) {
        const response = await api.pinQuayInterfaceSession(projectId, sessionId);
        if (!response.ok) return { ok: false, reason: `http-${response.status}` };
        return (await response.json()) as CockpitFleetWriteResult;
      },
      async clearInterfaceSession(projectId) {
        const response = await api.clearQuayInterfaceSession(projectId);
        if (!response.ok) return { ok: false, reason: `http-${response.status}` };
        return (await response.json()) as CockpitFleetWriteResult;
      },
    }),
    [],
  );

  return { fleet, projects, queueReading, fleetAvailable, fleetReason, projectBlock, fleetPort, loadFleet };
}
