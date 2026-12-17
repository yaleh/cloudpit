#!/usr/bin/env node
// The bootstrap MUST be a bare side-effect import: an unused named import is elided by
// tsc (gap-server-bootstrap-import-elision), and a static import is evaluated before this
// module's body — so everything below necessarily evaluates after it.
import './load-env.js';

// The resolved inputs travel through the port that import installed. Install the database
// path BEFORE the composition root's static imports evaluate (the auth module opens the
// connection while it evaluates), then hand control to the root.
const { readServerBootstrap, installServerBootstrap } = await import('./shared/ports/server-bootstrap.port.js');
const { installDatabasePath } = await import('./modules/database/core/index.js');
const bootstrap = readServerBootstrap();
installDatabasePath(bootstrap.databasePath);

// REMOTE ACCESS BOOT POSTURE. The persisted public origin is applied BEFORE the
// composition root's static imports evaluate: the MCP OAuth metadata gate reads
// `PUBLIC_BASE_URL` while that graph evaluates, and a disabled posture must leave
// the environment untouched. `HOST` was already read by `load-env.ts`, so the
// loopback bind (the tunnel, not the LAN, is the exposure surface) travels
// through a re-installed bootstrap instead of a second environment reader.
const { dirname } = await import('node:path');
const { applyPersistedRemoteAccessAtBoot } = await import(
  './modules/cloud/remote-origin.service.js'
);
const remoteAccess = applyPersistedRemoteAccessAtBoot({
  dataDir: dirname(bootstrap.databasePath),
  env: process.env,
  bootstrapHost: bootstrap.host,
});
for (const problem of remoteAccess.problems) {
  console.warn(`[WARN] Remote access: ${problem}`);
}
if (remoteAccess.bindHost !== bootstrap.host) {
  installServerBootstrap({ ...bootstrap, host: remoteAccess.bindHost });
}

const { main } = await import('./main.js');
await main();
