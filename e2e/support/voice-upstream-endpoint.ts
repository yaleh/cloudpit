/**
 * Bind-first publication of a voice criterion's stand-in upstream address (AC-323).
 *
 * WHY A FILE AND NOT A NUMBER. `playwright.config.ts` evaluates synchronously and cannot hand a
 * socket to a spec, so the run used to derive a candidate port, probe it by binding and releasing
 * it, and publish the NUMBER for the spec to bind seconds later. Between release and bind that
 * number belonged to nobody; on a busy host an unrelated listener could take it, and the spec died
 * in `beforeAll` with `listen EADDRINUSE: address already in use 127.0.0.1:26522` (2026-12-09).
 *
 * The fix is ordering, not a wider range: the spec starts its listener FIRST on port 0 (the kernel
 * assigns the port to a socket the spec keeps bound for the whole spec), then writes the address it
 * was actually given into this file. The app server reads the file per connection
 * (`resolveVoiceRealtimeEndpoint` in `server/modules/voice-realtime`), so each serial spec file in
 * the same run publishes its own address without a restart. The number never exists unowned.
 *
 * A run with no voice selection has no file variable, and these helpers are never called.
 */
import { readFileSync, writeFileSync } from 'node:fs';

/** The path `playwright.config.ts` publishes (and the server reads) for this run. */
export const VOICE_UPSTREAM_ENDPOINT_FILE_ENV = 'QUAY_E2E_VOICE_ENDPOINT_FILE';

const endpointFilePath = (): string => {
  const file = process.env[VOICE_UPSTREAM_ENDPOINT_FILE_ENV];
  if (file === undefined || file.trim() === '') {
    throw new Error(
      'playwright.config.ts must publish QUAY_E2E_VOICE_ENDPOINT_FILE for this selection',
    );
  }
  return file;
};

/**
 * Publish the address of a listener that is ALREADY bound, and return it.
 *
 * Call this only after the upstream's promise resolved (its `listening` event fired): the value
 * must be the port the kernel actually assigned, never a port that was merely probed free.
 */
export function publishVoiceUpstreamEndpoint(port: number): string {
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`the stand-in upstream must be listening before its address is published (got port ${port})`);
  }
  const endpoint = `ws://127.0.0.1:${port}`;
  writeFileSync(endpointFilePath(), `${endpoint}\n`, 'utf8');
  // On the run's captured stdout, like the server/client pair: a criterion's record must name the
  // port the stand-in ACTUALLY held, and a red recorded from this run can be read back as "which
  // number did the spec get from the kernel" rather than inferred from a probe that never bound.
  console.log(`[e2e] voice upstream bound ${endpoint} (published to ${endpointFilePath()})`);
  return endpoint;
}

/** The address most recently published for this run — the one the app server will dial. */
export function readVoiceUpstreamEndpoint(): string {
  const endpoint = readFileSync(endpointFilePath(), 'utf8').trim();
  if (endpoint === '') {
    throw new Error(`${endpointFilePath()} is empty; the spec must bind its upstream before the page dials it`);
  }
  return endpoint;
}

/** The `host:port` form of the published address (what an upstream sees as the dial's `Host`). */
export function readVoiceUpstreamHost(): string {
  return new URL(readVoiceUpstreamEndpoint()).host;
}
