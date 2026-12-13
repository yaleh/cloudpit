/**
 * One-shot discovery of CodeBuddy's runtime model catalog.
 *
 * WHY THIS EXISTS. The 17 built-in models are advertised by the CLI in the
 * `models.availableModels` block of a `session/new` (or `session/load`) reply.
 * The resident host only opens a conversation on the first prompt, so a server
 * process that has not run a CodeBuddy turn yet serves the single measured
 * fallback row — and a restart wipes the in-memory catalog. The picker's refresh
 * path therefore had nothing to refresh. This probe asks the CLI the same
 * question the host asks, without a user turn:
 *
 *   codebuddy --acp → initialize → session/new → models.availableModels → close
 *
 * The probe is deliberately NOT a static model table: it is a live reading, and
 * every reply can replace the previous one. It runs in an empty temporary
 * directory with `--no-session-persistence`, so it leaves no transcript behind
 * (measured 2026-12-13: 17 rows in ~1.85 s, no files under the cwd or
 * `~/.codebuddy`). It never sends a prompt, so it consumes no model quota.
 *
 * WHO WIRES IT. Only a server entry point does (`codebuddy.provider.ts` checks
 * {@link isCodebuddyProbeEntry}); a unit test that constructs the provider or
 * imports the registry from `node --test` must never spawn a CLI. The facet's
 * cold-read warm and the HTTP `?refresh=1` path both call the same injected
 * probe, with single-flight and a TTL owned by the facet.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CodebuddyAcpConnection,
  type CodebuddyAcpLaunch,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';

export type CodebuddyCatalogProbeOptions = {
  /** The launch facts the host uses (at least the resolved env); cwd is overridden. */
  launch?: CodebuddyAcpLaunch;
  /** Ceiling for each of `initialize` and `session/new`; defaults to 15 s. */
  timeoutMs?: number;
};

/** The prefix of the empty directory the probe runs in. */
const PROBE_DIRECTORY_PREFIX = 'cloudpit-codebuddy-catalog-';

/**
 * Whether this process is a server entry point (the only place the probe is
 * wired). Tests run under `node --test`, whose `argv[1]` is the test file, and
 * the CLI's own entry is `cli.js`; neither matches.
 */
export function isCodebuddyProbeEntry(argv1: string | undefined = process.argv[1]): boolean {
  if (typeof argv1 !== 'string' || argv1 === '') {
    return false;
  }
  const normalized = argv1.replace(/\\/g, '/');
  return normalized === 'server/index.ts'
    || normalized.endsWith('/server/index.ts')
    || normalized === 'dist-server/server/index.js'
    || normalized.endsWith('/dist-server/server/index.js');
}

/** The number of rows a `models` block advertises; 0 for a malformed or absent block. */
export function countAdvertisedModels(models: unknown): number {
  if (models === null || typeof models !== 'object') {
    return 0;
  }
  const availableModels = (models as { availableModels?: unknown }).availableModels;
  return Array.isArray(availableModels) ? availableModels.length : 0;
}

/** Reads the `models` block out of a `session/new` reply. */
function readModelsBlock(result: unknown): unknown {
  if (result === null || typeof result !== 'object') {
    return null;
  }
  const models = (result as { models?: unknown }).models;
  return models ?? null;
}

/**
 * Runs one disposable ACP conversation and returns the `models` block it
 * advertised. Throws when the runtime did not advertise any model, so a
 * half-configured CLI cannot silently clear a previously recorded catalog.
 */
export async function probeCodebuddyCatalog(
  options: CodebuddyCatalogProbeOptions = {},
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const launch = options.launch ?? {};
  const cwd = mkdtempSync(path.join(os.tmpdir(), PROBE_DIRECTORY_PREFIX));
  const args = [...(launch.args ?? ['--acp'])];
  for (const arg of ['--acp', '--no-session-persistence']) {
    if (!args.includes(arg)) {
      args.push(arg);
    }
  }

  const startedAt = Date.now();
  const connection = new CodebuddyAcpConnection({
    launch: { ...launch, args, cwd },
    requestTimeoutMs: timeoutMs,
  });
  try {
    await connection.initialize();
    const result = await connection.request(
      'session/new',
      { cwd, mcpServers: [] },
      timeoutMs,
    );
    const models = readModelsBlock(result);
    const count = countAdvertisedModels(models);
    if (count === 0) {
      throw new Error('session/new answered without availableModels');
    }
    console.log(
      `[codebuddy-models] probe source=catalog-probe models=${count} ` +
        `durationMs=${Date.now() - startedAt}`,
    );
    return models;
  } finally {
    await connection.close().catch(() => undefined);
    try {
      rmSync(cwd, { recursive: true, force: true });
    } catch {
      // The probe's answer is the reading; a leftover empty directory is not.
    }
  }
}
