/**
 * Observation persistence subpackage — the public surface of `modules/database/repositories/observation`.
 *
 * The observation feature module and the durable command-receipt repository read these tables
 * through THIS barrel rather than by deep-importing a leaf file, so the table shapes stay inside
 * the database module. `modules/database/index.ts` continues to re-export the same objects for the
 * consumers it already serves; adding the barrel does not move or duplicate a reading.
 */
export { durableCommandReceiptDb } from './durable-command-receipt.db.js';
export type {
  AppendCommandReceiptTransitionInput,
  CommandReceiptRow,
  CommandReceiptSnapshot,
  CommandReceiptTransitionRow,
  InsertAcceptedCommandReceiptInput,
} from './durable-command-receipt.db.js';
export { mcpAuditLogDb } from './mcp-audit-log.db.js';
export type { InsertMcpAuditLogInput, McpAuditLogRow } from './mcp-audit-log.db.js';
export { observationDb } from './observation.repository.js';
export { scanStateDb } from './scan-state.db.js';
