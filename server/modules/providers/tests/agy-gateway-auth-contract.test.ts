/**
 * agy provider — native ACP gateway authentication contract (agy 1.5.26).
 *
 * The contract has three parts, all of them native CLI facts that the shipping
 * app does NOT implement yet:
 *
 *   1. `initialize` does not advertise a `gateway` auth method, yet an explicit
 *      `authenticate({methodId: "gateway"})` is accepted once the child process
 *      was started with `AGY_ACP_ENABLE_GATEWAY_AUTH=1`; without the flag the
 *      same call answers `-32602 Unsupported auth method: "gateway"`.
 *   2. after that authentication, `session/new` advertises a SERVICE-SPECIFIC
 *      catalog read from the gateway (19 models on this host, `v4.1flash`
 *      included, default `qwen3.8-omni-flash`) and `session/set_model` accepts
 *      a gateway model id. On a plain, unauthenticated connection the catalog
 *      is the four built-in models and the same id is rejected.
 *   3. that native capability is distinct from the provider's lifecycle
 *      declaration: agy stays resident-only with custom rows disabled. Nothing
 *      in the capability row widens because a gateway can list models.
 *
 * The gateway legs are driven through the real `AgyAcpConnection` envelope and
 * an in-test transport, so the suite needs no gateway, no credentials and no
 * `agy` binary. The measured native readings (2026-12-08, agy 1.5.26) that
 * justified this contract live in
 * `docs/proposals/agy-provider-integration.md` §9; the file pins that section's
 * presence and that the two affected resident-only tests are version-scoped.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-gateway-auth-contract.test.ts
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// The provider services read their environment at module load, as in the
// sibling agy criteria.
process.env.JWT_SECRET ??= 'agy-gateway-auth-contract-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyAcpConnection } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-connection.js'
);
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);

type Frame = {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
};

/** The four built-in ids the plain ACP route advertises (measured on 1.5.25/1.5.26). */
const BUILTIN_MODEL_IDS = [
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-low',
];

/** The local gateway's `/v1/models` catalog, verbatim (19 ids, 2026-12-08). */
const GATEWAY_MODEL_IDS = [
  'glm-5.2',
  'glm-5.3',
  'gpt-5.5',
  'gpt-5.6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6-luna',
  'gpt-6-sol',
  'qwen3.8-flash',
  'qwen3.8-max',
  'qwen3.8-omni-flash',
  'v4.1flash',
  'v4.1flash-anthropic',
  'v4.1flash-tc',
  'v4.1flash-tc-anthropic',
  'v4pro',
  'v4pro-anthropic',
];

/** The authMethods a 1.5.26 `initialize` result carries; `gateway` is absent. */
const ADVERTISED_AUTH_METHOD_IDS = [
  'oauth-personal',
  'oauth-business',
  'gemini-api-key',
  'agent-platform',
];

/**
 * A 1.5.26 agent stand-in at the JSON-RPC envelope level.
 *
 * `gatewayEnabled` models the child environment: only when the process was
 * started with `AGY_ACP_ENABLE_GATEWAY_AUTH=1` does the explicit gateway
 * authentication succeed and the catalog become service-specific.
 */
