/**
 * Command receipts module — barrel.
 *
 * The ONE public surface of the durable command-fact contract. The later persistence
 * (`durable-command-receipt-repository.ts`), control wiring (`control.send` / `run_get` /
 * peer-delivery) and fault-matrix tasks consume THIS contract; none of them restates the state
 * machine or mints a second delivery identity. The consumed identity is the context-events
 * `SessionDeliveryCorrelation.deliveryId`, recorded here as the receipt's `deliveryId`.
 */
export {
  COMMAND_RECEIPT_STATES,
  LEGAL_TRANSITIONS,
  PROVIDER_OBSERVED_STATES,
  TERMINAL_COMMAND_STATES,
  CommandReceiptContractError,
  acceptCommand,
  applyCommandTransition,
  assertIdentifiersDistinct,
  canAutoReplay,
  classifyCommandOutcome,
  isFailureState,
  isLegalTransition,
  isTerminalState,
  replayPolicy,
  requestAutoReplay,
} from './durable-command-receipt.js';
export type {
  AcceptCommandInput,
  CommandDeliveryBinding,
  CommandEvidenceKind,
  CommandIdentifiers,
  CommandOutcome,
  CommandReceipt,
  CommandReceiptContractErrorCode,
  CommandReceiptEvidence,
  CommandReceiptState,
  CommandReceiptTransition,
  CommandReplayPolicy,
  CommandTransitionInput,
} from './durable-command-receipt.js';
// The control-plane wiring: the ONE write a send makes and the by-identity reads a
// restarted run / peer-delivery check answer from. The transport adapters never write.
export {
  createCommandReceiptReadPort,
  createCommandReceiptSink,
  createDurableCommandReceiptControl,
  projectCommandReceipt,
  readDurableReceiptForMiss,
  withDurableCommandReceipts,
} from './durable-command-receipt-control.js';
export type {
  CommandReceiptControlSeam,
  CommandReceiptIdentityQuery,
  CommandReceiptLookup,
  CommandReceiptReadPort,
  CommandReceiptSink,
  DurableCommandReceiptReading,
} from './durable-command-receipt-control.js';
// The durable persistence seam: drives the contract over the shipped SQLite receipt tables.
export { createDurableCommandReceiptRepository } from './durable-command-receipt-repository.js';
export type {
  AcceptDurableCommandInput,
  AdjudicatePriorBootInput,
  DurableCommandReceiptRepository,
  DurableCommandReceiptRepositoryOptions,
  PriorBootAdjudication,
} from './durable-command-receipt-repository.js';
// The retention SCHEDULE (boot + interval sweep) and the diagnostics reading the settings surface
// reports. The production accessor is the ONE handle, owned in a closure, so the reader and the
// scheduler cannot disagree about the last sweep.
export {
  DEFAULT_COMMAND_RECEIPT_SWEEP_INTERVAL_MS,
  readCommandReceiptRetentionDiagnostics,
  startCommandReceiptRetention,
  startProductionCommandReceiptRetention,
} from './durable-command-receipt-retention.js';
export type {
  CommandReceiptRetention,
  CommandReceiptRetentionDiagnostics,
  CommandReceiptRetentionOptions,
  CommandReceiptRetentionSource,
  CommandReceiptSweepOutcome,
} from './durable-command-receipt-retention.js';
