/**
 * Sessions subpackage barrel — the Claude history reader, its transcript parser
 * and the token-usage reader.
 *
 * Dependency direction: `sessions/` imports the package's `lifecycle/` leaves and
 * the shared provider services; nothing here imports the package root back. The
 * root keeps compatibility barrels at the historical `claude-sessions.provider.ts`
 * and `claude-token-usage.provider.ts` paths.
 */
export { ClaudeSessionsProvider } from './claude-sessions.provider.js';
export { getClaudeTranscriptParseBytes } from './transcript.js';
