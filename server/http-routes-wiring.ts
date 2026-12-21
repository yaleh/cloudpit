import express, { type Express, type RequestHandler } from 'express';
import cors from 'cors';

import { authRoutes, authenticateToken, createAuthRequestLogger, validateApiKey } from './modules/auth/index.js';
import { mountSharedInstanceRestGate, type SharedInstanceRestWiring } from './modules/auth/shared-instance-rest-wiring.js';
import { createRemoteAccessModule } from './cloud-wiring.js';
import { taskmasterRoutes } from './modules/taskmaster/index.js';
import { commandsRoutes } from './modules/commands/index.js';
import projectModuleRoutes from './modules/projects/projects.routes.js';
import projectMaintenanceRoutes from './modules/projects/project-maintenance.routes.js';
import notificationRoutes from './modules/notifications/notifications.routes.js';
import { userRoutes } from './modules/user/index.js';
import { pluginsRoutes } from './modules/plugins/index.js';
import { fileTreeRoutes } from './modules/file-tree/index.js';
import { worktreesRoutes } from './modules/worktrees/index.js';
import browserUseMcpRoutes from './modules/browser-use/browser-use-mcp.routes.js';
import browserUseRoutes from './modules/browser-use/browser-use.routes.js';
import { assetsRoutes } from './modules/assets/index.js';
import { createArchitectureModule } from './modules/architecture/index.js';
import {
    createReplySuggestionsDiagnostics,
    createReplySuggestionsFailureState,
    createReplySuggestionsModule,
    createReplySuggestionsSettingsSource,
} from './modules/reply-suggestions/index.js';
import { createDiagnosticsModule } from './modules/diagnostics/index.js';
import { createNoticesRouter, createNoticeRegistry } from './modules/notices/index.js';
import { createSystemModule } from './modules/system/index.js';
import { apiNoStoreMiddleware } from './modules/static-assets/index.js';
import { scheduledMessagesRoutes } from './modules/scheduled-messages/index.js';
import {
    createAccessTokensService,
    createOAuthClientsRouter,
    createOAuthSettingsRouter,
    createOAuthSettingsService,
    createOAuthStore,
    createTokenInfoRouter,
} from './modules/oauth/index.js';
import { activityStore, createActivityRouter } from './modules/websocket/index.js';
import { oauthClientsDb, oauthGrantsDb, projectsDb, sessionsDb } from './modules/database/index.js';
import { createDiscussionsModule } from './modules/discussions/index.js';
import { installDiscussionSessionPort } from '@/shared/ports/discussion-session.port.js';
import { installDiscussionForkSessionPort } from '@/shared/ports/discussion-fork-sessions.port.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import { sessionsService } from './modules/providers/index.js';
import { voiceClientAssetRoutes, voiceRoutes } from './modules/voice/index.js';
import {
    clearVoiceRealtimeCaptureDir,
    createVoiceRealtimeRouter,
    createVoiceSpeakerModelService,
    loadVoiceRealtimeSettings,
    resolveVoiceRealtimeClosingTurn,
    runVoiceRealtimeDiagnosis,
    voiceRealtimeInstructionsFor,
} from './modules/voice-realtime/index.js';
import { createGitModule } from './modules/git/index.js';
import { createCockpitCardsModule } from './modules/cockpit/index.js';
import { createLiaisonModule } from './modules/liaison/index.js';
import { createLogRing } from '@/shared/logging/index.js';
import type { ServerSettings } from './modules/settings/index.js';
import type { VoiceRealtimeSeamsWiring } from './voice-realtime-seams-wiring.js';

/**
 * The HTTP middleware and route surface that is not a single feature module's
 * own mount, moved out of `server/index.ts`.
 *
 * This is the cross-module half of the route table: the global `/api` guards,
 * the feature routers whose composition lives here because their collaborators
 * span modules, and the voice HTTP surfaces. The module-owned mounts (settings,
 * quay, providers, observation, session-hosts) live in their own module files
 * and are registered in the root's ordered composition table.
 *
 * Returns the two OAuth singletons the `/mcp` and discovery mounts in the next
 * composition step share, so there is one token verifier and one client store.
 */