function createAgentTransport(options: { gatewayEnabled: boolean }): {
  transport: {
    pid: number;
    write(frame: string): void;
    onMessage(handler: (line: string) => void): void;
    onExit(handler: (reason: string) => void): void;
    isAlive(): boolean;
    terminate(): Promise<void>;
  };
  written: Frame[];
} {
  const written: Frame[] = [];
  let authenticatedGateway = false;
  let messageHandler: ((line: string) => void) | null = null;
  let alive = true;

  const emit = (frame: Frame): void => {
    queueMicrotask(() => messageHandler?.(JSON.stringify(frame)));
  };
  const reply = (id: Frame['id'], result: unknown): void => {
    emit({ jsonrpc: '2.0', id, result });
  };
  const fail = (id: Frame['id'], code: number, message: string): void => {
    emit({ jsonrpc: '2.0', id, error: { code, message } });
  };

  return {
    written,
    transport: {
      pid: 918_001,
      write(raw: string): void {
        const frame = JSON.parse(raw) as Frame;
        written.push(frame);
        switch (frame.method) {
          case 'initialize':
            reply(frame.id, {
              protocolVersion: 1,
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.26' },
              authMethods: ADVERTISED_AUTH_METHOD_IDS.map((id) => ({
                id,
                name: id,
                description: id,
              })),
              agentCapabilities: {
                loadSession: true,
                sessionCapabilities: { load: {}, list: {}, close: {} },
              },
            });
            return;
          case 'authenticate': {
            const methodId = frame.params?.methodId;
            if (methodId !== 'gateway') {
              fail(frame.id, -32602, `Unsupported auth method: "${String(methodId)}"`);
              return;
            }
            if (!options.gatewayEnabled) {
              fail(frame.id, -32602, 'Unsupported auth method: "gateway"');
              return;
            }
            authenticatedGateway = true;
            reply(frame.id, { mode: 'gateway' });
            return;
          }
          case 'session/new': {
            const ids = authenticatedGateway ? GATEWAY_MODEL_IDS : BUILTIN_MODEL_IDS;
            reply(frame.id, {
              sessionId: 'gateway-contract-session',
              models: {
                availableModels: ids.map((modelId) => ({ modelId, name: modelId })),
                currentModelId: authenticatedGateway
                  ? 'qwen3.8-omni-flash'
                  : 'gemini-4-hydrogen-high',
              },
              modes: { currentModeId: 'default', availableModes: [] },
            });
            return;
          }
          case 'session/set_model': {
            const ids = authenticatedGateway ? GATEWAY_MODEL_IDS : BUILTIN_MODEL_IDS;
            const requested = String(frame.params?.modelId ?? '');
            if (!ids.includes(requested)) {
              fail(frame.id, -32602, `Unknown model ID: ${requested}`);
              return;
            }
            reply(frame.id, {});
            return;
          }
          case 'session/prompt': {
            emit({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: frame.params?.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'GATEWAY_PONG' },
                },
              },
            });
            reply(frame.id, { stopReason: 'end_turn' });
            return;
          }
          case 'session/close':
            reply(frame.id, {});
            return;
          default:
            fail(frame.id, -32601, `Method not found: ${String(frame.method)}`);
        }
      },
      onMessage(handler): void {
        messageHandler = handler;
      },
      onExit(): void {},
      isAlive(): boolean {
        return alive;
      },
      async terminate(): Promise<void> {
        alive = false;
      },
    },
  };
}

function connectionFor(options: { gatewayEnabled: boolean }): {
  connection: InstanceType<typeof AgyAcpConnection>;
  written: Frame[];
} {
  const { transport, written } = createAgentTransport(options);
  return { connection: new AgyAcpConnection({ createTransport: () => transport }), written };
}

test('(a) the gateway method is callable though initialize does not advertise it', async () => {
  const { connection, written } = connectionFor({ gatewayEnabled: true });
  try {
    const init = (await connection.initialize()) as {
      agentInfo?: { version?: string };
      authMethods?: Array<{ id: string }>;
    };
    assert.equal(init.agentInfo?.version, '1.5.26');
    const advertised = (init.authMethods ?? []).map((method) => method.id);
    assert.deepEqual(advertised, ADVERTISED_AUTH_METHOD_IDS);
    assert.equal(
      advertised.includes('gateway'),
      false,
      'capability discovery does not list the method the client must call explicitly',
    );

    const authenticated = await connection.request('authenticate', { methodId: 'gateway' });
    assert.deepEqual(authenticated, { mode: 'gateway' });

    const authenticateFrame = written.find((frame) => frame.method === 'authenticate');
    assert.ok(authenticateFrame, 'authenticate must be sent as an explicit request');
    assert.deepEqual(
      authenticateFrame.params,
      { methodId: 'gateway' },
      'the child-environment route carries no secret in the request body',
    );
  } finally {
    await connection.close();
  }
});

test('(b) without the gateway flag the same explicit call is refused', async () => {
  const { connection } = connectionFor({ gatewayEnabled: false });
  try {
    await connection.initialize();
    await assert.rejects(
      () => connection.request('authenticate', { methodId: 'gateway' }),
      (error: unknown) => /Unsupported auth method: "gateway"/.test(String((error as Error).message)),
      'the flag gates the method: no enable flag means -32602',
    );
  } finally {
    await connection.close();
  }
});

