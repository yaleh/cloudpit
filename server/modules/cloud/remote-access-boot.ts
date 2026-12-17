/**
 * The remote-access BOOT POSTURE, applied before the composition root evaluates.
 *
 * `server/index.ts` must stay a ≤20-line stub (see `cloudpit-runtime-flip.test.ts`'s
 * explicit-bootstrap arm), so the multi-line posture lives here: read the persisted
 * record, apply `PUBLIC_BASE_URL` / `TRUST_PROXY=1` / the loopback `HOST`, and
 * re-install the bootstrap with the loopback bind address. The MCP OAuth metadata
 * gate reads `PUBLIC_BASE_URL` while the composition graph evaluates, so this MUST
 * run before `./main.js` is imported.
 */
import { dirname } from 'node:path';

import {
  installServerBootstrap,
  type ServerBootstrap,
} from '@/shared/ports/server-bootstrap.port.js';

import { applyPersistedRemoteAccessAtBoot } from './remote-origin.service.js';

/** Applies the persisted remote-access record to `process.env` and the bootstrap port. */
export function applyRemoteAccessBootPosture(bootstrap: ServerBootstrap): void {
  const reading = applyPersistedRemoteAccessAtBoot({
    dataDir: dirname(bootstrap.databasePath),
    env: process.env,
    bootstrapHost: bootstrap.host,
  });
  for (const problem of reading.problems) {
    console.warn(`[WARN] Remote access: ${problem}`);
  }
  if (reading.bindHost !== bootstrap.host) {
    installServerBootstrap({ ...bootstrap, host: reading.bindHost });
  }
}