export function mountHttpRoutes(input: {
    app: Express;
    authenticateToken: RequestHandler;
    serverSettings: ServerSettings;
    systemModule: ReturnType<typeof createSystemModule>;
    noticeRegistry: ReturnType<typeof createNoticeRegistry>;
    logRing: ReturnType<typeof createLogRing>;
    gitRoutes: ReturnType<typeof createGitModule>;
    cockpitCards: ReturnType<typeof createCockpitCardsModule>;
    liaisonModule: ReturnType<typeof createLiaisonModule>;
    installMode: string;
    runningVersion: string | null;
    buildInfo: ReturnType<typeof import('./modules/system/index.js').readBuildInfo>;
    voice: VoiceRealtimeSeamsWiring;
}): {
    accessTokensService: ReturnType<typeof createAccessTokensService>;
    oauthStore: ReturnType<typeof createOAuthStore>; sharedInstance: SharedInstanceRestWiring | null;
} {
    const {
        app,
        authenticateToken,
        serverSettings,
        systemModule,
        noticeRegistry,
        logRing,
        gitRoutes,
        cockpitCards,
        liaisonModule,
    } = input;
    const { installMode, runningVersion: RUNNING_VERSION, buildInfo: BUILD_INFO } = input;
    const { buildVoiceRealtimeSeams, voiceRealtimeLogStore, voiceRealtimeCaptureDirectory } = input.voice;
app.use(cors({ exposedHeaders: ['X-Refreshed-Token', 'X-Auth-Error'] }));
app.use(express.json({
    limit: '50mb',
    type: (req) => {
        // Skip multipart/form-data requests (for file uploads like images)
        const contentType = req.headers['content-type'] || '';
        if (contentType.includes('multipart/form-data')) {
            return false;
        }
        return contentType.includes('json');
    }
}));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Public health check endpoint (no authentication required)
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        installMode,
        version: RUNNING_VERSION,
        buildSha: BUILD_INFO.gitSha,
        builtAt: BUILD_INFO.builtAt
    });
});

// A browser that stores an `/api` response also stores the terminal
// `X-Refreshed-Token` it carries, and replays both on the next load; the replayed
// token then rolls the session backwards until every refresh signs the user out.
// Mounted ahead of the guard so a refusal is uncacheable too, and before the auth
// router so its `/api/auth/*` responses cannot be replayed either. The middleware
// only writes headers, so the streaming endpoints (SSE, TTS audio) mounted below
// are untouched and never buffered by it. The client's monotonic accept is the
// independent second guard — neither layer relies on the other.
app.use('/api', apiNoStoreMiddleware);

// Optional API key validation (if configured)
app.use('/api', validateApiKey);

// One secret-free line per `/api/auth/*` request. Mounted before the auth router
// so the lines also cover requests the middleware refuses (its 401s), which the
// router never sees.
app.use('/api/auth', createAuthRequestLogger());

// Authentication routes (public). In multi-user mode this is the status-only build
// assembled by `auth.module.ts`: register/login/refresh/user/logout/password are not
// registered, so the legacy JWT is escape-hatch-only (ADR-008 §5) and cannot become a
// second authorization path. `SHARED_INSTANCE=0` keeps today's routes byte-for-byte.
app.use('/api/auth', authRoutes);

// The shared-instance gate is opt-in; a single-user install mounts nothing here.
const sharedInstance = mountSharedInstanceRestGate(app);

// File Tree API Routes (protected)
app.use('/api/file-tree', authenticateToken, fileTreeRoutes);

// Projects API Routes (protected)
app.use('/api/projects', authenticateToken, projectModuleRoutes);

// Cleanup center: census, rule-driven preview and the hide/delete jobs (protected).
app.use('/api/maintenance/projects', authenticateToken, projectMaintenanceRoutes);

// Chat attachment upload/serving (global ~/.cloudcli/assets store, protected)
app.use('/api/assets', authenticateToken, assetsRoutes);
// Git API Routes (protected)
app.use('/api/git', authenticateToken, gitRoutes);
// Git worktree management (protected)
app.use('/api/worktrees', authenticateToken, worktreesRoutes);
// TaskMaster API Routes (protected)
app.use('/api/taskmaster', authenticateToken, taskmasterRoutes);

// Commands API Routes (protected)
app.use('/api/commands', authenticateToken, commandsRoutes);

