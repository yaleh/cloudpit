/**
 * The model-initiated interrupt's two outcomes, moved out of `voice-realtime-instructions.ts` by the
 * 2026-12-09 god-package split of `modules/voice-realtime/connection`.
 *
 * WHY THIS LEAF EXISTS. The trunk subpackage (`connection/trunk/`) names this type and must not
 * import its parent (`connection/`), which imports the trunk back. `voice-realtime-instructions.ts`
 * imports and re-exports it, so every existing import path resolves unchanged.
 *
 * PURITY. Type declarations only; no runtime code.
 */

/** Why a model-initiated interrupt does or does not run — the two outcomes the FENCE can produce. */
export type ModelInterruptDecision = 'abort' | 'covered';
