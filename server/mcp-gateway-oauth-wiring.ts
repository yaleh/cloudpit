import path from 'path';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';

import { AppError } from '@/shared/utils.js';
import type { LLMProvider, ProviderRuntimeWriter } from '@/shared/types.js';
import { getConnectableHost } from '../shared/networkHosts.js';
import { OAUTH_CONSENT_SPA_PATH } from '../shared/oauthConsent.js';
import { chatRunRegistry } from './modules/websocket/index.js';
import { createSessionControlLedger } from './modules/context-events/index.js';
import {
    providerCapabilitiesService,
    providerModelsService,
    providerRegistry,
    providerRuntimeService,
    sessionsService,
} from './modules/providers/index.js';
import { sessionHostManager } from './modules/session-hosts/index.js';
import { oauthClientsDb, projectsDb, sessionDraftsDb, sessionsDb } from './modules/database/index.js';
import { createProject, findProjectByPath } from './modules/projects/index.js';
import { credentialVerifier, authenticateToken } from './modules/auth/index.js';
import {
    DEBUG_AGENT_CONTROL_PLANE_PATH,
    DEBUG_AGENT_PROVIDER_ID,
    getDebugAgentGateReason,
    mountDebugAgentControlPlane,
    registerDebugAgentControlPlaneRoutes,
} from './modules/debug-agent/index.js';
import {
    MCP_GATEWAY_PATH,
    buildSessionCreateDeps,
    buildSessionInterruptDeps,
    createMcpGatewayModule,
    createMcpWriteNotification,
    createSessionHostControl,
    mountMcpGateway,
    mountOAuthMetadata,
    readMcpDcrMode,
    readOAuthMetadataGate,
    type McpApprovalsDeps,
    type McpOauthSeam,
    type McpReadToolDeps,
    type McpSessionBackgroundDeps,
    type McpSessionSendDeps,
    type UiNavigationToolDeps,
} from './modules/mcp-gateway/index.js';
import {
    createAccessTokensService,
    createOAuthConsentDocumentHeadersMiddleware,
    createOAuthProvider,
    createOAuthRequestLogger,
    createOAuthStore,
    mountOAuthRegister,
    mountOAuthServer,
    readMcpAllowedRedirectHosts,
    type OAuthProvider,
} from './modules/oauth/index.js';
import { createStaticAssetsMiddleware } from './modules/static-assets/index.js';
import { createCockpitCardsModule } from './modules/cockpit/index.js';
import type { createChatControlService } from './modules/websocket/index.js';

/**
 * The debug-agent control plane, the `/mcp` gateway, the OAuth discovery /
 * registration / authorization surfaces, the static layer and the process
 * error handler, moved out of `server/index.ts`.
 *
 * Every one of these mounts must sit after the API routes and before the SPA
 * catch-all, so they keep their order in this one composition step. It consumes
 * the deps bags the root built once, so the gateway, the voice control plane and
 * the HTTP routes reach the same run registry, approval table and control plane.
 */
