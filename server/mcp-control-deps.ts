import path from 'path';

import { chatRunRegistry, activityStore, createUiNavigationService, uiClientRegistry, uiStateRequestService, listUiClients, BOOT_ID, type createChatControlService } from '@/modules/websocket/index.js';
import {
    lookupResidentDeliveryById,
    providerModelsService,
    providerRuntimeService,
    sessionConversationsSearchService,
    sessionsService,
    uiLastOpenedSessionService,
} from '@/modules/providers/index.js';
import { projectsDb, sessionDraftsDb, sessionsDb } from './modules/database/index.js';
import {
    getArchivedProjectsWithSessions,
    getProjectSessionsPage,
    getProjectsWithSessions,
} from './modules/projects/index.js';
import { quayService } from './modules/quay/index.js';
import { sessionHostManager } from './modules/session-hosts/index.js';
import { createSessionControlLedger, createSessionControlPeerDelivery } from './modules/context-events/index.js';
import {
    createCommandReceiptReadPort,
    createDurableCommandReceiptRepository,
    startProductionCommandReceiptRetention,
} from './modules/command-receipts/index.js';
import { resolveCommandReceiptRetentionMs } from './modules/settings/command-receipts.settings.js';
import {
    buildRunGet,
    createUiOpenSessionRateLimiter,
    resolveClientName,
} from './modules/mcp-gateway/index.js';
import type {
    McpApprovalsDeps,
    McpReadToolDeps,
    McpRunGetDeps,
    McpSessionBackgroundDeps,
    McpSessionSendDeps,
    McpUiVisibleContextDeps,
    UiNavigationToolDeps,
} from './modules/mcp-gateway/index.js';
import { readBuildInfo } from './modules/system/index.js';
import { createKnowledgeFactSource } from './knowledge-facts-wiring.js';

/**
 * The MCP control-plane dependency bags, moved out of `server/index.ts`.
 *
 * Both the voice control plane and the `/mcp` gateway answer from these SAME
 * process-wide services (one run registry, one activity store, one approval
 * table). They are built once here and handed to both callers, which is why
 * they live above the WebSocket server in boot order.
 */