// Cockpit cards (protected): the open-card projection and the one confirmation write.
// Mounted unconditionally because an empty registry is a legitimate reading; whether any
// provider exists is the boot-time `cockpit.fixtureCards` decision made above.
app.use('/api/cockpit/cards', authenticateToken, cockpitCards.router);

// Personal-access-token self-check. The token itself is the credential — a
// `ccp_` value presented as `Authorization: Bearer <token>` and verified per
// request by the OAuth token service, so revocation and expiry take effect with
// no cache. Mounted on its own router, which handles exactly one path, so no
// other `/api` route gains a token-authenticated surface.
//
// ONE service instance backs BOTH this route and the `/mcp` gateway's auth
// middleware below (AC-241): a second `createAccessTokensService` here would be a
// second, independently-wrong verification path. The const is therefore named and
// threaded into `mountMcpGateway`'s `authorize` seam.
const accessTokensService = createAccessTokensService({ now: () => new Date() });
app.use('/api/oauth', createTokenInfoRouter(accessTokensService));

// The OAuth store (AC-258), built ONCE and shared by both client paths below:
// dynamic registration (`/oauth/register`) and manual creation
// (`POST /api/oauth/clients`). A second store would be a second view of the same
// file, so there is exactly one.
const oauthStore = createOAuthStore();

// Manual OAuth client creation (AC-264). Authenticated like every neighbouring
// settings route: only a logged-in human may mint a client, and the response is
// the plaintext secret's one and only appearance.
app.use('/api/oauth/clients', authenticateToken, createOAuthClientsRouter({ store: oauthStore }));

// The OAuth settings surface (AC-265): the caller's own consent grants (list /
// revoke) and the client list (list / disable) that the settings page drives.
// Mounted under `/api/settings` alongside the PAT routes and behind the same
// `authenticateToken`. It shares the ONE `oauthStore` above, so a revocation here
// stamps the same row the `/mcp` auth path reads on the next request — no second
// store, no cache.
app.use(
    '/api/settings',
    authenticateToken,
    createOAuthSettingsRouter(
        createOAuthSettingsService({
            store: oauthStore,
            grantsDb: oauthGrantsDb,
            clientsDb: oauthClientsDb,
        })
    )
);

app.use('/api/system', authenticateToken, systemModule.router);

// Discussion lanes (protected): a read-only branch forked at a message. This root supplies the row
// lookups and the registry fork seam, then installs the app-id resolver into the shared port the
// providers module reads a discussion's transcript through (the new directory stays a leaf).
const discussionsModule = createDiscussionsModule({
    getSessionById: sessionsDb.getSessionById,
    getSessionByProviderSessionId: sessionsDb.getSessionByProviderSessionId,
    forkFor: (provider) => readProviderRegistryPort().resolveProvider(provider).fork ?? null,
    // A discussion has no sessions row, so the deep-link answer can only name
    // its project through this path→id lookup; without it the workspace cannot
    // select the project and a cold load falls back to the fleet overview.
    getProjectIdByPath: (projectPath) => projectsDb.getProjectPath(projectPath)?.project_id ?? null,
    suppressForkSession: (provider, providerSessionId) => {
        sessionsDb.deleteSessionByProviderSessionId(providerSessionId, provider);
    },
    databasePath: process.env.DATABASE_PATH,
});
installDiscussionSessionPort({
    resolve: discussionsModule.resolveSession,
    startOrResume: discussionsModule.startOrResume,
});
installDiscussionForkSessionPort({ listForkSessionIds: discussionsModule.forkSessionIds });
app.use('/api/discussions', authenticateToken, discussionsModule.router);

// Notices API Routes (protected): the user's active/dismissed 「need to know」 entries and the
// revision-bound dismissal. `authenticateToken` supplies `req.user`, which is the only source of
// the dismissal's user id.
app.use('/api/notices', authenticateToken, createNoticesRouter(noticeRegistry));

app.use('/api/notifications', authenticateToken, notificationRoutes);

// User API Routes (protected)
app.use('/api/user', authenticateToken, userRoutes);
// Plugins API Routes (protected)
app.use('/api/plugins', authenticateToken, pluginsRoutes);

// Browser MCP bridge API (local token protected)
app.use('/api/browser-use-mcp', browserUseMcpRoutes);