export function mountGatewayAndOAuth(input: {
    app: Express;
    authenticateToken: RequestHandler;
    accessTokensService: ReturnType<typeof createAccessTokensService>;
    oauthStore: ReturnType<typeof createOAuthStore>;
    chatControl: ReturnType<typeof createChatControlService>;
    cockpitCards: ReturnType<typeof createCockpitCardsModule>;
    mcp: {
        approvals: McpApprovalsDeps;
        readTools: McpReadToolDeps;
        sessionBackground: McpSessionBackgroundDeps;
        sessionSend: McpSessionSendDeps;
        visibleContext: unknown;
        runGet: unknown;
    };
    sessionControlLedger: ReturnType<typeof createSessionControlLedger>;
    uiNavigationToolDeps: UiNavigationToolDeps;
    APP_ROOT: string;
    VITE_PORT: string | number;
}) {
    const {
        app,
        authenticateToken,
        accessTokensService,
        oauthStore,
        chatControl,
        cockpitCards,
        APP_ROOT,
        VITE_PORT,
    } = input;
    const {
        approvals: mcpApprovalsDeps,
        readTools: mcpReadToolDeps,
        sessionBackground: mcpSessionBackgroundDeps,
        sessionSend: mcpSessionSendDeps,
    } = input.mcp;
    const { sessionControlLedger, uiNavigationToolDeps } = input;
/**
 * A writer that hands every frame to both sinks.
 *
 * The control plane's per-run dispatch has two readers of the same walk: the
 * clock's own writer, whose collected frames are what its answer reports, and the
 * run's writer, which is what makes the turn a run and whose terminal frame ends
 * it. A writer cannot be two things, so it is two things here rather than one of
 * the two silently losing the frames.
 */
const teeWriter = (
    first: ProviderRuntimeWriter,
    second: ProviderRuntimeWriter,
): ProviderRuntimeWriter => ({
    send(data: unknown): void {
        first.send(data);
        second.send(data);
    },
    setSessionId(sessionId: string): void {
        first.setSessionId?.(sessionId);
        second.setSessionId?.(sessionId);
    },
});

// The debug agent's dev-only control plane (ADR-003 decision 3, face 3). The
// gate decides *at mount time*: while it is closed nothing is attached at this
// path, so there is no layer for a request to reach — a handler answering "403"
// would still be a layer, and would still be reachable by every logged-in user.
// With nothing attached the path falls through to the SPA catch-all below and
// answers `200 text/html`, which is why the face's criterion is not a status
// code (see `debug-agent.gate.ts` for the reading behind that).
if (mountDebugAgentControlPlane(app, authenticateToken)) {
    // The endpoints are registered in the SAME branch that attached them, so a
    // closed gate registers nothing as well as mounting nothing. The seams are
    // built here — and resolved lazily, inside a request — because this is the
    // only module that imports both sides of the cycle the debug agent's routes
    // module would otherwise close (see `debug-agent.routes.ts`).
    registerDebugAgentControlPlaneRoutes({
        driveScenario: ({ sessionId, cwd, projectPath, writer }) => {
            const provider = providerRegistry.resolveProvider(DEBUG_AGENT_PROVIDER_ID);

            // A turn the clock dispatches for a `per-run` session is a run, by the
            // same route a real per-run chat turn is: the transport that dispatches
            // the turn opens it (`chat-websocket.service.ts` calls
            // `chatRunRegistry.startRun` and then `runtime.run` with the run's own
            // writer). The control plane stands in for that transport, so without
            // this the turn exists only as a host lease — visible to the host
            // listing, and to nothing that answers "who is being worked on right
            // now" from the run registry. Every reader the dock consolidation left
            // asks the registry that question: the activity dock, the sidebar's
            // Running view and its badge.
            //
            // Only for `per-run`. A resident session's turn opens its own run from
            // inside the walk — the `unattended-turn` step reaches the same opener
            // through the host layer — and opening one here would take that step's
            // run away from it.
            const lifecycleMode = sessionsDb.getSessionLifecycleMode(sessionId);
            const run = lifecycleMode === 'resident'
                ? null
                : chatRunRegistry.openUnattendedRun({
                    provider: DEBUG_AGENT_PROVIDER_ID as LLMProvider,
                    appSessionId: sessionId,
                    // For an armed scenario the fixture rows carry the app session
                    // id as their own, so the provider-native id is the app id —
                    // passed rather than left null so the run's id mapping is
                    // written exactly as a real turn's would be.
                    providerSessionId: sessionId,
                    // A turn nobody's socket asked for has no user to report to and
                    // no conversation title to carry: the session is already named
                    // by the fixture.
                    userId: null,
                    sessionName: null,
                });

            return providerRuntimeService.run(
                provider.id,
                'debug agent control plane',
                { sessionId, cwd, projectPath },
                run ? teeWriter(writer, run.writer) : writer,
            );
        },
        resolveProvider: () => providerRegistry.resolveProvider(DEBUG_AGENT_PROVIDER_ID),
        // Read off the run registry rather than off the host layer: "a run was
        // opened" is the registry's fact, and the debug agent's unattended turn
        // opens one through the very seam above. A session with no run answers
        // null, which is what the control plane already has to handle.
        readRunSource: (sessionId) => chatRunRegistry.getRun(sessionId)?.source ?? null,
        // The one write this face makes outside the transcript: a scenario's
        // seed names the lifetime its session is stored under, and the row is
        // only there once the arming step has indexed it — which is why this is
        // called from inside `armDebugAgentScenario` rather than before it.
        // Written straight through the repository rather than through
        // `switchSessionLifecycleMode`, because that service refuses a mode the
        // session's provider has not declared and this provider is deliberately
        // not in `LLMProvider`: the declaration it would be checked against is
        // the driver's own (`lifecycleModes`), which is what makes the seeded
        // mode honourable rather than aspirational.
        setSessionLifecycleMode: ({ appSessionId, mode }) => {
            sessionsDb.setSessionLifecycleMode(appSessionId, mode);
        },
    });
    console.log(
        `[DEBUG-AGENT] control plane mounted at ${DEBUG_AGENT_CONTROL_PLANE_PATH} (${getDebugAgentGateReason()})`,
    );
}

// The MCP gateway (AC-240): one stateless Streamable HTTP endpoint at `/mcp`,
// mounted BEFORE the static layer. Order is load-bearing — behind the SPA
// catch-all below, `/mcp` would answer `200 text/html` and no MCP client would
// reach the transport. The gate decides at mount time; while `MCP_ENABLED` is
// off nothing is attached here and the path stays absent.
//
// AC-241/AC-263 replace the fail-closed default `authorize` with real token auth:
// the mount builds the middleware over the SAME `accessTokensService` the
// token-info route uses, so `/mcp` admits valid `ccp_` tokens and invalid ones
// share the token-info 401 body. Once the OAuth switch is on, the same
// middleware also admits valid `cca_` OAuth access tokens whose audience is this
// gateway and answers a discovery challenge otherwise.
//
// The OAuth verification seam is built ONLY when OAuth is on, from the SAME
// validated base URL the discovery documents advertise (read through AC-262's
// gate, so an invalid `PUBLIC_BASE_URL` still aborts startup). While it is off no
// provider is constructed and `/mcp` stays PAT-only, guarded by the loopback
// check (AC-242).
//
// AC-245 supplies `readTools`: the process singletons every stage-3 read tool
// answers from (projects, providers' sessions, session hosts, the chat run
// registry) plus the wall clock. They are injected rather than imported so the
// gateway module owns no database handle and a criterion can drive the same
// tools over its own fixture.
//
// AC-247 adds `activity` (the process activity store, the one source of a
// session's turn phase) and `quay`: an `McpQuayRunner` adapter over the quay
// service. `readCached` binds to `quayService.getCachedSnapshot` (cache-only, no
// subprocess) and `hasQuayConfig` to its Tier-1 path check, so `overview` over N
// projects spawns zero quay CLI processes; `refresh` — the one load-on-demand
// verb, reachable only from `quay_snapshot({ refresh: true })` — binds to
// `getQuaySnapshot(projectId, { forceRefresh: true })`.
//
// AC-248 adds `runGet`: the services `run_get` answers from — the same run
// registry and activity store, the providers' sessions history reader, and the
// wall clock plus a real sleeper for the bounded wait. `bootId` binds to the
// process `BOOT_ID`, the same identity the activity snapshots and every run this
// registry opens carry, so `run_get` can report "服务已重启" when a run belongs to
// a previous process boot.
// One secret-free log line per request to the OAuth and MCP surfaces, including
// the SPA consent API under `/api/oauth/authorize` (whose `state`/`code`/
// `code_challenge` values the logger redacts). Mounted before any of them so the
// lines also cover requests an inner router refuses. Without it a client that
// registered but never exchanged its code is indistinguishable from one whose
// request never arrived.
app.use(
    [
        '/oauth',
        '/api/oauth/authorize',
        '/mcp',
        '/.well-known/oauth-authorization-server',
        '/.well-known/oauth-protected-resource',
    ],
    createOAuthRequestLogger(),
);
const oauthMetadataGate = readOAuthMetadataGate();
// ONE provider instance backs BOTH `/mcp`'s token verification (below) and the
// authorization-server HTTP surface (AC-268, mounted after the metadata). A
// second provider would be a second, independently-wrong view of the same store.
const oauthProvider: OAuthProvider | undefined = oauthMetadataGate.enabled
    ? createOAuthProvider({ store: oauthStore, publicBaseUrl: oauthMetadataGate.baseUrl })
    : undefined;
const mcpOauth: McpOauthSeam | undefined =
    oauthProvider === undefined || !oauthMetadataGate.enabled
        ? undefined
        : {
            publicBaseUrl: oauthMetadataGate.baseUrl,
            verifyAccessToken: (token: string, options: { resource: string }) =>
                oauthProvider.verifyAccessToken(token, options),
        };

// The gateway's composition entry (AC-253). `mountMcpGateway` keeps its name and
// semantics (AC-240's criterion scans for that call), and `createMcpGatewayModule`
// is the assembly: it takes the ONE `chatControl` instance built above — the same
// identifier `createWebSocketServer` and `initializeScheduledMessageDispatcher`
// receive — and fills the projects readers and run registry from the owning
// modules' barrels, so the composition root cannot hand the gateway a second
// control plane.
const mcpGateway = mountMcpGateway(
    app,
    createMcpGatewayModule({
        tokens: accessTokensService,
        oauth: mcpOauth,
        control: chatControl,
        // AC-246's target gate, WIRED in production here
        // (gap-mcp-resolve-deps-production-wiring). Supplying `resolveDeps` turns
        // the gateway's resolution gate on for every tool the mount registers, so
        // a `project` / `session` argument may name its target: an exact id still
        // wins verbatim, a unique title substring resolves, and an ambiguous or
        // unknown reference is refused with the candidate list instead of being
        // acted on. Before this it was never supplied, so `resolveInputTargets`
        // short-circuited to the raw handler and `sessions_list({ project: "…" })`
        // / `quay_snapshot({ project: "…" })` passed a name straight into the
        // strict id lookup, which answered `PROJECT_NOT_FOUND`.
        //
        // Both lists carry ACTIVE entries only, read synchronously so the gate is
        // one indexed SELECT per call. `getProjectPaths()` is the non-archived
        // project listing; `getAllSessions()` is EVERY stored non-archived session
        // (not a recents page), so a valid session id that sits past the first
        // page is still resolved by its exact id rather than refused. The project
        // TITLE is the same string `projects_list` reports as `name`: the row's
        // custom display name, else the directory basename. Each project also
        // carries its stored directory PATH (AC-333), so a caller holding the path
        // resolves by the path layer even when the title alone would be ambiguous;
        // sessions carry none — they have no path to address.
        resolveDeps: {
            listProjects: () =>
                projectsDb.getProjectPaths().map((row) => ({
                    id: row.project_id,
                    title: row.custom_project_name?.trim() || path.basename(row.project_path),
                    path: row.project_path,
                })),
            listSessions: () =>
                sessionsDb.getAllSessions().map((row) => ({
                    id: row.session_id,
                    title: row.custom_name?.trim() || row.session_id,
                })),
        },
        // The read tools' deps — one named bag built above, shared with the
        // voice control plane so both reach the same process-wide services.
        // Every key develop's inline literal carried is in that bag.
        readTools: mcpReadToolDeps,
        // The stage-4 write tools (AC-249). The control service is handed in at
        // the top level (`control: chatControl`) so it is visibly the same
        // instance the WebSocket gateway and the scheduled-message timer share;
        // `runGet` reuses AC-248's deps so a `waitSeconds` send and a `run_get`
        // wait move through one clock.
        writeTools: {
            // AC-249/AC-272's send deps, shared with the voice control plane so a
            // spoken instruction and an MCP call open their runs through one path.
            runGet: mcpSessionSendDeps.runGet,
            // gap-mcp-session-send-reports-pending-interaction-it-queued-behind:
            // a `queued: true` `session_send` names the pending request it was
            // queued behind, read from the SAME pending set the read tools report
            // (the runtime service's own lookup, flattened across providers
            // exactly as `readTools.approvals` above does) and projected through
            // the SAME `toPendingInteraction` — so all three tools name one
            // request at one instant. `now` is the process clock the `waitedMs`
            // projection reads.
            approvals: {
                pendingForSession: (sessionId: string) =>
                    providerRuntimeService.getPendingApprovalsForSession(sessionId) as Array<{
                        requestId: string;
                        sessionId: string;
                        toolName: string;
                        input: unknown;
                        receivedAt: Date;
                    }>,
                now: () => Date.now(),
            },
            // AC-272: an options-less `session_send` reads the session's recorded
            // model/effort/permissionMode and puts them on the run, so a
            // `session_reconfigure` (or an ordinary UI send) is what the next run
            // actually carries.
            selection: mcpSessionSendDeps.selection,
            // knowledge-peer-correlation-proof: the same shared send ledger.
            deliveries: sessionControlLedger,
            // AC-278: the three optional session-write deps AC-249's
            // `registerMcpWriteTools` refuses to install without, so that
            // `session_create` / `session_interrupt` / `session_start` /
            // `session_close` answer their real handlers instead of the AC-249
            // placeholder. Each is assembled through the SAME exported
            // constructor the AC-278 criterion drives — `buildSessionCreateDeps`
            // / `buildSessionInterruptDeps` project the process singletons here
            // (the active project repository, the real `sessionsService`, the
            // one shared `chatControl`), and `createSessionHostControl` (AC-251)
            // is handed the identical four session-hosts seams the router above
            // is built with, so the MCP tools and the HTTP route cannot drift
            // onto two different host services.
            sessionCreate: buildSessionCreateDeps({
                projects: projectsDb,
                sessions: sessionsService,
                control: chatControl,
                // The same capability matrix and session-row writer AC-272's
                // `session_reconfigure` is wired with, so a `session_create` that
                // names a `permissionMode` checks it against the ONE matrix and
                // records it on the row through the ONE writer.
                capabilities: providerCapabilitiesService,
                models: providerModelsService,
            }),
            sessionInterrupt: buildSessionInterruptDeps({ control: chatControl }),
            sessionHostControl: createSessionHostControl({
                sessionHostManager,
                readSession: (sessionId: string) => sessionsService.readSessionLifecycle(sessionId),
                resolveHostDriver: (provider) => providerRegistry.resolveProvider(provider).hostDriver ?? null,
                startResidentSession: (provider, sessionId) =>
                    providerRuntimeService.startResidentSession(provider, sessionId),
            }),
            // gap-mcp-ui-open-session: `ui_open_session` — the first tool that
            // changes what the user's screen shows. Bound to the process-wide
            // navigation service built above (so its record and the frames routed
            // into it are the same table) and to the process-wide per-token
            // throttle, which must outlive a request because the MCP server is
            // built per request. `resolveClientName` is the gateway's ONE
            // principal-name resolution (the same one the write notifications
            // name their caller with), so the confirmation bar tells the user
            // WHO asked instead of showing a blank for a personal access token.
            //
            // gap-mcp-ui-focus-turn-show-diff-open-task: the three sibling
            // navigation tools share that SAME bag — one roster, one navigation
            // table, one throttle (so a token's screen control is budgeted as a
            // whole) and one requester resolution.
            uiOpenSession: uiNavigationToolDeps,
            uiFocusTurn: uiNavigationToolDeps,
            uiShowDiff: uiNavigationToolDeps,
            uiOpenTask: uiNavigationToolDeps,
            // gap-mcp-draft-get-set-submit: the write halves of the composer-draft
            // pair over the process-wide draft store. `draft_submit` is handed the
            // SAME `control` / `runs` seams `session_send` uses (the gateway fills
            // both from this bag), so an MCP-submitted draft opens its run through
            // one send path.
            draft: { drafts: sessionDraftsDb },
            // gap-mcp-session-steer-tool: `session_steer` over the SAME three
            // seams the tools above already read — the session row's provider
            // (`session_reconfigure`'s reader), the provider registry's host-driver
            // lookup (`session_start`/`session_close`'s resolver, so a provider
            // that grows a steer verb is reachable here without an edit) and the
            // session-hosts manager's live-host read (`session_background`'s
            // seam). The tool delegates to that driver's own `steer`; it opens no
            // second send path.
            sessionSteer: {
                sessions: { getSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId) },
                resolveHostDriver: (provider) => providerRegistry.resolveProvider(provider).hostDriver ?? null,
                liveHostForSession: (sessionId) => sessionHostManager.liveHostForSession(sessionId),
            },
            projectCreate: { createProject, findProjectByPath }, // gap-mcp-project-create-tool
        },
        // AC-271's `session_cancel_queued` over the same one control service, plus
        // AC-272's `session_reconfigure`: the provider runtime's `reconfigure`
        // passthrough over the SAME `providerRuntimeService` singleton the WebSocket
        // dispatch uses, with the session/model/capability readers it needs — and
        // AC-273's `session_background`: the session reader, the session-hosts
        // manager's `liveHostForSession` snapshot (the same seam AC-245's
        // `session_get` reads) and that same one control service, read through its
        // `stopTask` verb. AC-274's `approvals_list` / `approval_answer` answer from
        // that same control service's approval verbs over a real clock.
        residentTools: {
            control: chatControl,
            reconfigure: {
                sessions: { getSessionById: (sessionId: string) => sessionsDb.getSessionById(sessionId) },
                runtime: providerRuntimeService,
                models: providerModelsService,
                capabilities: providerCapabilitiesService,
            },
            background: mcpSessionBackgroundDeps,
            approvals: mcpApprovalsDeps,
        },
        // The cockpit card tools (gap-mcp-cockpit-card-tools). The deps are the
        // card module's OWN members, taken whole from the one instance built above
        // for the HTTP face: the same registry the UI lists, the same action
        // channel `/api/cockpit/cards/confirm` calls, and the same `briefForCard`
        // the `/brief` route answers with. No second reading path exists.
        cockpitTools: {
            registry: cockpitCards.registry,
            actions: cockpitCards.actions,
            briefForCard: cockpitCards.briefForCard,
        },
        // AC-303: a SUCCESSFUL external write call pushes the token's owner a
        // notification through the EXISTING notification path (no new setting or
        // channel). The production assembly reads the OAuth client / session rows
        // for its labels and merges a caller's burst into one summary, so an
        // unattended client driving the gateway is audible without being noisy.
        writeNotifications: createMcpWriteNotification(),
    }),
);
console.log(`[MCP] gateway ${mcpGateway.mounted ? 'mounted' : 'not mounted'} at ${MCP_GATEWAY_PATH} (${mcpGateway.reason})`);

