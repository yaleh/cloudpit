/**
 * The Realtime upstream address THIS connection should dial, or `undefined` for the deployment's
 * own default endpoint.
 *
 * TWO SOURCES, ONE PRECEDENCE. `VOICE_REALTIME_ENDPOINT` is the original criterion-only override:
 * a fixed address a deployment can spell. `VOICE_REALTIME_ENDPOINT_FILE` names a file whose
 * contents are the address, and it exists because a FIXED address has a bind-order defect when the
 * stand-in lives in the test process (AC-323, 2026-12-09): the run used to derive a candidate port,
 * probe it by binding and immediately releasing it, and hand the number to a spec that bound it
 * seconds later. In the gap between release and bind the number belonged to nobody, and a busy host
 * could hand it to an unrelated listener — the spec then died in its own `beforeAll` with
 * `EADDRINUSE`. Publishing through a FILE lets the spec bind first (the kernel assigns the port to
 * a listening socket the spec keeps) and only then write the address the server reads, so the
 * number is never "chosen then released".
 *
 * READ PER CONNECTION. The caller ({@link buildVoiceRealtimeSeams} in `server/index.ts`) assembles
 * the seams once per browser connection, so reading the file here — rather than at server start-up
 * — is what lets a spec publish a different address for each spec file in the same run. The file is
 * tiny and written once per spec; the read is not on any audio path.
 *
 * CRITERION-ONLY, exactly like the fixed variable: an unset file variable is the shipped state for
 * every real deployment, and an unreadable or empty file resolves to `undefined` — which is how the
 * transport's own "no endpoint, no credential" guard stays closed rather than dialling the cloud.
 */
import { readFileSync } from 'node:fs';

/** The fixed criterion-only endpoint override. Non-empty wins over the file source. */
export const VOICE_REALTIME_ENDPOINT_ENV = 'VOICE_REALTIME_ENDPOINT';

/** Names a file holding the endpoint address, written by the spec AFTER its listener is bound. */
export const VOICE_REALTIME_ENDPOINT_FILE_ENV = 'VOICE_REALTIME_ENDPOINT_FILE';

/**
 * Resolve this connection's upstream endpoint.
 *
 * A non-empty {@link VOICE_REALTIME_ENDPOINT_ENV} is returned verbatim (the pre-AC-323 behaviour).
 * Otherwise the file named by {@link VOICE_REALTIME_ENDPOINT_FILE_ENV} is read fresh: its trimmed
 * contents are the address. A missing variable, an unreadable file or a blank file is `undefined`,
 * so a run that has not bound-and-published yet falls back to the guard rather than to the network.
 */
export const resolveVoiceRealtimeEndpoint = (
    env: NodeJS.ProcessEnv = process.env,
): string | undefined => {
    const direct = (env[VOICE_REALTIME_ENDPOINT_ENV] ?? '').trim();
    if (direct !== '') return direct;
    const endpointFile = (env[VOICE_REALTIME_ENDPOINT_FILE_ENV] ?? '').trim();
    if (endpointFile === '') return undefined;
    try {
        const published = readFileSync(endpointFile, 'utf8').trim();
        return published === '' ? undefined : published;
    } catch {
        return undefined;
    }
};
