import os from 'os';
import path from 'path';

import { activityStore, BOOT_ID, chatRunRegistry, createChatControlService } from '@/modules/websocket/index.js';
import { providerRuntimeService, uiLastOpenedSessionService } from '@/modules/providers/index.js';
import { sessionsDb } from '@/modules/database/index.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import { terminalTextStyles } from '@/shared/utils.js';

import { createGitModule } from './modules/git/index.js';
import { locateQuayFleetCli, quayFleetRegistry } from './modules/quay/index.js';
import { createCockpitCardsModule, createCockpitModule } from './modules/cockpit/index.js';
import { createCockpitBriefDeps } from './cockpit-brief-wiring.js';
import { createCockpitCardExecutors } from './cockpit-executors-wiring.js';
import { createCockpitFleetProvider } from './cockpit-fleet-wiring.js';
import { createFileLiaisonStore, createLiaisonModule, createQuayFleetRunner } from './modules/liaison/index.js';
import { setReplySuggestionsUsageObserver } from './modules/reply-suggestions/index.js';
import { contextEvents } from './modules/context-events/index.js';
import { createDurableCommandReceiptControl } from './modules/command-receipts/index.js';
import type { ServerSettings } from './modules/settings/index.js';

/**
 * The cockpit and liaison feature wiring, moved out of `server/index.ts`.
 *
 * One factory builds the process's single chat control service and the two
 * feature modules that send through it (the cockpit cards/hub and the M3
 * liaison inbox). Its root-local inputs are the boot-time server settings
 * reading and the bootstrap-resolved cockpit feedback file; everything else is
 * reached through the owning module's barrel.
 */
