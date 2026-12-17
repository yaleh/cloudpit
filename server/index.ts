#!/usr/bin/env node
// The bootstrap MUST be a bare side-effect import: an unused named import is elided by
// tsc (gap-server-bootstrap-import-elision), and a static import is evaluated before this
// module's body — so everything below necessarily evaluates after it.
import './load-env.js';

// The resolved inputs travel through the port that import installed. Install the database
// path BEFORE the composition root's static imports evaluate (the auth module opens the
// connection while it evaluates), then apply the persisted remote-access posture
// (`PUBLIC_BASE_URL` / `TRUST_PROXY` / the loopback bind), then hand control to the root.
const { readServerBootstrap } = await import('./shared/ports/server-bootstrap.port.js');
const { installDatabasePath } = await import('./modules/database/core/index.js');
const bootstrap = readServerBootstrap();
installDatabasePath(bootstrap.databasePath);
const { applyRemoteAccessBootPosture } = await import('./modules/cloud/remote-access-boot.js');
applyRemoteAccessBootPosture(bootstrap);

const { main } = await import('./main.js');
await main();
