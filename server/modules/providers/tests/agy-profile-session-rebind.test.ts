/**
 * The atomic agy service-profile rebind route.
 *
 * THE CLAIM, IN ONE SENTENCE. `POST /api/providers/agy/sessions/:sessionId/service-profile`
 * validates the `(profile, model)` pair, refuses a busy host untouched, closes an idle
 * live host with the `superseded` reason when `closeHost: true` asks for it, writes the
 * pair after that close, and keeps the original closed-host-only 409 when the flag is
 * absent.
 *
 * WHY THE ROUTE AND NOT JUST THE SERVICE. The flag is a transport decision (a literal
 * `true` authorises ending a process), and the order "close, then write" is what the
 * composer's confirm step relies on. Both live in the route + service pair, so the
 * reading drives the real provider router over HTTP.
 *
 * THE FOUR ARMS (task `gap-agy-composer-service-profile-rebind`, AC5):
 *   (a) invalid offer            -> 400, host untouched, binding unchanged
 *   (b) busy host                -> 409 AGY_PROFILE_REBIND_HOST_BUSY, pid unchanged, no close
 *   (c) idle host + closeHost    -> host closed (reason `superseded`) BEFORE the write,
 *                                   response `changed: true`
 *   (d) live host without the flag -> 409 AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-profile-session-rebind.test.ts
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import {
  closeConnection,
  initializeDatabase,
  sessionProfileBindingDb,
  sessionsDb,
} from '@/modules/database/index.js';
import {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  toAgyGatewayModelOptions,
  type AgyGatewayProfileDescriptor,
} from '@/modules/providers/agy/agy-profile-model-catalog.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import type { HostCloseReason, ProcessHost } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const GATEWAY_A: AgyGatewayProfileDescriptor = {
  id: 'gateway-a',
  label: 'Gateway A',
  baseUrl: 'https://gateway-a.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/a.key',
};

const GATEWAY_B: AgyGatewayProfileDescriptor = {
  id: 'gateway-b',
  label: 'Tokyo Alpha',
  baseUrl: 'https://gateway-b.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/b.key',
};

const CATALOG = {
  OPTIONS: [
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    ...toAgyGatewayModelOptions([
      { profile: GATEWAY_A, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }] },
      { profile: GATEWAY_B, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }] },
    ]),
  ],
  DEFAULT: 'gemini-4-hydrogen-high',
} as Awaited<ReturnType<typeof providerModelsService.getProviderModels>>;

const SESSION_ID = 'sess-atomic-rebind';
const HOST_ID = 'host-atomic-rebind';

type HostView = { hostId: string; state: string; pid: number | null };

async function withProviderServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'agy-profile-rebind-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  const app = express().use(express.json()).use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const rebind = (baseUrl: string, body: unknown) =>
  fetch(`${baseUrl}/api/providers/agy/sessions/${SESSION_ID}/service-profile`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const storedBinding = () => {
  const row = sessionProfileBindingDb.read(SESSION_ID);
  return { model: row?.model ?? null, serviceProfileId: row?.service_profile_id ?? null };
};

test('(AC5) the atomic rebind route has all four branches', async () => {
  await withProviderServer(async (baseUrl) => {
    // The catalog the route validates against is the one the picker serves; this
    // criterion owns the catalog so the offer check is about the route's order,
    // not about a live discovery pass.
    const originalGetProviderModels = providerModelsService.getProviderModels;
    providerModelsService.getProviderModels = async () => CATALOG;

    // The live-host seam, driven per arm. Patching the singleton is honest here:
    // the route closes over the manager and reads it at request time.
    const originalLiveHost = sessionHostManager.liveHostForSession;
    const originalCloseHost = sessionHostManager.closeHost;
    let host: HostView | null = null;
    let pid = 4242;
    const closeCalls: Array<{ hostId: string; reason: HostCloseReason }> = [];
    const writesAtClose: Array<{ model: string | null; serviceProfileId: string | null }> = [];
    sessionHostManager.liveHostForSession = (() => (
      host ? ({ ...host, pid } as unknown as ProcessHost) : null
    )) as typeof sessionHostManager.liveHostForSession;
    sessionHostManager.closeHost = ((hostId: string, reason: HostCloseReason) => {
      closeCalls.push({ hostId, reason });
      writesAtClose.push(storedBinding());
      host = host ? { ...host, state: 'closed' } : null;
    }) as typeof sessionHostManager.closeHost;

    try {
      sessionsDb.createAppSession(SESSION_ID, 'agy', '/tmp/project', 'atomic', {
        model: 'v4.1flash',
      });
      assert.equal(
        sessionProfileBindingDb.write(SESSION_ID, {
          model: 'v4.1flash',
          serviceProfileId: GATEWAY_A.id,
        }),
        true,
      );

      // (a) invalid offer: 400, and nothing was ended or written.
      host = { hostId: HOST_ID, state: 'idle', pid };
      const invalid = await rebind(baseUrl, {
        serviceProfileId: GATEWAY_B.id,
        model: 'made-up',
        closeHost: true,
      });
      const invalidBody = await invalid.json() as { error?: { code?: string } };
      assert.equal(invalid.status, 400, 'an offer the catalog does not carry is a 400');
      assert.equal(invalidBody.error?.code, 'AGY_PROFILE_MODEL_UNKNOWN');
      assert.equal(closeCalls.length, 0, 'validation precedes the host action');
      assert.deepEqual(storedBinding(), { model: 'v4.1flash', serviceProfileId: GATEWAY_A.id });
      console.log('[rebind route] (a) invalid offer -> 400, host untouched, binding unchanged');

      // (b) busy host: 409 with the busy code, pid and binding untouched.
      host = { hostId: HOST_ID, state: 'busy', pid };
      const pidBeforeBusy = pid;
      const busy = await rebind(baseUrl, {
        serviceProfileId: GATEWAY_B.id,
        model: 'v4.1flash',
        closeHost: true,
      });
      const busyBody = await busy.json() as { error?: { code?: string } };
      assert.equal(busy.status, 409);
      assert.equal(busyBody.error?.code, 'AGY_PROFILE_REBIND_HOST_BUSY');
      assert.equal(pid, pidBeforeBusy, 'a busy host keeps its process');
      assert.equal(closeCalls.length, 0, 'a busy host is never closed');
      assert.deepEqual(storedBinding(), { model: 'v4.1flash', serviceProfileId: GATEWAY_A.id });
      console.log(`[rebind route] (b) busy host -> 409 AGY_PROFILE_REBIND_HOST_BUSY, pid=${pid} unchanged`);

      // (c) idle host with the flag: closed (`superseded`) BEFORE the write.
      host = { hostId: HOST_ID, state: 'idle', pid };
      const rebound = await rebind(baseUrl, {
        serviceProfileId: GATEWAY_B.id,
        model: 'v4.1flash',
        closeHost: true,
      });
      const reboundBody = await rebound.json() as {
        success?: boolean;
        data?: { model?: string; serviceProfileId?: string; changed?: boolean };
      };
      assert.equal(rebound.status, 200);
      assert.equal(reboundBody.data?.changed, true);
      assert.equal(reboundBody.data?.serviceProfileId, GATEWAY_B.id);
      assert.deepEqual(closeCalls, [{ hostId: HOST_ID, reason: 'superseded' }]);
      assert.deepEqual(
        writesAtClose[0],
        { model: 'v4.1flash', serviceProfileId: GATEWAY_A.id },
        'the close happens before the binding write',
      );
      assert.deepEqual(storedBinding(), {
        model: 'v4.1flash',
        serviceProfileId: GATEWAY_B.id,
      });
      console.log('[rebind route] (c) idle host -> close(superseded) then write, changed=true');

      // (d) no flag with a live host: the original closed-host-only contract.
      assert.equal(
        sessionProfileBindingDb.write(SESSION_ID, {
          model: 'v4.1flash',
          serviceProfileId: GATEWAY_A.id,
        }),
        true,
      );
      closeCalls.length = 0;
      host = { hostId: HOST_ID, state: 'idle', pid };
      const noFlag = await rebind(baseUrl, {
        serviceProfileId: GATEWAY_B.id,
        model: 'v4.1flash',
      });
      const noFlagBody = await noFlag.json() as { error?: { code?: string } };
      assert.equal(noFlag.status, 409);
      assert.equal(noFlagBody.error?.code, 'AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST');
      assert.equal(closeCalls.length, 0, 'without the flag the route never closes a host');
      assert.deepEqual(storedBinding(), { model: 'v4.1flash', serviceProfileId: GATEWAY_A.id });
      console.log('[rebind route] (d) live host without closeHost -> 409 AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST');

      // The implicit official profile is a real offer id too, so a session that
      // never recorded a gateway can be rebound to Google Official by the same
      // route with the same flag.
      assert.equal(
        sessionProfileBindingDb.write(SESSION_ID, {
          model: 'v4.1flash',
          serviceProfileId: GATEWAY_A.id,
        }),
        true,
      );
      host = null;
      const official = await rebind(baseUrl, {
        serviceProfileId: AGY_GOOGLE_OFFICIAL_PROFILE_ID,
        model: 'gemini-4-hydrogen-high',
        closeHost: true,
      });
      assert.equal(official.status, 200, 'the official profile is a valid rebind target');
      assert.deepEqual(storedBinding(), {
        model: 'gemini-4-hydrogen-high',
        serviceProfileId: AGY_GOOGLE_OFFICIAL_PROFILE_ID,
      });
      console.log('[rebind route] (e) official profile -> 200, pair written');
    } finally {
      providerModelsService.getProviderModels = originalGetProviderModels;
      sessionHostManager.liveHostForSession = originalLiveHost;
      sessionHostManager.closeHost = originalCloseHost;
    }
  });
});