// The OAuth discovery documents (AC-262). Mounted HERE — after `/mcp`, and BEFORE
// the static layer below — because the SPA catch-all answers any unmatched GET
// with `200 text/html`: behind it, `/.well-known/oauth-authorization-server` and
// `/.well-known/oauth-protected-resource/mcp` would serve the shell and no MCP
// client could discover the issuer. The gate decides at mount time; an invalid
// base URL throws out of `mountOAuthMetadata` and aborts startup on purpose.
const oauthMetadata = mountOAuthMetadata(app);
console.log(
    `[MCP] oauth metadata ${oauthMetadata.mounted ? 'mounted' : 'not mounted'} (${oauthMetadata.reason})`,
);

// The DCR registration endpoint (AC-264), mounted only when OAuth itself is on
// (the metadata mount's own reading — NOT a second reader of the OAuth switch).
// It still attaches BEFORE the static layer for the same reason as above: behind
// the SPA catch-all, `/oauth/register` would answer `200 text/html`. The DCR
// mode and the redirect allowlist come from their single readers; when the mode
// is `off` nothing is attached and the path stays absent.
if (oauthMetadata.mounted) {
    const oauthRegister = mountOAuthRegister(app, {
        store: oauthStore,
        dcrMode: readMcpDcrMode(),
        allowedHosts: readMcpAllowedRedirectHosts(),
    });
    console.log(
        `[MCP] oauth register ${oauthRegister.mounted ? 'mounted' : 'not mounted'} at /oauth/register (${oauthRegister.reason})`,
    );
}

