import type { Server as HttpServer } from 'http';

import { IS_PLATFORM } from '@/shared/utils.js';
import { providerRuntimeService } from '@/modules/providers/index.js';
import { sessionsDb } from './modules/database/index.js';
import { authenticateWebSocket, createWebSocketAuthorizer, createWsGate } from './modules/auth/index.js';
import type { SharedInstanceRestWiring } from './modules/auth/shared-instance-rest-wiring.js';
import { getPluginPort } from './modules/plugins/index.js';
import { mountWebsocketModule, type createChatControlService, type createUiNavigationService, type MountWebsocketModuleDependencies } from './modules/websocket/index.js';
import { createCockpitModule } from './modules/cockpit/index.js';
import type { ServerSettings } from './modules/settings/index.js';
import type { VoiceRealtimeHandler } from './voice-realtime-handler-wiring.js';

/**
 * The websocket mount's dependency bag, moved out of `server/index.ts`.
 *
 * The module owns the one socket server; this factory supplies the chat,
 * navigation and cockpit collaborators it shares with the HTTP surface and
 * returns the module's boot contribution for the root's ordered table.
 *
 * SHARED-INSTANCE MODE (GOAL-067 / MU-05): when the mode is on, the SAME
 * account/session/token services the REST gate mounted are turned into the one
 * WebSocket gate, and that gate is injected at BOTH points a socket needs it —
 * the upgrade check (so a Reader cookie can open `/ws` and a dead identity is
 * refused before a handler runs) and the chat dispatch (so every inbound frame
 * is decided against the live Principal). The gate is absent in the single-user
 * install, which keeps the legacy JWT upgrade and dispatch byte-for-byte.
 */
export function createWebsocketComposition(input: {
    server: HttpServer;
    serverSettings: ServerSettings;
    chatControl: ReturnType<typeof createChatControlService>;
    uiNavigations: ReturnType<typeof createUiNavigationService>;
    cockpitHub: ReturnType<typeof createCockpitModule>;
    voiceRealtime: VoiceRealtimeHandler['voiceRealtime'];
    /**
     * The wiring the REST mount returned, read when this module's boot
     * contribution runs (the ordered table is built before `mountHttpRoutes`
     * mounts, and the socket server after it). Returning null is the single-user
     * install: nothing is injected and the legacy JWT path is untouched.
     */
    resolveSharedInstance: () => SharedInstanceRestWiring | null;
}) {
    const { server, serverSettings, chatControl, uiNavigations, cockpitHub, voiceRealtime } = input;

    function buildDependencies(control: ReturnType<typeof createChatControlService>): MountWebsocketModuleDependencies {
        const sharedInstance = input.resolveSharedInstance();

        // ONE resolver for both halves: the upgrade proves the Principal with it, and
        // the gate re-resolves the same proof on every frame so a downgrade/revocation
        // is read from the live account rather than trusted from the handshake.
        const authorizeSharedInstance = sharedInstance === null
            ? null
            : createWebSocketAuthorizer({ sessions: sharedInstance.sessions, tokens: sharedInstance.tokens });
        const sharedInstanceGate = sharedInstance === null || authorizeSharedInstance === null
            ? null
            : createWsGate({
                resolvePrincipal: authorizeSharedInstance,
                // `accounts.registerConnection` is keyed by the numeric row id; the
                // Principal carries the string form because gate decisions are string-typed.
                registerConnection: (userId, close) => sharedInstance.accounts.registerConnection(Number(userId), close),
            });

        return {
            verifyClient: {
                isPlatform: IS_PLATFORM,
                authenticateWebSocket,
                ...(authorizeSharedInstance === null ? {} : { authorizeSharedInstance }),
            },
            chat: {
                runtime: providerRuntimeService,
                control,
                uiNavigations,
                ...(sharedInstanceGate === null ? {} : { sharedInstance: sharedInstanceGate }),
                // The cockpit's shared state: `cockpit.hello` / `cockpit.event` frames are routed into
                // it and every state change is broadcast back on the same sockets. With the feature
                // switched off the hub is NOT handed to the gateway, so both frames are dropped and the
                // cockpit's confirmed-send path is unreachable from a socket. The hub itself is still
                // built: the observation layer's `publish` seam broadcasts through it, and with no
                // cockpit participant that broadcast has no recipients.
                ...(serverSettings.cockpit.enabled ? { cockpitHub } : {}),
            },
            shell: {
                resolveProviderSessionId: (sessionId, provider) => {
                    const dbSession = sessionsDb.getSessionById(sessionId);
                    if (dbSession) {
                        return dbSession.provider_session_id ?? null;
                    }

                    return null;
                },
            },
            voiceRealtime,
            getPluginPort,
        };
    }

    // Single WebSocket server that handles chat, shell, and plugin proxy paths.
    // `chatControl` is named in the thunk's argument so the composition root's
    // "one control service, three consumers" reading sees the same identifier the
    // scheduled dispatcher and the MCP gateway are handed.
    return mountWebsocketModule({
        server,
        dependencies: () => buildDependencies(chatControl),
    });
}