export function createMcpControlDeps(input: {
    chatControl: ReturnType<typeof createChatControlService>;
    buildInfo: ReturnType<typeof readBuildInfo>;
    runningVersion: string | null;
}) {
    const {
        chatControl,
        buildInfo: BUILD_INFO,
        runningVersion: RUNNING_VERSION,
    } = input;
// gap-mcp-ui-open-session: the ONE navigation service for this process, built HERE rather than
// taken from the websocket module's default instance — because its `recordApplied` seam is the
// last-opened writer and that writer lives in this composition root. The pointer moves only when a
// BROWSER reports it APPLIED (the user pressed 跳转, or the device's policy auto-navigates); a
// declined, ignored or unanswered navigation never records one. The same instance is handed to the
// WebSocket gateway (which routes the `ui.navigate_ack` / `ui.navigate_result` frames into it), to
// the MCP `ui_open_session` tool (which writes through it) and to `ui_visible_context` (which reads
// its log back), so one instruction and its later verdict are looked up in the same table.
const uiNavigations = createUiNavigationService({
    listTargets: (deviceId) => uiClientRegistry.listUiClientTargets(deviceId),
    recordApplied: (sessionId, at) => uiLastOpenedSessionService.recordOpenedSession(sessionId, at),
});

// gap-mcp-ui-open-session: the per-token throttle for `ui_open_session`. Built
// ONCE here because the MCP server is constructed per request — a limiter owned
// by that construction would start empty on every call and throttle nothing.
const uiOpenSessionRateLimiter = createUiOpenSessionRateLimiter();

// gap-mcp-ui-open-session / gap-mcp-ui-focus-turn-show-diff-open-task: the deps bag every `ui_*`
// navigation tool answers from. ONE object, spread into all four tools below, so `ui_open_session`,
// `ui_focus_turn`, `ui_show_diff` and `ui_open_task` cannot drift into different device rosters,
// throttles or requester names. `listUiClients` is the same roster `ui_clients_list` publishes;
// `uiNavigations.navigate` is the same table the ack/result frames are routed into; `resolveClientName`
// is the gateway's ONE principal-name resolution (the one the write notifications name their caller
// with), so the confirmation bar tells the user WHO asked instead of blanking on a personal access token.
const uiNavigationToolDeps: UiNavigationToolDeps = {
    listUiClients,
    navigate: (request) => uiNavigations.navigate(request),
    rateLimiter: uiOpenSessionRateLimiter,
    resolveClientName,
};

// AC-549: the durable command facts for this process (one store). gap-command-receipt-retention-observability:
// the retention bound comes from the SERVER settings file; the ONE boot+interval sweep is deferred off boot.
const commandReceiptRetention = resolveCommandReceiptRetentionMs();
for (const problem of commandReceiptRetention.problems) {
    console.warn(`[WARN] Command receipt retention: ${problem}`);
}
const durableCommandReceipts = createDurableCommandReceiptRepository({ bootId: BOOT_ID, retentionMs: commandReceiptRetention.retentionMs });
const commandReceiptReads = createCommandReceiptReadPort(durableCommandReceipts);
startProductionCommandReceiptRetention({ source: durableCommandReceipts, retentionMs: commandReceiptRetention.retentionMs, startupDelayMs: 2_000 });

// The services `run_get` (AC-248) and `session_send`'s bounded wait (AC-249) answer from: the run
// registry, the activity store, the sessions history reader, a wall clock and a real sleeper. It
// carries `runs` explicitly because the voice executor takes the FULL deps; the gateway overlays the
// identical `chatRunRegistry`, so both callers read one registry. Defined here (above the WebSocket
// server) because the voice handler is constructed before the gateway mount. One object, two callers.
const mcpRunGetDeps: McpRunGetDeps = {
    runs: chatRunRegistry,
    activity: activityStore,
    sessions: sessionsService,
    // AC-386: the ledger's by-id delivery reading, so `run_get` can be addressed
    // by a `deliveryId` as well as a `runId` (SPEC §8.2). Reached through the
    // providers barrel because the driver cannot import the registry back.
    deliveries: { lookupById: lookupResidentDeliveryById },
    receipts: commandReceiptReads,
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    bootId: () => BOOT_ID,
};

// The MCP deps bags the VOICE control plane (GOAL-031 / AC-312) and the MCP gateway both need.
// They live here, above the WebSocket server, because the `/voice-realtime` handler below is
// constructed before the gateway mount, and because the whole point of AC-312 is that voice
// reaches the SAME services a direct MCP call does: one control plane, one registry, one approval
// table. Each bag is a named const rather than an inline literal so the two call sites cannot
// drift into two rosters of the same process-wide services.

// gap-mcp-ui-visible-context / gap-mcp-ui-open-session: the connected browsers, the round trip
// that asks them what they are showing, and the navigation table the ack/result frames route into.
const mcpUiVisibleContextDeps: McpUiVisibleContextDeps = {
    listUiClients,
    requestUiState: (options) => uiStateRequestService.requestUiState(options),
    listNavigations: (navigationId) => uiNavigations.listNavigations(navigationId),
};

// knowledge-peer-correlation-proof: ONE delivery ledger — `session_send` writes the accepted-send record, `knowledge_facts` checks it.
const sessionControlLedger = createSessionControlLedger({ bootId: BOOT_ID });
const sessionControlPeerDelivery = createSessionControlPeerDelivery({
    ledger: sessionControlLedger,
    deliveries: { lookupById: lookupResidentDeliveryById },
    receipts: commandReceiptReads,
    sessions: {
        getSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId),
        fetchHistory: (sessionId, options) => sessionsService.fetchHistory(sessionId, options),
    },
});

