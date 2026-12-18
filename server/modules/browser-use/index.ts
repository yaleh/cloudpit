/**
 * The Browser Use MCP stdio entrypoint now lives in `modules/cli` (it is the `cloudcli
 * browser-use-mcp` subcommand's implementation). It is NOT re-exported here on purpose: this
 * module may not import the CLI module, because the server root imports this module and the CLI
 * module imports the root bootstrap — re-exporting the entry would close that cycle again.
 */
// getBrowserUseRuntime: used by Browser Use services and environment-mode regression coverage.
export { getBrowserUseRuntime } from './browser-use-runtime.js';
// browserUseRoutes: the router the shared-instance entry gate mounts; the proxy/file/
// terminal criterion drives it to prove Reader refusal happens before the service.
export { default as browserUseRoutes } from './browser-use.routes.js';
// The MCP registration name and the cleanup set: exported from a dependency-free leaf so the
// Cloudpit runtime criterion can assert an uninstall removes exactly the current name without
// importing the service (and its database/provider singletons) through the barrel.
export {
  MCP_SERVER_NAME,
  mcpServerNamesToRemove,
} from './mcp-server-names.js';
