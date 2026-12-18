/**
 * The Browser Use MCP stdio entrypoint now lives in `modules/cli` (it is the `cloudcli
 * browser-use-mcp` subcommand's implementation). It is NOT re-exported here on purpose: this
 * module may not import the CLI module, because the server root imports this module and the CLI
 * module imports the root bootstrap — re-exporting the entry would close that cycle again.
 */
// getBrowserUseRuntime: used by Browser Use services and environment-mode regression coverage.
export { getBrowserUseRuntime } from './browser-use-runtime.js';
// ⛔ `browserUseRoutes` is deliberately NOT re-exported here: evaluating the router
// pulls the browser-use service into the provider graph, and the CLI's CJS fixture
// cannot load `@openai/codex-sdk` through it (mcp-server-names.ts documents the same
// constraint). The proxy/file/terminal criterion imports the router by its leaf path
// with a boundaries suppression instead.
// The MCP registration name and the cleanup set: exported from a dependency-free leaf so the
// Cloudpit runtime criterion can assert an uninstall removes exactly the current name without
// importing the service (and its database/provider singletons) through the barrel.
export {
  MCP_SERVER_NAME,
  mcpServerNamesToRemove,
} from './mcp-server-names.js';