// Browser API Routes (protected)
app.use('/api/browser-use', authenticateToken, browserUseRoutes);

// Session architecture graph (GOAL-049 / ADR-005). The module imports no sibling
// feature module, so the composition root binds its two readers here: the
// projects repository's indexed path lookup and the providers module's FULL
// history reader (the same one `/api/providers/sessions/:id/messages` uses with
// no limit), which is what lets seed extraction see the whole transcript.
app.use(
    '/api/architecture',
    authenticateToken,
    createArchitectureModule({
        resolveProjectPath: (projectId: string) => projectsDb.getProjectPathById(projectId),
        readSessionHistory: async (sessionId: string) =>
            (await sessionsService.fetchHistory(sessionId, { limit: null, offset: 0 })).messages,
    }),
);
// Reply suggestions (composer chips). The module imports no sibling feature
// module, so the composition root binds its ONE reader here: the providers
// module's full-history read reduced to the last text-bearing assistant row.
// A session that does not exist throws the reader's own 404 `AppError`, which
// the process error middleware translates unchanged.
//
// The settings source and the failure tracker are built ONCE, here, because the
// diagnostics surface must observe the SAME instances the mounted router uses:
// the page then reports the failures the composer actually recorded and names
// the same settings file the draws read, instead of a second reading path.
const replySuggestionsSettings = createReplySuggestionsSettingsSource();
const replySuggestionsFailures = createReplySuggestionsFailureState();
const replySuggestionsDiagnostics = createReplySuggestionsDiagnostics({
    readSettings: () => replySuggestionsSettings.read(),
    failureState: replySuggestionsFailures,
});
// The one diagnostics provider today: the reply-suggestions reading, adapted to
// the module's injected seam. `RUNNING_VERSION` and `installMode` were captured
// at startup above, so the bundle names the code this process actually runs.
const replySuggestionsDiagnosticsProvider = {
    id: 'reply-suggestions',
    label: 'Reply suggestions',
    read: () => replySuggestionsDiagnostics.read(),
};
app.use(
    '/api/reply-suggestions',
    authenticateToken,
    createReplySuggestionsModule({
        readLastAssistantMessage: async (sessionId: string) => {
            const { messages } = await sessionsService.fetchHistory(sessionId, { limit: null, offset: 0 });
            for (let index = messages.length - 1; index >= 0; index -= 1) {
                const message = messages[index];
                const text = typeof message.text === 'string' && message.text.trim() !== ''
                    ? message.text
                    : (typeof message.content === 'string' ? message.content : '');
                if (message.role === 'assistant' && message.kind === 'text' && text.trim() !== '') {
                    return { id: message.id, text };
                }
            }
            return null;
        },
        // The rewrite's reference context: the last assistant turn and the user turn before
        // it, oldest-first. Text messages only; tool results and attachments never reach the
        // prompt. The service labels, bounds and truncates whatever this returns.
        readRecentConversation: async (sessionId: string, limit: number) => {
            const { messages } = await sessionsService.fetchHistory(sessionId, { limit: null, offset: 0 });
            const picked: { role: 'user' | 'assistant'; text: string }[] = [];
            for (let index = messages.length - 1; index >= 0 && picked.length < limit; index -= 1) {
                const message = messages[index];
                const text = typeof message.text === 'string' && message.text.trim() !== ''
                    ? message.text
                    : (typeof message.content === 'string' ? message.content : '');
                if (
                    (message.role === 'user' || message.role === 'assistant')
                    && message.kind === 'text'
                    && text.trim() !== ''
                ) {
                    picked.push({ role: message.role, text });
                }
            }
            return picked.reverse();
        },
        settingsSource: replySuggestionsSettings,
        failureState: replySuggestionsFailures,
    }),
);
// Diagnostics & logs: the Settings page's low-frequency operator entry. A leaf
// module over injected feature readings, mounted behind the same auth as every
// other API surface. The bundle's settings source/path re-reads the same file,
// so a fixed configuration is reflected without a restart.
app.use(
    '/api/diagnostics',
    authenticateToken,
    createDiagnosticsModule({
        providers: [replySuggestionsDiagnosticsProvider],
        logRing,
        meta: () => {
            const observed = replySuggestionsSettings.read().diagnostics;
            return {
                version: RUNNING_VERSION,
                installForm: installMode,
                platform: process.platform,
                settingsSource: observed.source,
                settingsPath: observed.path,
            };
        },
    }),
);
// M3 liaison delivery. A session addresses a peer by (initiative, project) — never by name or
// pid, the two identities the stable-addressing probe measured as unstable — and the module
// resolves the pair through the fleet registry. Mounted behind the same auth as every other
// API surface: the authenticated caller is the identity the underlying send is made as.
app.use('/api/liaison', authenticateToken, liaisonModule.router);
app.use('/api/scheduled-messages', authenticateToken, scheduledMessagesRoutes);
// The remote-access connector's server surface (M2): connect/poll/status/disconnect behind auth.
app.use('/api/remote-access', authenticateToken, createRemoteAccessModule().router);
// The activity protocol's REST read port (protected). A late-joining client asks
// for a session's current activity snapshot here before it starts hearing socket
// frames; the snapshot shares its boot id and revision with the heartbeat frames
// on the same session, because both read the one process-wide `activityStore`.
app.use('/api/sessions', authenticateToken, createActivityRouter({ activityStore }));