export function createCockpitLiaisonWiring(input: {
    serverSettings: ServerSettings;
    /** The bootstrap's ONE data-root resolution, handed down as an explicit input. */
    cockpitCardFeedbackPath: string;
}) {
    const { serverSettings, cockpitCardFeedbackPath } = input;
// The cockpit's CARD module is built BELOW, after the one chat control service it sends
// through exists: its two content executors are bound to that service in
// `cockpit-executors-wiring.ts`. The module is a leaf, so the boot-time `cockpit.fixtureCards`
// switch selects the fixture provider and the brief service's seams are bound in
// `cockpit-brief-wiring.ts`.
const queryClaude = providerRuntimeService.getRunner('claude');
const queryCursor = providerRuntimeService.getRunner('cursor');
const gitRoutes = createGitModule({
    queryClaude,
    queryCursor,
});

// The single chat control service every front end shares. Built here — the one
// composition root — before the WebSocket server exists, so the *same* instance
// is handed to the gateway's chat verbs and to the scheduled-message timer.
// Neither consumer constructs one of its own; a second instance would give each
// a separate control plane behind one protocol.
// The process's single control service, decorated so EVERY accepted send writes its durable
// command receipt first (AC-549). The wrapper preserves every verb; only `send` is enriched.
const chatControl = createDurableCommandReceiptControl(
  createChatControlService({
    runtime: providerRuntimeService,
    // With no session named, `approvals_list` / `answerApproval` must scan the
    // SAME sessions `overview`'s `awaitingPermission` list can report, or one
    // tool would call a workspace idle while the other names a parked session.
    // `overview` reads the activity store's held sessions, which includes a
    // parked RESIDENT session the run registry never enrolled — so the union,
    // not `listRunningRuns()` alone, is the aligned candidate set.
    listApprovalSessionIds: () => [
        ...new Set([
            ...chatRunRegistry.listRunningRuns().map((run) => run.sessionId),
            ...activityStore.sessionIds(),
        ]),
    ],
    // The person's accepted send is the utterance. The recorder is fire-and-forget
    // and contained on both sides, so a stream failure never reaches the send.
    recordContextEvent: (event) => {
        void contextEvents.record(event);
    },
  }),
  { bootId: BOOT_ID },
);

// The cockpit's CARD module: the registry, the confirmation channel, the two content executors
// (`session.send` / `session.start`), the quay-fleet provider and the thin
// `/api/cockpit/cards` router. Its executors are bound to the SAME `chatControl` above, so
// confirming a card opens no second send path; the fleet provider's CLI and digest readings are
// bound in `cockpit-fleet-wiring.ts` so the leaf module imports no sibling.
const cockpitCards = createCockpitCardsModule({
    fixtureCards: serverSettings.cockpit.fixtureCards,
    fixtureSubject: serverSettings.cockpit.fixtureSubject,
    fixtureFeedback: serverSettings.cockpit.fixtureFeedback,
    // The feedback overlay is Cloudpit's own lifecycle state: it survives a refresh and a
    // restart, so a sent-but-unconfirmed action is still readable on the next boot.
    feedbackFilePath: cockpitCardFeedbackPath,
    providers: [
        createCockpitFleetProvider({
            enabled: serverSettings.cockpit.fleetCards.enabled,
            ttlMs: serverSettings.cockpit.fleetCards.ttlMs,
        }).provider,
    ],
    executors: createCockpitCardExecutors({
        control: chatControl,
        sessionStart: serverSettings.cockpit.sessionStart,
    }),
    briefDeps: createCockpitBriefDeps(),
});

// The cockpit hub: ONE per process, the state every display and input device of a user shares.
// Built here because its two seams are composition-root knowledge: the target rules read the
// fleet registry's per-project pin and the browser's last-opened pointer, and a confirmed send
// goes through the SAME chat control service the composer and the MCP gateway use — the
// cockpit opens no second send path. `quay://<project>/…`'s project segment is the fleet
// registry id; the display reports the roster that maps it back to a Cloudpit project id.
const cockpitHub = createCockpitModule({
    resolveTarget: async (state) => {
        const focusUri = state.focusUri;
        const segment = focusUri === null ? null : /^quay:\/\/([^/]+)\//.exec(focusUri)?.[1] ?? null;
        if (segment === null) {
            return { target: null, reason: 'no-focus' as const };
        }
        const project = state.visible.projects.find(
            (candidate) =>
                (candidate.fleetProjectId !== null
                    && candidate.fleetProjectId.toLowerCase() === segment.toLowerCase())
                || candidate.name.toLowerCase() === segment.toLowerCase(),
        );
        if (project === undefined) {
            return { target: null, reason: 'no-focus' as const };
        }

        // The rule from the cockpit's routing task: the fleet's pinned interface session
        // first, the last-opened session as the fallback, and nothing at all if neither
        // exists (a preview with no destination, never a guessed one).
        const reading = await quayFleetRegistry.readInterfaceSession(project.projectId);
        let sessionId = reading.ok ? reading.interfaceSessionId : null;
        let source: 'pinned' | 'recent' = 'pinned';
        const fleetUnavailableReason = reading.ok ? null : reading.reason;
        if (sessionId === null) {
            source = 'recent';
            const pointer = uiLastOpenedSessionService.readLastOpened();
            const candidate = pointer === null ? null : sessionsDb.getSessionById(pointer.sessionId);
            // The pointer is global; a session belonging to another project's path is not this
            // project's target, and routing there would be the wrong-object failure this
            // surface exists to prevent.
            if (candidate !== null && project.projectPath !== ''
                && candidate.project_path === project.projectPath) {
                sessionId = candidate.session_id;
            }
        }
        if (sessionId === null) {
            return { target: null, reason: 'no-session' as const };
        }
        // The preview names the destination conversation by its TITLE. The row's `custom_name`
        // already coalesces the user's rename with the transcript-derived name; without it the
        // card fell back to the raw session UUID, which tells the person nothing.
        const sessionTitle = sessionsDb.getSessionById(sessionId)?.custom_name ?? null;
        return {
            target: {
                sessionId,
                projectId: project.projectId,
                projectName: project.name,
                sessionTitle,
                source,
                fleetUnavailableReason,
            },
            reason: null,
        };
    },
    send: async (userId, message) => {
        const result = await chatControl.send(
            { userId, via: 'websocket' },
            { sessionId: message.sessionId, content: message.content },
        );
        if (!result.ok) {
            console.warn('[Cockpit] Confirmed send refused', {
                sessionId: message.sessionId,
                code: result.code,
            });
        }
    },
    // The cockpit's focus / reference-resolution / send-card events are recorded
    // for the host stream only; they never travel back over a websocket.
    recordContextEvent: (event) => {
        void contextEvents.record(event);
    },
});

// The reply-suggestions ledger's read-only tap: every `shown` / `picked` /
// `redrawn` row becomes the matching `chip.*` context event. The ledger itself
// keeps its file, rotation and field names unchanged.
setReplySuggestionsUsageObserver((record) => contextEvents.recordUsage(record));

// M3 liaison delivery (`liaison-delivery-by-initiative-and-project`). The module is a leaf:
// it knows the (initiative, project) → session resolution, the three-state reading and the
// initiative inbox, and nothing about the fleet CLI's location, the host registry or the chat
// control plane. Those three are the composition root's knowledge, injected here:
//
//   · `runFleet` spawns the ONE located `quay-fleet` binary;
//   · `isSessionLive` reads the process-wide host registry — a session is alive exactly when
//     a host is serving it (`liveHostForSession`), which is the authoritative reading in this
//     process (the probe's `pid`/`procStart` cross-check exists for readers that lack one);
//   · `sendMessage` is the SAME chat control service the composer, the MCP gateway and the
//     timer use — the liaison path opens no second send path.
//
// The inbox and the delivery log live under the fleet home rather than the Cloudpit data
// directory: they are the initiative's queue, and `QUAY_FLEET_HOME` is where the fleet itself
// keeps its state.
const liaisonFleetHome = process.env.QUAY_FLEET_HOME?.trim() || path.join(os.homedir(), '.quay-fleet');
const liaisonModule = createLiaisonModule({
    runFleet: createQuayFleetRunner({ locateBin: () => locateQuayFleetCli().binPath }),
    isSessionLive: (sessionId) => sessionHostManager.liveHostForSession(sessionId) !== null,
    sendMessage: async ({ sessionId, content, userId }) => {
        const result = await chatControl.send(
            { userId: userId ?? null, via: 'mcp' },
            { sessionId, content },
        );
        return result.ok
            ? { ok: true, deliveryId: result.deliveryId, runId: result.runId }
            : { ok: false, code: result.code, message: result.message };
    },
    store: createFileLiaisonStore({ directory: path.join(liaisonFleetHome, 'liaison') }),
    log: (message) => console.log(`${terminalTextStyles.info('[INFO]')} ${message}`),
});

// A session that just became live drains the messages it was owed. The host registry is the
// ONE announcement of "someone is serving this session now" — it covers both a resident
// restore and a lazy first open — so the liaison inbox watches IT rather than subscribing to
// each transport separately. The set makes the event "became live", not "is live": a change
// announcement for a session that was already serving must not be read as a recovery.
    const liaisonLiveSessions = new Set<string>();
sessionHostManager.onChange(() => {
    const live = new Set<string>();
    for (const host of sessionHostManager.snapshot()) {
        if (host.state === 'closed') continue;
        for (const sessionId of host.bindings.keys()) live.add(sessionId);
    }
    const recovered = [...live].filter((sessionId) => !liaisonLiveSessions.has(sessionId));
    liaisonLiveSessions.clear();
    for (const sessionId of live) liaisonLiveSessions.add(sessionId);
    for (const sessionId of recovered) {
        void liaisonModule.handleSessionRecovered(sessionId).catch((error: unknown) => {
            console.warn(
                '[WARN] Liaison inbox redelivery failed:',
                error instanceof Error ? error.message : error,
            );
        });
    }
});
    return { queryClaude, queryCursor, gitRoutes, chatControl, cockpitCards, cockpitHub, liaisonModule };
}