// The read tools' deps (AC-248 and siblings): every reader `registerMcpReadTools` installs is
// rebuilt from these. The voice executor exposes the same six tools to the model, so it is handed
// the same bag rather than a second one — which is why `projects` and `runs` are stated here rather
// than left to `createMcpGatewayModule`'s fill: the executor takes the full deps, and the gateway
// overlays these two with the identical values.
const mcpReadToolDeps: McpReadToolDeps = {
    // gap-mcp-session-get-past-recents-page-and-small-envelope-defects: the
    // gateway projects a session read by id through `toSessionRow`; it needs the
    // project id for that one field, and it takes it from the SAME lookup
    // `sessionsService.listRecentSessions` uses.
    projects: {
        getProjectsWithSessions,
        getArchivedProjectsWithSessions,
        getProjectSessionsPage,
        getProjectIdByPath: (projectPath: string) => projectsDb.getProjectPath(projectPath)?.project_id ?? null,
    },
    runs: chatRunRegistry,
    // The session service plus a direct by-id lookup, so `session_get` (and
    // `ui_last_opened_session`) resolves a session older than the recents page
    // instead of scanning the one page the listing reads. The by-id read is a
    // per-call lookup with no `this` in the service, so spreading is safe.
    sessions: {
        ...sessionsService,
        readSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId),
    },
    hosts: sessionHostManager,
    activity: activityStore,
    quay: {
        hasQuayConfig: (projectId: string) => quayService.getQuayStatus(projectId)?.hasQuayConfig ?? false,
        readCached: (projectId: string) => quayService.getCachedSnapshot(projectId),
        refresh: (projectId: string) => quayService.getQuaySnapshot(projectId, { forceRefresh: true }),
    },
    runGet: mcpRunGetDeps,
    // gap-mcp-ui-last-opened-session: the browser's last-opened pointer.
    // READ-ONLY here on purpose — the providers module's session-read
    // routes are the only writers, so an MCP token can never move it.
    uiLastOpened: { read: () => uiLastOpenedSessionService.readLastOpened() },
    uiVisibleContext: mcpUiVisibleContextDeps,
    // gap-mcp-ui-clients-list: the discovery half of the same pair. It binds the
    // SAME two process-wide services `uiVisibleContext` binds above.
    uiClientsList: {
        listUiClients,
        requestUiState: (options) => uiStateRequestService.requestUiState(options),
    },
    // gap-mcp-session-search: the conversation-search engine, bound to the SAME
    // service the session-search route calls.
    sessionSearch: {
        search: (input) => sessionConversationsSearchService.search(input),
        now: () => Date.now(),
    },
    // gap-mcp-draft-get-set-submit: the composer-draft store, bound to the SAME
    // `session_drafts` repository the browser's `/api/user/drafts` routes write
    // through (the user module's `drafts` service).
    draft: { drafts: sessionDraftsDb },
    // gap-mcp-pending-interaction-visibility-and-idempotent-answer:
    // `session_get` / `sessions_list` read a session's pending interaction from
    // the SAME pending set `approvals_list` reports — the runtime service's own
    // lookup, flattened across providers exactly as the control service's
    // `pendingApprovals` does — so the two tools can never disagree about which
    // request is waiting.
    approvals: {
        pendingForSession: (sessionId: string) =>
            providerRuntimeService.getPendingApprovalsForSession(sessionId) as Array<{
                requestId: string;
                sessionId: string;
                toolName: string;
                input: unknown;
                receivedAt: Date;
            }>,
    },
    // gap-mcp-changes-on-demand-event-stream (AC-335): the on-demand change
    // stream. Every source is the SAME reader a sibling read tool already uses —
    // `sessionsDb.getSessionsUpdatedSinceKeyset` (the watcher's own table, read as
    // an ascending `(updatedAt, sessionId)` keyset page with the project filter in
    // the SQL, so a truncated page never loses the rows past the LIMIT — AC-347),
    // the run registry, the runtime's pending approvals, and the Quay CACHE. This
    // bag deliberately binds `quayService.getCachedSnapshot` and NOT
    // `getQuaySnapshot`: a cold cache is reported to the caller as a gap, and an
    // MCP read must never spawn the CLI to fill it (the tool's deps have no
    // `refresh` member at all, so it could not even if it tried).
    changes: {
        sessions: {
            listChangedSince: (
                after: { atMs: number; sessionId: string | null },
                projectIds: string[] | null,
                limit: number,
                dshOwnerUserId?: number,
            ) => {
                const projectPaths =
                    projectIds === null
                        ? null
                        : projectIds
                              .map((projectId) => projectsDb.getProjectPathById(projectId))
                              .filter((projectPath): projectPath is string => projectPath !== null);
                const { rows, hasMore } = sessionsDb.getSessionsUpdatedSinceKeyset(
                    { atIso: new Date(after.atMs).toISOString(), sessionId: after.sessionId },
                    projectPaths,
                    limit,
                    dshOwnerUserId,
                );
                return {
                    hasMore,
                    rows: rows.map((row) => ({
                        sessionId: row.session_id,
                        projectId: row.project_path
                            ? projectsDb.getProjectPath(row.project_path)?.project_id ?? null
                            : null,
                        title: row.custom_name ?? row.session_id,
                        updatedAtMs: Date.parse(row.updated_at),
                    })),
                };
            },
            projectForSession: (sessionId: string) => {
                const row = sessionsDb.getSessionById(sessionId);
                return row?.project_path
                    ? projectsDb.getProjectPath(row.project_path)?.project_id ?? null
                    : null;
            },
        },
        runs: { listRecentRuns: () => chatRunRegistry.listRecentRuns() },
        // Flattened across the runs in flight, exactly as the control service's
        // `pendingApprovals` fallback does: the runtime lookup is per-session, so
        // the session ids come from the registry and the approvals from the
        // runtime that issued them.
        approvals: {
            listPending: () =>
                chatRunRegistry.listRunningRuns().flatMap((run) =>
                    (
                        providerRuntimeService.getPendingApprovalsForSession(run.sessionId) as Array<{
                            requestId: string;
                            sessionId: string;
                            toolName: string;
                            receivedAt: Date;
                        }>
                    ).map((approval) => ({
                        requestId: approval.requestId,
                        sessionId: approval.sessionId,
                        toolName: approval.toolName,
                        receivedAtMs: approval.receivedAt.getTime(),
                    })),
                ),
        },
        // The `changes` Quay source (AC-348): the project's FULL-coverage task
        // status index, read without loading, plus the non-blocking request that
        // refreshes it in the background. Deliberately NOT `getCachedSnapshot`
        // with its `tasks.recent`: that page is ten rows, so a transition past the
        // tenth was invisible while the reading still said `complete`.
        quay: {
            hasQuayConfig: (projectId: string) => quayService.getQuayStatus(projectId)?.hasQuayConfig ?? false,
            readTaskIndex: (projectId: string) => quayService.readTaskIndex(projectId),
            requestTaskIndexLoad: (projectId: string) => quayService.requestTaskIndexLoad(projectId),
        },
        projects: {
            list: () =>
                projectsDb.getProjectPaths().map((project) => ({
                    id: project.project_id,
                    title: project.custom_project_name ?? path.basename(project.project_path),
                })),
        },
        now: () => Date.now(),
        bootId: () => BOOT_ID,
    },
    // knowledge-application-fact-contract: the fact source behind
    // `knowledge_facts`, over the SAME process services its sibling tools use.
    knowledgeFacts: {
        facts: createKnowledgeFactSource({
            sessions: {
                getSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId),
                getAllSessions: () => sessionsDb.getAllSessions(),
                fetchHistory: (sessionId, options) => sessionsService.fetchHistory(sessionId, options),
            },
            hosts: sessionHostManager,
            runs: chatRunRegistry,
            projects: {
                getProjectIdByPath: (projectPath: string) =>
                    projectsDb.getProjectPath(projectPath)?.project_id ?? null,
            },
            buildId: BUILD_INFO.gitSha ?? RUNNING_VERSION ?? 'unbuilt',
            gitSha: BUILD_INFO.gitSha,
            builtAt: BUILD_INFO.builtAt,
            serverVersion: RUNNING_VERSION,
            bootId: BOOT_ID,
            now: () => Date.now(),
            sessionControl: sessionControlPeerDelivery,
        }),
    },
    now: () => Date.now(),
};