test('(c) gateway auth exposes a service-specific catalog and set_model selects from it', async () => {
  const { connection } = connectionFor({ gatewayEnabled: true });
  try {
    await connection.initialize();
    await connection.request('authenticate', { methodId: 'gateway' });
    const session = (await connection.request('session/new', {
      cwd: '/tmp',
      mcpServers: [],
    })) as {
      sessionId: string;
      models: { availableModels: Array<{ modelId: string }>; currentModelId: string };
    };

    const ids = session.models.availableModels.map((model) => model.modelId);
    assert.deepEqual(ids, GATEWAY_MODEL_IDS, 'the catalog is the gateway service catalog, not the built-ins');
    assert.equal(ids.length, 19);
    assert.ok(ids.includes('v4.1flash'), 'the gateway model the app would bind must be advertised');
    assert.equal(session.models.currentModelId, 'qwen3.8-omni-flash');

    const selected = await connection.request('session/set_model', {
      sessionId: session.sessionId,
      modelId: 'v4.1flash',
    });
    assert.deepEqual(selected, {}, 'a gateway model id must be accepted after gateway authentication');
  } finally {
    await connection.close();
  }
});

test('(d) the plain route keeps the built-in catalog and rejects a gateway model id', async () => {
  const { connection } = connectionFor({ gatewayEnabled: false });
  try {
    await connection.initialize();
    const session = (await connection.request('session/new', {
      cwd: '/tmp',
      mcpServers: [],
    })) as {
      sessionId: string;
      models: { availableModels: Array<{ modelId: string }>; currentModelId: string };
    };

    assert.deepEqual(
      session.models.availableModels.map((model) => model.modelId),
      BUILTIN_MODEL_IDS,
      'an unauthenticated connection still advertises only the built-in models',
    );
    assert.equal(session.models.currentModelId, 'gemini-4-hydrogen-high');
    await assert.rejects(
      () => connection.request('session/set_model', {
        sessionId: session.sessionId,
        modelId: 'v4.1flash',
      }),
      (error: unknown) => /Unknown model ID: v4\.1flash/.test(String((error as Error).message)),
      'the plain route still answers -32602 for the gateway id',
    );
  } finally {
    await connection.close();
  }
});

test('(e) the resident-only capability row is independent of the native gateway catalog', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.deepEqual([...row.lifecycleModes], ['resident'], 'gateway auth is not a lifecycle mode');
  assert.equal(row.defaultLifecycleMode, 'resident', 'the resident default is unchanged');
  assert.equal(
    row.supportsCustomModels,
    false,
    'a native gateway catalog does not let the app persist custom model rows',
  );
  assert.deepEqual(providerCapabilitiesService.resolveLifecycleModes('agy'), ['resident']);

  // Gateway model offers and process permission policy stay outside the
  // provider capability row: they do not change resident lifecycle semantics.
  const declaration = JSON.stringify(row);
  assert.equal(declaration.includes('gateway'), false);
  assert.equal(declaration.includes('v4.1flash'), false);
});

test('(f) the contract document records the 1.5.26 native evidence and no blanket claim', async () => {
  const documentPath = fileURLToPath(
    new URL('../../../../docs/proposals/agy-provider-integration.md', import.meta.url),
  );
  const document = await readFile(documentPath, 'utf8');

  assert.match(document, /agy 1\.5\.26/, 'the gateway evidence must name its version');
  assert.match(
    document,
    /authenticate\(\{methodId: "gateway"\}\)/,
    'the explicit gateway authentication must be documented',
  );
  assert.match(document, /service-specific/, 'the resulting catalog must be named as service-specific');
  assert.match(document, /session\/load/, 'the cross-profile restore evidence must be recorded');
  assert.match(document, /shipping app implements named gateway profiles/);
  assert.match(document, /不再用 `agy acp --dangerously-skip-permissions` 启动/);
  assert.match(document, /session\/set_mode/, 'the resident mode policy must be documented');
  assert.match(document, /AGY_ACP_PROMPT_TIMEOUT_MS/);
  assert.match(document, /lifecycleModes: \["resident"\]/, 'the resident-only decision must stay explicit');
  assert.match(document, /v4\.1flash/, 'the measured gateway model id must appear');

  // The two affected resident-only criteria carry the route/version scoping.
  for (const file of ['agy-resident-only.test.ts', 'agy-resident-acp.test.ts']) {
    const text = await readFile(
      fileURLToPath(new URL(`./${file}`, import.meta.url)),
      'utf8',
    );
    assert.match(text, /1\.5\.26/, `${file} must name the version whose route it distinguishes`);
    assert.match(text, /gateway/i, `${file} must name the native gateway route`);
    assert.match(text, /resident/i, `${file} must keep the resident lifecycle explicit`);
  }
});