app.use('/api/voice', authenticateToken, voiceRoutes);

// THE SPEAKER MODEL'S PROVISIONING SERVICE, resolved ONCE from the same settings file the tracker
// reads. It owns the fixed source URL, the pinned digest and the destination path; the routes below
// hand it no request input at all, which is what keeps a client from choosing what the server
// downloads or where it writes. `loadVoiceRealtimeSettings` is called with the shipped instructions
// because this reading only needs the `speakerTracking` block — the prompt itself is not used here.
const voiceSpeakerModelService = createVoiceSpeakerModelService({
    settings: loadVoiceRealtimeSettings({
        baseInstructions: voiceRealtimeInstructionsFor(resolveVoiceRealtimeClosingTurn(process.env).closingTurn),
    }).speakerTracking,
    rootDir: process.cwd(),
});

// HTTP-layer Live Voice diagnosis: an audio file in, the upstream's transcription and the
// model's action out — the same proxy path the microphone uses, minus the browser.
app.use(
    '/api/voice-realtime',
    authenticateToken,
    createVoiceRealtimeRouter({
        diagnose: (diagnosisInput, options) => {
            return runVoiceRealtimeDiagnosis(diagnosisInput, {
                // The run's per-request turn-detector override rides through UNRESOLVED: the assembly
                // point below owns the one resolver, so an out-of-range or "off" value is refused
                // there with the same rules the environment is, never applied.
                buildSeams: (observe, turnDetection) =>
                    buildVoiceRealtimeSeams({ userId: options.userId, observe, dryRun: options.dryRun, spendWindowLimitCny: 0.05, turnDetection }),
            });
        },
        // The journal's one maintenance action (see `voice-realtime-log.ts`): the same store the
        // connection handler writes through, cleared whole, answering how many connection records went.
        clearLog: () => voiceRealtimeLogStore.clear(),
        // The capture's own maintenance action, over the SAME directory the recorders write to. A
        // whole-directory clear (see the capture module): the counting is the store's, since only it
        // knows how many connection captures were on disk. Answers `{ deleted: 0 }` when the capture
        // was never on — the address a clear with nothing to do reports, not an error.
        clearCapture: () => clearVoiceRealtimeCaptureDir(voiceRealtimeCaptureDirectory),
        // THE SPEAKER MODEL'S TWO VERBS. The service resolves the path from the settings file and
        // owns the fixed source; the routes only relay its reading, so neither request can name a
        // URL or a directory.
        speakerModelStatus: () => voiceSpeakerModelService.status(),
        speakerModelDownload: () => voiceSpeakerModelService.download(),
    }),
);

// The browser recogniser's runtime and model files, served same-origin. UNPROTECTED on purpose (the
// artifacts are public and carry no user data) and mounted BEFORE the static/SPA layer below, so
// `/voice-client/…` reaches real files instead of the SPA catch-all's HTML. The router whitelists
// every name it will serve; see `voice.routes.ts`.
app.use('/voice-client', voiceClientAssetRoutes);

    return { accessTokensService, oauthStore, sharedInstance };
}
