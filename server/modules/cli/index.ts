// createCliApplication: used by the CLI executable to obtain the fully wired command application.
export { createCliApplication } from './cli.module.js';
// createConnectorInstallCommand: `cloudpit connector install-cloudflared`, the
// non-interactive pinned-binary installer shell.
export { createConnectorInstallCommand } from './connector-install.command.js';
// The asset-path store is the SQLite-backed surface other modules (and their criteria)
// exercise directly; exporting it here keeps cross-module imports on the barrel.
export { createAppAssetPathStore } from './asset-migration-store.js';
// The hub-address normalizer the connector command uses; exported through the
// barrel so another module's criterion can prove the CLI re-export matches the
// shared model instead of deep-importing this module.
export { resolveHubBaseUrl } from './connector.config.js';
