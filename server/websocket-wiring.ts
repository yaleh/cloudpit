import type { Server as HttpServer } from 'http';

import { IS_PLATFORM } from '@/shared/utils.js';
import { providerRuntimeService } from '@/modules/providers/index.js';
import { sessionsDb } from './modules/database/index.js';
import { authenticateWebSocket } from './modules/auth/index.js';
import { getPluginPort } from './modules/plugins/index.js';
import { mountWebsocketModule, type createChatControlService, type createUiNavigationService } from './modules/websocket/index.js';
import { createCockpitModule } from './modules/cockpit/index.js';
import type { ServerSettings } from './modules/settings/index.js';
import type { VoiceRealtimeHandler } from './voice-realtime-handler-wiring.js';

/**
 * The websocket mount's dependency bag, moved out of `server/index.ts`.
 *
 * The module owns the one socket server; this factory supplies the chat,
 * navigation and cockpit collaborators it shares with the HTTP surface and
 * returns the module's boot contribution for the root's ordered table.
 */
export function createWebsocketComposition(input: {
    server: HttpServer;
    serverSettings: ServerSettings;
    chatControl: ReturnType<typeof createChatControlService>;
    uiNavigations: ReturnType<typeof createUiNavigationService>;
    cockpitHub: ReturnType<typeof createCockpitModule>;
    voiceRealtime: VoiceRealtimeHandler['voiceRealtime'];
}) {
    const { server, serverSettings, chatControl, uiNavigations, cockpitHub, voiceRealtime } = input;
    // Single WebSocket server that handles chat, shell, and plugin proxy paths.
    return mountWebsocketModule({
    server,
    dependencies: {
    verifyClient: {
        isPlatform: IS_PLATFORM,
        authenticateWebSocket,
    },
    chat: {
        runtime: providerRuntimeService,
        control: chatControl,
        uiNavigations,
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
    },
    });
}