// AC-273's `session_background` deps: the session reader, the host snapshot and one control service.
const mcpSessionBackgroundDeps: McpSessionBackgroundDeps = {
    sessions: { getSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId) },
    hosts: sessionHostManager,
    control: chatControl,
};

// AC-274's `approvals_list` / `approval_answer` deps: one control service over a real clock.
const mcpApprovalsDeps: McpApprovalsDeps = {
    control: chatControl,
    now: () => Date.now(),
};

// AC-249's `session_send` deps, shared by the gateway's write tools and the
// voice executor, so an MCP call and a spoken instruction use one send path.
const mcpSessionSendDeps: McpSessionSendDeps = {
    control: chatControl,
    // AC-337: the WHOLE registry — a `{ getRun }` projection would silently drop
    // the delivery-correlation stamp on the real service while fixtures stayed green.
    runs: chatRunRegistry,
    // knowledge-peer-correlation-proof: the shared accepted-send ledger.
    deliveries: sessionControlLedger,
    runGet: { deps: mcpRunGetDeps, build: buildRunGet },
    selection: {
        sessions: { getSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId) },
        models: {
            resolveSessionModel: (provider, options) => providerModelsService.resolveSessionModel(provider, options),
        },
    },
};
    return {
        uiNavigations,
        uiOpenSessionRateLimiter,
        uiNavigationToolDeps,
        mcpRunGetDeps,
        mcpUiVisibleContextDeps,
        sessionControlLedger,
        sessionControlPeerDelivery,
        mcpReadToolDeps,
        mcpSessionBackgroundDeps,
        mcpApprovalsDeps,
        mcpSessionSendDeps,
    };
}
