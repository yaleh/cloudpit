/**
 * Best-effort connector shutdown report (M2-2).
 *
 * `POST /instances/{id}/disconnect` answers 204 on success, but it is explicitly
 * best effort in the frozen contract: the instance is not revoked, and no local
 * shutdown may depend on it. The function built here therefore never rejects,
 * never takes longer than `timeoutMs` (even when a fetch implementation ignores
 * the abort signal), and carries the instance secret only in the Authorization
 * header — never in the URL or a log line.
 *
 * Leaf module: node builtins only.
 */
export const CONNECTOR_API_VERSION = 1;
export const CONNECTOR_VERSION_HEADER = 'Connector-API-Version';
export const REDACTED = '[REDACTED]';

export type CloudflaredDisconnectResult = {
  readonly ok: boolean;
  readonly status: number | null;
  readonly error: string | null;
};

export type CloudflaredDisconnectOptions = {
  baseUrl: string;
  instanceId: string;
  instanceSecret: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  reason?: 'user_requested' | 'shutdown' | 'error';
};

/** Replace every exact occurrence of a secret with `[REDACTED]`. */
export function redactCloudflaredSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  for (const secret of secrets) {
    if (secret.length > 0) output = output.split(secret).join(REDACTED);
  }
  return output;
}

/**
 * Build the best-effort shutdown report. Every failure (non-2xx, network
 * error, abort, a fetch that never settles) becomes an `ok:false` value and
 * cannot outlive `timeoutMs`.
 */
export function createCloudflaredDisconnect(
  options: CloudflaredDisconnectOptions,
): () => Promise<CloudflaredDisconnectResult> {
  const requestFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 2000;
  const tail = `/instances/${encodeURIComponent(options.instanceId)}/disconnect`;
  const url = `${options.baseUrl.replace(/\/+$/, '')}${tail}`;
  return async () => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (async (): Promise<CloudflaredDisconnectResult> => {
      try {
        const response = await requestFetch(url, {
          method: 'POST',
          headers: {
            [CONNECTOR_VERSION_HEADER]: String(CONNECTOR_API_VERSION),
            authorization: `Bearer ${options.instanceSecret}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ reason: options.reason ?? 'shutdown' }),
          signal: controller.signal,
        });
        return { ok: response.status === 204 || response.ok, status: response.status, error: null };
      } catch (error) {
        return {
          ok: false,
          status: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();
    const timeout = new Promise<CloudflaredDisconnectResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ ok: false, status: null, error: `disconnect timed out after ${timeoutMs} ms` });
      }, timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([attempt, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