// The authorization-server HTTP surface (AC-268; SPA consent,
// gap-oauth-consent-spa-backend-contract): `/oauth/authorize` (the validating
// redirect router), the JWT-guarded `/api/oauth/authorize` consent API,
// `/oauth/token` and `/oauth/revoke`, over the ONE provider that also backs
// `/mcp`'s verification seam. `authenticateToken` is the application's own bearer
// middleware, so the consent API is session-bound and a form POST from another
// origin carries no cookie authority. Gated on OAuth being on — the metadata
// mount's own reading, not a second read of the switch — and attached BEFORE the
// static layer for the same reason as the mounts above: behind the SPA catch-all
// every one of these paths would answer `200 text/html` and no OAuth client could
// complete a flow.
if (oauthMetadata.mounted && oauthProvider !== undefined) {
    const oauthServer = mountOAuthServer(app, {
        provider: oauthProvider,
        store: oauthStore,
        clients: oauthClientsDb,
        authenticateToken,
        // AC-261: the consent `allow` decision re-confirms the signed-in user's
        // password through the SAME `authService.login` every other login uses,
        // behind a per-source rate limiter. The verifier is the auth barrel's
        // assembled instance — there is no second credential implementation.
        credentialVerifier,
    });
    console.log(
        `[MCP] oauth server ${oauthServer.mounted ? 'mounted' : 'not mounted'} at /oauth/authorize|api/oauth/authorize|token|revoke (${oauthServer.reason})`,
    );
}

