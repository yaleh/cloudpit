import fs, { promises as fsPromises } from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';

import express from 'express';

import { findApplicationRoot, getModuleDirectory, installVoiceRuntimeConfigReader, IS_PLATFORM, terminalTextStyles } from '@/shared/utils.js';
import { installProcessCrashGuard } from '@/shared/process-crash-guard.js';
import type { LLMProvider } from '@/shared/types.js';
import { installChatRunRegistryPort } from '@/shared/ports/chat-run-registry.port.js';
import { installCockpitEnabledPort } from '@/shared/ports/cockpit-enabled.port.js';
import { installConnectedClientsPort } from '@/shared/ports/connected-clients.port.js';
import { installInitiativeAuditRatioPort } from '@/shared/ports/initiative-audit-ratio.port.js';
import { installProjectsSessionFetchPort } from '@/shared/ports/projects-session-fetch.port.js';
import { installProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import { installSessionAskEventWriterPort } from '@/shared/ports/session-ask-events.port.js';
import { installSessionBlockedEventWriterPort } from '@/shared/ports/session-blocked-events.port.js';
import { installSessionBroadcastPort } from '@/shared/ports/session-broadcast.port.js';
import { installSessionRunEventWriterPort } from '@/shared/ports/session-run-events.port.js';
import { installSessionUserTurnPort } from '@/shared/ports/session-user-turn.port.js';
import { installVoiceLexiconPort } from '@/shared/ports/voice-lexicon.port.js';
import { installVoiceRulesPort } from '@/shared/ports/voice-rules.port.js';
import { createLogRing, installConsoleLogTee } from '@/shared/logging/index.js';
import { createCompositionTable } from '@/shared/composition.js';

import {
    closeSessionsWatcher,
    providerRegistry,
    providerRuntimeService,
    resolveResidentScopeSweepEnabled,
    sessionSynchronizerService,
    sessionsService,
    setActivityChangeNotifier,
    startSessionsWatcherSafely,
    stopClaudeSessionScopes,
    sweepOrphanClaudeSessionScopes,
} from '@/modules/providers/index.js';
import {
    activityStore,
    broadcastHostsChanged,
    broadcastSessionUpserted,
    broadcastSessionUpsertedBatch,
    chatRunRegistry,
    connectedClients,
    WS_OPEN_STATE,
} from '@/modules/websocket/index.js';
import { createResidentRestoreService, sessionHostManager } from '@/modules/session-hosts/index.js';
import { authenticateToken } from './modules/auth/index.js';
import { enforceSharedInstanceOwnerPreflight } from './modules/auth/shared-instance/preflight.js';
import { createDatabaseModule, noticeDismissalsDb, sessionsDb } from './modules/database/index.js';
import { createNoticesRouter, createNoticeRegistry } from './modules/notices/index.js';
import { createSystemModule, createDeployNoticeProvider, readBuildInfo } from './modules/system/index.js';
import { createSettingsModule, loadServerSettings, type ResidentRestoreSettings } from './modules/settings/index.js';
import { MCP_GATEWAY_PATH, startMcpAuditRetention } from './modules/mcp-gateway/index.js';
import { sessionAskSweeper, sessionDigestProducer, startEngineeringCaseComposition } from './modules/observation/index.js';
import {
    contextEvents,
    createSessionAskEventWriter,
    createSessionBlockedEventWriter,
    createSessionRunEventWriter,
} from './modules/context-events/index.js';
import {
    DEBUG_AGENT_PROVIDER_ID,
    setDebugAgentOpenRun,
} from './modules/debug-agent/index.js';
import {
    closeScheduledMessageDispatcher,
    initializeScheduledMessageDispatcher,
} from './modules/scheduled-messages/index.js';
import { startEnabledPluginServers, stopAllPlugins } from './modules/plugins/index.js';
import { configureWebPush } from './modules/notifications/index.js';
import { browserUseService } from './modules/browser-use/browser-use.service.js';
import { createQuayModule, quayService } from './modules/quay/index.js';
import { installCodexMcpGatewayWiring } from './codex-mcp-gateway-wiring.js';
import { getConnectableHost } from '../shared/networkHosts.js';
import {
    isVoiceSessionActive,
    readVoiceRealtimeRuntimeConfig,
    rulesFor,
} from './modules/voice-realtime/index.js';

import { createCockpitLiaisonWiring } from './cockpit-liaison-wiring.js';
import { createMcpControlDeps } from './mcp-control-deps.js';
import { createVoiceRealtimeSeamsWiring } from './voice-realtime-seams-wiring.js';
import { createVoiceRealtimeHandler } from './voice-realtime-handler-wiring.js';
import { createWebsocketComposition } from './websocket-wiring.js';
import { createSessionHostsComposition } from './session-hosts-wiring.js';
import { mountHttpRoutes } from './http-routes-wiring.js';
import { mountGatewayAndOAuth } from './mcp-gateway-oauth-wiring.js';
import { createProvidersModule } from './modules/providers/index.js';
import { createObservationComposition } from './modules/observation/index.js';
import { readServerBootstrap } from './shared/ports/server-bootstrap.port.js';
const bootstrap = readServerBootstrap(); // fail-closed: the entry must have evaluated ./load-env.js first

// --------------------------- composition-root port wiring ---------------------------
//
// The seams this task port-ified are installed HERE, by the process's single
// composition root. Each owner module also installs its own implementation while
// it evaluates, so a criterion that imports that module directly (or a barrel
// that never loads this file) still sees a working seam; the lines below are the
// explicit statement of which process-wide object backs which port. They run at
// module load, before any request or launch can read a port.
//
//   provider-registry  <- the concrete provider table (provider.registry.ts)
//   chat-run-registry  <- the process run registry (websocket chat-run-registry.service.ts)
//   session-broadcast  <- the websocket module's session upsert delta producer
//                         (keeps modules/providers out of the provider/websocket cycle)
//   connected-clients  <- the websocket module's live connection set
//   voice-rules        <- the voice-realtime in-process active-session set and rules table
//   voice-runtime-config <- the Live Voice settings-file reader. The PORT lives in `server/shared`
//                         so modules/voice never imports modules/voice-realtime (that edge closes
//                         the websocket/providers cycle AC-394 pins); the reader itself is invoked
//                         per call, so a settings-file edit reaches the next request.
//   voice-lexicon      <- the sessions service's history reader (keeps modules/voice out of the provider cycle)
//   projects-session-fetch <- the provider synchronizer + the websocket module's OPEN-connection broadcast
//                             (keeps modules/projects out of the provider/websocket cycle)
//   initiative-audit-ratio <- the server settings file's `initiative.auditRatio`
//                             (keeps modules/quay out of that same cycle; installed below, once
//                              the settings reading exists)
//
// Re-installing the same objects is idempotent; nothing here constructs a second
// registry. The install functions are imported with the rest of the shared
// imports at the top of this file; the calls stay here so the wiring is readable
// next to the composition root it belongs to.
installProviderRegistryPort(providerRegistry);
installChatRunRegistryPort(chatRunRegistry);
installSessionBroadcastPort({ broadcastSessionUpserted, broadcastSessionUpsertedBatch });
installConnectedClientsPort({ count: () => connectedClients.size });
installVoiceRulesPort({ isSessionActive: isVoiceSessionActive, rulesFor });
installVoiceRuntimeConfigReader(() => {
    const reading = readVoiceRealtimeRuntimeConfig();
    return { contextPack: reading.contextPack, source: reading.source, warnings: reading.warnings };
});
installVoiceLexiconPort({ fetchHistory: (sessionId, options) => sessionsService.fetchHistory(sessionId, options) });
installProjectsSessionFetchPort({
    synchronizeSessions: async () => {
        await sessionSynchronizerService.synchronizeSessions();
    },
    broadcast: (message) => {
        connectedClients.forEach((client) => {
            if (client.readyState === WS_OPEN_STATE) client.send(message);
        });
    },
});

const __dirname = getModuleDirectory(import.meta.url);
// The server source runs from /server, while the compiled output runs from /dist-server/server.
// Resolving the app root once keeps every repo-level lookup below aligned across both layouts.
const APP_ROOT = findApplicationRoot(__dirname);
const installMode = fs.existsSync(path.join(APP_ROOT, '.git')) ? 'git' : 'npm';
// Version of the code that is actually running, captured once at process startup. This intentionally
// does NOT re-read package.json per request: after an update replaces the files on disk, package.json
// reflects the NEW version while this long-lived process still runs the OLD code. The frontend bundle
// is rebuilt on update, so a mismatch against the frontend's build-time version means the server was
// updated but not restarted.
const RUNNING_VERSION = (() => {
    try {
        return JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version || null;
    } catch {
        return null;
    }
})();
// Which commit this process was built from, read once at startup for the same reason
// RUNNING_VERSION is: a deployment replaces dist-server on disk while this process keeps running
// the OLD code, so re-reading per request would report the NEW build's identity for a process
// still executing the old one. null means the instance was not built here (a tsx dev server) or
// was built before scripts/write-build-info.mjs existed. See scripts/check-deploy-freshness.mjs.
const BUILD_INFO = readBuildInfo(APP_ROOT);
const systemModule = createSystemModule({
    appRoot: APP_ROOT,
    installMode,
    isPlatform: IS_PLATFORM,
    // Captured once here, like BUILD_INFO: the deploy reading must compare against the build
    // this process is actually executing, not whatever is on disk by the time a request lands.
    runningBuildInfo: BUILD_INFO,
    // Resolved lazily because `SERVER_PORT` is computed further down the composition root; the
    // verifier only runs after `listen`, long after that.
    serverPort: () => SERVER_PORT,
    // The fleet handshake travels through this closure so `modules/system` keeps no edge into
    // `modules/quay`: the composition root is where the two meet.
    readFleetState: async () => (await quayService.getFleetSummary()).fleet.state,
});

// The ONE notice registry behind `GET /api/notices`, assembled HERE because `modules/notices` must
// not import `modules/system` (N8): the deploy provider is handed the system module's reading, and
// dismissals come from `modules/database`'s barrel — the registry itself never touches SQL.
const noticeRegistry = createNoticeRegistry({
    providers: [
        createDeployNoticeProvider({
            readReadiness: () => systemModule.readDeployReadiness(),
        }),
    ],
    dismissals: noticeDismissalsDb,
});
// The ONE process-local log window. It exists only in this process's memory (a
// restart starts fresh), and every line is redacted before it is stored. The tee
// is installed here, before the routes are mounted, so the lines the operator
// needs while recovering an incident are already in the window; the ring itself
// never prints, so there is no recursion. `installConsoleLogTee` is idempotent.
const logRing = createLogRing();
installConsoleLogTee(logRing);
console.log('SERVER_PORT from env:', bootstrap.serverPort);

const app = express();
const server = http.createServer(app);

// The generic SERVER-level settings file, read ONCE per process: the observation wall's block cap
// is a route-construction input (mounted below at module scope), and the resident-restore pass must
// reuse this reading rather than open the file again — one reading, one answer. Every knob is
// optional; a malformed one falls back to its shipped default and the reason is logged here.
const serverSettings = loadServerSettings();
for (const problem of serverSettings.problems) {
    console.warn(`${terminalTextStyles.info('[INFO]')} Server settings: ${problem}`);
}
// The cockpit's initiative spot-check ratio. A direct `modules/quay -> modules/settings` import
// would close the `quay -> settings -> mcp-gateway -> quay` loop (AC-394); the port keeps the ONE
// boot-time reading above as the only reader of the settings module, installed before the routes
// are mounted and read lazily on the first initiatives request.
installInitiativeAuditRatioPort({ readAuditRatio: () => serverSettings.initiative.auditRatio });
// The cockpit's feature switch, carried to modules/quay and modules/observation (both composed
// before this reading exists) without a `modules/quay -> modules/settings` import (AC-394).
// Fail-closed before this line: a route can never expose the cockpit by omission.
installCockpitEnabledPort({ readEnabled: () => serverSettings.cockpit.enabled });
// A resident Codex child is told about this server's `/mcp` gateway, when the settings file
// enables it. Resolved on the first host open: the provider singletons are built before this
// reading, and the address needs `SERVER_PORT` below.
installCodexMcpGatewayWiring({
    settings: serverSettings.codexMcpGateway,
    readServerPort: () => SERVER_PORT,
    gatewayPath: MCP_GATEWAY_PATH,
});
// The observation layer's `session.asking` / `session.answered` rows go to the host-level
// context-event stream. The observation producer is built at module load, before this line,
// so it reads the port at write time: an uninstalled port writes nothing. While the installed
// fleet schema is still v0 the writer refuses both kinds (`invalid-kind`) and the adapter only
// counts them — installing the v1 release makes them land with no further Cloudpit change.
installSessionAskEventWriterPort(
    createSessionAskEventWriter({
        record: (draft) => contextEvents.record(draft),
    }),
);
// The session-lifecycle rows: `session.run.ended` when a run's outcome is known (the chat run
// registry sees the complete frame) and `session.closed` when a RESIDENT host goes away or the
// session is deleted/archived. Those producers are module-scope singletons built before this
// line, so the port is read at write time; an uninstalled port writes nothing, and a fleet
// schema without these kinds refuses each append as `invalid-kind` inside the adapter.
installSessionRunEventWriterPort(
    createSessionRunEventWriter({
        record: (draft) => contextEvents.record(draft),
    }),
);
// A Codex resident session parked on an approval, or left by a failed/interrupted turn, is a
// "needs a person" fact: `session.blocked` with its paired resolution goes to the same stream.
installSessionBlockedEventWriterPort(
    createSessionBlockedEventWriter({
        record: (draft) => contextEvents.record(draft),
    }),
);
// Every accepted user message is reported here, so an outstanding ask's `session.answered` is
// stated at the answer rather than only at turn end; the listener is fire-and-forget.
installSessionUserTurnPort({
    onUserTurn: (event) => {
        void sessionDigestProducer.handleUserTurn(event);
    },
});

const SERVER_PORT = bootstrap.serverPort;
const HOST = bootstrap.host;
const DISPLAY_HOST = getConnectableHost(HOST);
const VITE_PORT = bootstrap.vitePort;
const LOCAL_SERVER_MARKER_PATH = path.join(os.homedir(), '.cloudpit', 'local-server.json');
// How long shutdown waits for session host processes to confirm they are gone.
// A host is a child process this server spawned, so leaving one behind outlives
// the server that could still talk to it; the grace period is short because a
// driver that has not answered by now is not going to, and `shutdown()` records
// whatever it had to close itself (see `ShutdownSummary.forced`).
const SESSION_HOST_SHUTDOWN_TIMEOUT_MS = 5_000;

// ------------------------------ composition root ------------------------------
//
// Everything above installed the shared ports and read the boot-time settings.
// What remains is DECLARATIVE: cross-module service wiring (the pieces that span
// modules and therefore cannot live in any one of them) is built once, and the
// module-owned mounts are an ORDERED TABLE of one-line registrations. A new
// module is its own file plus one entry in the table — not a new block here.

// Cross-module wiring, built once and handed to the modules that need it.
const core = createCockpitLiaisonWiring({ serverSettings, cockpitCardFeedbackPath: bootstrap.cockpitCardFeedbackPath });
// The ONE control service, named once so every consumer (socket, timer, gateway) uses it.
const chatControl = core.chatControl;
const mcpDeps = createMcpControlDeps({
    chatControl: chatControl,
    buildInfo: BUILD_INFO,
    runningVersion: RUNNING_VERSION,
});
const voiceSeams = createVoiceRealtimeSeamsWiring({
    chatControl: chatControl,
    mcp: {
        approvals: mcpDeps.mcpApprovalsDeps,
        readTools: mcpDeps.mcpReadToolDeps,
        runGet: mcpDeps.mcpRunGetDeps,
        sessionBackground: mcpDeps.mcpSessionBackgroundDeps,
        sessionSend: mcpDeps.mcpSessionSendDeps,
        visibleContext: mcpDeps.mcpUiVisibleContextDeps,
    },
});
const voiceHandler = createVoiceRealtimeHandler({ seams: voiceSeams });
const database = createDatabaseModule({ databasePath: bootstrap.databasePath });

// The ordered module table. Each entry is one module's whole boot contribution;
// the table runs after the global `/api` middleware below and before the gateway
// and static layer. `websocket` and `database` are the two modules whose boot
// contribution is not a route mount (a socket server, and the lifecycle init
// called from `startServer`), so only the route modules appear as mounts here.
const compositionTable = createCompositionTable([
    createWebsocketComposition({
        server,
        serverSettings,
        chatControl: chatControl,
        uiNavigations: mcpDeps.uiNavigations,
        cockpitHub: core.cockpitHub,
        voiceRealtime: voiceHandler.voiceRealtime, resolveSharedInstance: () => httpRoutes.sharedInstance,
    }),
    createSettingsModule({ app, authenticateToken, serverSettings }),
    createQuayModule({ app, authenticateToken }),
    createProvidersModule({ app, authenticateToken }),
    createObservationComposition({
        app,
        authenticateToken,
        deps: {
            wallLimit: serverSettings.observation.wallLimit,
            viewEvents: serverSettings.observation.viewEvents,
            publish: (userId, frame) => core.cockpitHub.broadcast(userId, frame),
        },
    }),
    createSessionHostsComposition({ app, authenticateToken }),
]);
// The unattended-run seam, wired here because it is the only place both halves
// are in scope.
//
// A resident process can open a turn of its own — a background task finishing
// with nothing queued behind it — and that turn needs a run so its frames are
// seq-numbered, buffered for replay and readable as history. Opening one means
// writing to the run registry, which belongs to the websocket module, which
// imports the providers module, which owns the host drivers: a seam injected
// from either side would close that cycle. `provider.registry.ts` states the
// gap rather than papering over it, so the wiring lives at the composition
// root — the same reason the session-hosts router's reader seams are resolved
// here. Without this, an unattended turn is still carried (its frames go to the
// last writer, as before the seam existed); it is simply not a run.
sessionHostManager.setUnattendedRunOpener((input) => chatRunRegistry.openUnattendedRun(input));

// The turn-run seam (SPEC §6, behind `RESIDENT_RUN_IS_TURN`), wired here for the
// same cycle-avoidance reason as the opener above and installed alongside it.
// It is the generalization: a resident turn's run is opened or adopted at the CLI
// `system/init`, by the ledger, and the driver is told the run's ID as well as
// its writer so a folded delivery's terminal frame ends the turn's run rather
// than the round's. Off the flag the driver never calls it, so nothing about the
// composition changes until the switch is turned on.
sessionHostManager.setTurnOpener((input) => chatRunRegistry.openTurn(input));

// The host listing's push wire. The manager owns the revision and announces
// every change to it; this is the one subscriber, and it turns each revision
// into a `hosts_changed` invalidation frame on the shared connection registry.
// It lives here for the same reason the opener above does: the manager is
// imported by the websocket module, so it cannot import the broadcast back — the
// composition root, where both are in scope, is the only place the edge can be
// drawn without a cycle. Consumers of the frame (the browser's session-hosts
// store) re-read `GET /api/session-hosts` rather than receiving a second copy of
// the listing.
sessionHostManager.onChange((rev) => broadcastHostsChanged(rev));

// The debug agent's half of the same seam, and deliberately the *same* route: a
// scenario's unattended turn opens a run by asking the session-host manager,
// which asks the opener installed just above. Nothing here knows what a run is —
// it hands over the four facts the manager's opener takes and returns the writer
// it answered with, so a debug turn is a run by exactly the path a real resident
// process's turn is.
//
// The provider id is cast for the reason ADR-003 decision 2 gives: the runtime
// id is deliberately not in `LLMProvider`, and the run record carries the union
// because every other caller's provider is in it. The cast is the seam's, not a
// claim that the union has a new member.
setDebugAgentOpenRun((input) =>
    sessionHostManager.openUnattendedRun({
        provider: DEBUG_AGENT_PROVIDER_ID as LLMProvider,
        appSessionId: input.appSessionId,
        // The provider-native id is the id the fixture transcript was indexed
        // under, and for an armed scenario it equals the app session id — the
        // rows carry the same value the session row does.
        providerSessionId: input.appSessionId,
        // A turn nobody asked for has no user to report to; the frames are
        // buffered for replay and readable as history whoever opens them.
        userId: null,
        // Nor is there a conversation title to carry: the session is already
        // named by the fixture, and a run that invented one would be reporting a
        // name no listing ever showed.
        sessionName: null,
    })?.writer ?? null,
);

// The activity-change tick: the run loop's Task and Schedule reducers change
// under frames, and a change has to advance the activity store's revision so a
// subscribed browser is pushed a whole-snapshot `activity.upsert`. The store
// belongs to the websocket module and the reducers to the providers module, so
// the tick is installed here, where both are in scope — the same one-way
// injection the run-opener seams above use, and the reason the providers module
// exposes a setter rather than importing the store back.
setActivityChangeNotifier((sessionId) => activityStore.recordChange(sessionId));

// The cross-module HTTP surface and the module table, in boot order. The
// `/api` guards and the feature routers whose collaborators span modules mount
// first; the module-owned routes follow, then the gateway/OAuth/static layer.
const httpRoutes = mountHttpRoutes({
    app,
    authenticateToken,
    serverSettings,
    systemModule,
    noticeRegistry,
    logRing,
    gitRoutes: core.gitRoutes,
    cockpitCards: core.cockpitCards,
    liaisonModule: core.liaisonModule,
    installMode,
    runningVersion: RUNNING_VERSION,
    buildInfo: BUILD_INFO,
    voice: voiceSeams,
});

compositionTable.run();

mountGatewayAndOAuth({
    app,
    authenticateToken,
    accessTokensService: httpRoutes.accessTokensService,
    oauthStore: httpRoutes.oauthStore,
    chatControl: chatControl,
    cockpitCards: core.cockpitCards,
    mcp: {
        approvals: mcpDeps.mcpApprovalsDeps,
        readTools: mcpDeps.mcpReadToolDeps,
        runGet: mcpDeps.mcpRunGetDeps,
        sessionBackground: mcpDeps.mcpSessionBackgroundDeps,
        sessionSend: mcpDeps.mcpSessionSendDeps,
        visibleContext: mcpDeps.mcpUiVisibleContextDeps,
    },
    sessionControlLedger: mcpDeps.sessionControlLedger,
    uiNavigationToolDeps: mcpDeps.uiNavigationToolDeps,
    APP_ROOT,
    VITE_PORT,
});
function getErrorCode(error: unknown): string | undefined {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
        return undefined;
    }
    return String(error.code);
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function writeLocalServerMarker() {
    const marker = {
        pid: process.pid,
        host: HOST,
        port: Number.parseInt(String(SERVER_PORT), 10),
        url: `http://${DISPLAY_HOST}:${SERVER_PORT}`,
        installMode,
        appRoot: APP_ROOT,
        updatedAt: new Date().toISOString(),
    };

    await fsPromises.mkdir(path.dirname(LOCAL_SERVER_MARKER_PATH), { recursive: true });
    await fsPromises.writeFile(LOCAL_SERVER_MARKER_PATH, JSON.stringify(marker, null, 2), 'utf8');
}

async function removeLocalServerMarker() {
    try {
        const raw = await fsPromises.readFile(LOCAL_SERVER_MARKER_PATH, 'utf8');
        const marker = JSON.parse(raw);
        if (marker.pid && marker.pid !== process.pid) return;
    } catch (error) {
        if (getErrorCode(error) === 'ENOENT') return;
    }

    try {
        await fsPromises.unlink(LOCAL_SERVER_MARKER_PATH);
    } catch (error) {
        if (getErrorCode(error) !== 'ENOENT') {
            console.warn('[WARN] Could not remove local server marker:', getErrorMessage(error));
        }
    }
}

// Initialize database and start server
async function startServer() {
    // Before the first `await`: Node's default uncaught-exception/unhandled-
    // rejection handling writes through the ASYNCHRONOUS stderr path and exits,
    // which truncates the last log line (`…for provider "claud`) and loses the
    // stack — the 2026-11-16 crashes left no diagnosable trace. The guard reports
    // the full stack with `writeSync(2, …)` and then exits 1 (fail-closed), so a
    // failure that reaches the top level is always recorded whole.
    installProcessCrashGuard();

    try {
        // Initialize authentication database
        await database.initialize();
        // ADR-008 §4: multi-user refuses to serve without a readable DB and an active Owner.
        enforceSharedInstanceOwnerPreflight();
        // AC-244: the audit-log retention sweep, one pass at startup then daily.
        // Started HERE — after the database is initialized — because the startup
        // pass immediately deletes from `mcp_audit_log`, so running before
        // `initializeDatabase()` would query a table the migration has not yet
        // created and crash the whole boot. Mounting the gateway (above) still
        // arms no timer and needs no database; only this startup point does.
        startMcpAuditRetention();
        // GOAL-073 production wiring: ONE process-wide engineering case index; a failing source is contained.
        startEngineeringCaseComposition({ knowledgeFacts: mcpDeps.mcpReadToolDeps.knowledgeFacts?.facts });
        // The ask ledger's boot-time pass. A restart can leave an ask that was stated before it
        // and answered while no turn-end ran; no later message may ever touch that session, so
        // nothing else would resolve it. Started after `initializeDatabase()` (the observation
        // store reads the same DB) and NOT awaited: the sweep is rate-limited internally and must
        // never sit on the boot path.
        void sessionAskSweeper.sweepOpenAsks().catch((error: unknown) => {
            console.warn(
                '[WARN] Session ask startup sweep failed:',
                error instanceof Error ? error.message : error,
            );
        });

        // Configure Web Push (VAPID keys)
        configureWebPush();

        // Check if running in production mode (dist folder exists)
        const distIndexPath = path.join(APP_ROOT, 'dist', 'index.html');
        const isProduction = fs.existsSync(distIndexPath);

        // Log Claude implementation mode
        console.log(`${terminalTextStyles.info('[INFO]')} Using Claude Agents SDK for Claude integration`);
        console.log('');

        if (isProduction) {
            console.log(`${terminalTextStyles.info('[INFO]')} To run in production mode, go to http://${DISPLAY_HOST}:${SERVER_PORT}`);
        }

        console.log(`${terminalTextStyles.info('[INFO]')} To run in development mode with hot-module replacement, go to http://${DISPLAY_HOST}:${VITE_PORT}`);

        // Claude sessions now run in their own systemd scopes (see
        // claude-session-scope.service.ts), which puts them outside this unit's cgroup: the
        // kernel can no longer reap them along with the server, but it also means nothing
        // collects them when the server is SIGKILLed and the shutdown path never runs. Clear
        // those orphans before this server starts adding scopes of its own; scopes whose owning
        // server is still alive are left untouched. The sweep is host-wide, so a throwaway server a
        // test, an e2e run or a soak boots turns it off (`CLAUDE_SESSION_SCOPE_SWEEP=off`) rather
        // than reap scopes it did not create.
        const sweptSessionScopes = resolveResidentScopeSweepEnabled()
            ? sweepOrphanClaudeSessionScopes()
            : [];
        if (sweptSessionScopes.length > 0) {
            console.log(`${terminalTextStyles.info('[INFO]')} Swept ${sweptSessionScopes.length} orphaned Claude session scope(s): ${sweptSessionScopes.join(', ')}`);
        }

        // The generic SERVER-level settings file was read ONCE at module load (see the
        // composition root above); only the restore pass is placed here. It runs after the
        // orphan sweep above, so the processes this file may enable launch after the sweep
        // rather than before it. On unless the file says `residentRestore.enabled: false`,
        // and scheduled rather than awaited so a slow provider cannot hold up `listen`.
        if (serverSettings.residentRestore.enabled) {
            restoreResidentSessionsAfterRestart(serverSettings.residentRestore);
        }

        server.listen(SERVER_PORT, HOST, async () => {
            const appInstallPath = APP_ROOT;
            await writeLocalServerMarker().catch((error) => {
                console.warn('[WARN] Could not write local server marker:', error.message);
            });

            // A deploy's second half: if a "build and restart" asked for a specific target
            // sha, this boot verifies that it is that build and that the key surfaces answer,
            // then records the verdict in the deploy state file the cockpit reads. No pending
            // state means a plain boot, and this does nothing.
            void systemModule.verifyPendingDeploy().catch((error) => {
                console.warn('[WARN] Deploy verification failed to run:', error instanceof Error ? error.message : error);
            });

            console.log('');
            console.log(terminalTextStyles.dim('═'.repeat(63)));
            console.log(`  ${terminalTextStyles.bright('Cloudpit Server - Ready')}`);
            console.log(terminalTextStyles.dim('═'.repeat(63)));
            console.log('');
            console.log(`${terminalTextStyles.info('[INFO]')} Server URL:  ${terminalTextStyles.bright('http://' + DISPLAY_HOST + ':' + SERVER_PORT)}`);
            console.log(`${terminalTextStyles.info('[INFO]')} Installed at: ${terminalTextStyles.dim(appInstallPath)}`);
            console.log(`${terminalTextStyles.tip('[TIP]')}  Run "cloudpit status" for full configuration details`);
            console.log('');

            // Start watching the projects folder for changes. The guarded entry is
            // load-bearing: this callback is `async`, and an unguarded rejection
            // from watcher/DB startup has no `.catch` to land in — Node's default
            // unhandled-rejection handler would exit 1 and take every resident
            // session scope down with it.
            await startSessionsWatcherSafely();
            // Sends anything that came due while the server was not running,
            // then keeps polling. Handed the same control service the WebSocket
            // gateway uses, so a scheduled turn is a run the UI can watch.
            initializeScheduledMessageDispatcher(chatControl);

            // Start server-side plugin processes for enabled plugins
            startEnabledPluginServers().catch(err => {
                console.error('[Plugins] Error during startup:', err.message);
            });
        });

        await closeSessionsWatcher();
        closeScheduledMessageDispatcher();
        // Clean up plugin processes on shutdown
        const shutdownRuntimeServices = async () => {
            // Hosts first, scopes second, and the order is load-bearing rather
            // than tidy.
            //
            // A host records the first reason it is given and ignores every
            // later one (`closeHost` returns early on a closed host), because the
            // reason is meant to name the *cause*. Stopping the scopes first
            // kills the session processes, so the driver sees its process end
            // and reports `exited` — a true statement about the process, but not
            // about who ended it, and by the time this function reaches the
            // shutdown call the record is closed and `server-shutdown` can no
            // longer be written. Closing the hosts first makes the server's own
            // decision the recorded cause, and that close *is* the graceful path:
            // for a resident host it ends the input queue, which is stdin EOF,
            // which is how the CLI is meant to leave.
            //
            // The scope stop below then does what it was written for — collecting
            // anything the EOF did not end — with the record already carrying the
            // reason that explains why it was asked to leave.
            try {
                const hosts = await sessionHostManager.shutdown({ timeoutMs: SESSION_HOST_SHUTDOWN_TIMEOUT_MS });
                if (hosts.closed.length > 0) {
                    const forced = hosts.forced.length > 0 ? `, ${hosts.forced.length} forced` : '';
                    console.log(`[Sessions] Closed ${hosts.closed.length} session host(s)${forced}`);
                }
                // One line per closed host, with the reason and the pid it had.
                // The host record lives in this process's memory and dies with
                // it, so a resident session's close reason is unrecoverable
                // after exit unless it is written down here — and it is the one
                // fact the next boot cannot reconstruct, because by then the
                // process is gone and the row only remembers the mode. Read
                // from the snapshot rather than from the shutdown summary: the
                // summary answers with ids, and the pid and reason are what a
                // reader needs to tie the line to a process.
                for (const host of sessionHostManager.snapshot()) {
                    if (!host.closeReason) continue;
                    console.log(`[Sessions] shutdown-close host=${host.hostId} provider=${host.provider} mode=${host.mode} pid=${host.pid ?? 'none'} closeReason=${host.closeReason}`);
                }
            } catch (err) {
                console.error('[Sessions] Error closing session hosts during shutdown:', getErrorMessage(err));
            }
            // Sessions are spawned into their own scopes, so they are no longer part of this
            // unit's cgroup and nothing else here would stop them. Stop this server's own
            // scopes before exiting; without this a stopped or restarted server leaves every
            // session it was hosting running, where the cgroup teardown used to collect them.
            try {
                const stoppedSessionScopes = stopClaudeSessionScopes();
                if (stoppedSessionScopes.length > 0) {
                    console.log(`[Sessions] Stopped ${stoppedSessionScopes.length} Claude session scope(s)`);
                }
            } catch (err) {
                console.error('[Sessions] Error stopping session scopes during shutdown:', getErrorMessage(err));
            }
            try {
                await browserUseService.stopAllSessions();
            } catch (err) {
                console.error('[Browser] Error stopping sessions during shutdown:', getErrorMessage(err));
            }
            try {
                await stopAllPlugins();
            } catch (err) {
                console.error('[Plugins] Error stopping plugins during shutdown:', getErrorMessage(err));
            }
            try {
                await removeLocalServerMarker();
            } catch (err) {
                console.error('[Local Server] Error removing server marker during shutdown:', getErrorMessage(err));
            }
            process.exit(0);
        };
        process.on('SIGTERM', () => void shutdownRuntimeServices());
        process.on('SIGINT', () => void shutdownRuntimeServices());
    } catch (error) {
        console.error('[ERROR] Failed to start server:', error);
        process.exit(1);
    }
}

/**
 * How long the restore pass waits before its first launch.
 *
 * Long enough for the listen callback and the ready banner to run first, so the
 * pass is provably off the boot path rather than merely `void`-ed; short enough
 * that a user who reloads right after a restart sees the sessions come back.
 */
const RESIDENT_RESTORE_STARTUP_DELAY_MS = 2_000;

/**
 * Schedules one resident-session restore pass and returns immediately.
 *
 * A restart drops every resident process the previous server held, and the
 * sessions stay dormant until the next `chat.send` lazily opens one — which
 * leaves cross-session peer addressing (`SendMessage` by `peerName`) pointing at
 * a session nobody is serving. This pass brings the most recently active resident
 * sessions back at boot. It is on by default — the server settings file's
 * `residentRestore.enabled: false` turns it off — and fire-and-forget: the sessions
 * module owns the policy (window, ceiling, budget, per-session isolation) and
 * this function supplies its configured window and ceiling plus the two seams
 * the module cannot reach — the session store's candidate reader and the
 * providers layer's on-demand launch. The timer is unref'd so a pass waiting to
 * fire can never be the thing that keeps a shutting-down process alive.
 */
function restoreResidentSessionsAfterRestart(policy: ResidentRestoreSettings): void {
    const service = createResidentRestoreService({
        listRestorableResidentSessions: ({ maxAgeMs, limit }) =>
            // The row is the pass's shape already; only `provider` widens from the
            // store's string to the union the launch seam takes.
            sessionsDb.listRestorableResidentSessions({ maxAgeMs, limit }).map((session) => ({
                ...session,
                provider: session.provider as LLMProvider,
            })),
        // A stored provider id the registry does not know mounts no driver, and
        // that is the same answer as a provider that mounts none: the session is
        // skipped rather than allowed to abort the pass.
        resolveHostDriver: (provider) => {
            try {
                return providerRegistry.resolveProvider(provider).hostDriver ?? null;
            } catch {
                return null;
            }
        },
        startResidentSession: (provider, sessionId) =>
            providerRuntimeService.startResidentSession(provider, sessionId),
        max: policy.max,
        maxAgeMs: policy.maxAgeMs,
        log: (message) => console.log(`${terminalTextStyles.info('[INFO]')} ${message}`),
    });

    const timer = setTimeout(() => {
        void service.restore().catch((error: unknown) => {
            console.warn(
                '[WARN] Resident session restore failed:',
                error instanceof Error ? error.message : error,
            );
        });
    }, RESIDENT_RESTORE_STARTUP_DELAY_MS);
    timer.unref();
}

// The composition root's entry: the stub dynamically imports this module, then calls `main()`.
export { startServer as main };