// The anti-framing / no-store posture on the SPA consent DOCUMENT. Mounted at the
// exact consent route, ahead of the static layer, because that layer's SPA
// catch-all sets its own `Cache-Control` for `index.html` and would otherwise win
// on the one document the headers are for; the middleware re-asserts them at
// `writeHead` so they land whether the static layer serves `dist/index.html` or
// the dev branch redirects to the Vite server.
app.use(OAUTH_CONSENT_SPA_PATH, createOAuthConsentDocumentHeadersMiddleware());

// Static assets and the SPA entry, mounted after every API route so response
// compression only ever applies to the bundle and HTML above (see the module
// for why mounting it earlier would capture streaming API responses).
//
// API Routes (protected)
// /api/config endpoint removed - no longer needed
// Frontend now uses window.location for WebSocket URLs

// Chat uploads live under /api/assets (server/modules/assets), which stores
// images and general files in the global ~/.cloudcli/assets folder.
app.use(createStaticAssetsMiddleware({
    distDir: path.join(APP_ROOT, 'dist'),
    publicDir: path.join(APP_ROOT, 'public'),
    onMissingIndex: (req, res) => {
        // In development, redirect to Vite dev server only if dist doesn't exist
        const redirectHost = getConnectableHost(req.hostname);
        res.redirect(`${req.protocol}://${redirectHost}:${VITE_PORT}`);
    },
}));

// global error middleware must be last
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
  }

  console.error(err);

  return res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    },
  });
});
}
