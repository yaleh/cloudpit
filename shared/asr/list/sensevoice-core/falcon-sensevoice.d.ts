/**
 * Local type surface for the OPTIONAL cross-project engine package
 * `@falcon/sensevoice` (the Apache-2.0 package built in the sibling `falcon`
 * repository, consumed here as GOAL-065 P5 / AC-520).
 *
 * WHY THIS FILE EXISTS. `@falcon/sensevoice` is not published and is not a
 * dependency of this repository: widening `package.json` with a `file:`
 * dependency would not resolve from an isolated worktree, and a published
 * version does not exist to pin. The adapter still has to be visible to BOTH
 * compiler configurations (`tsconfig.json` and `server/tsconfig.json` compile
 * `shared/`), so the surface it consumes is declared here instead of being
 * erased from the program. Declaring the types is not a bypass: `index.ts`
 * continues to import the engine at CALL time (inside `installSenseVoiceCore`),
 * and the adapter still typechecks against the symbols it really uses.
 *
 * Keep this surface equal to the real package's `./node-production` export
 * (`dist/node/src/production_engine.d.ts`). Only the members this repository
 * consumes are declared; an unrelated member added to the package does not
 * belong here, and a member's shape changing there must change here too.
 */
declare module '@falcon/sensevoice/node-production' {
  /** Precisions the Node runtime may load (`fp16` is a browser/WebGPU mode). */
  export type SenseVoiceModelPrecision = 'int8' | 'fp32';

  /** Providers the Node runtime may request (`onnxruntime-node`). */
  export type SenseVoiceProvider = 'cpu' | 'cuda';

  /** One transcribed token, as the engine reports it. */
  export interface SenseVoiceToken {
    text: string;
    confidence: number;
    startMs: number;
  }

  /** The result shape the engine returns. Only the fields this repo reads are declared. */
  export interface SenseVoiceResult {
    text: string;
    tokens: SenseVoiceToken[];
  }

  /** Options for `loadProductionEngine`. */
  export interface ProductionEngineOptions {
    /** Absolute path to a `falcon-sensevoice-model-manifest/v1` file. */
    manifestPath: string;
    /** Providers to request, in order. Defaults to `['cpu']`. */
    providers?: readonly SenseVoiceProvider[];
    precision?: SenseVoiceModelPrecision;
    intraOpNumThreads?: number;
    interOpNumThreads?: number;
    /** Re-verify model/tokens bytes + SHA before creating the session (default true). */
    verifyFiles?: boolean;
    /** Absolute model/tokens paths override the manifest entries (used for negative tests). */
    modelPath?: string;
    tokensPath?: string;
  }

  /** The engine's loaded status. Only the fields this repo reads are declared. */
  export interface EngineStatus {
    engine_kind: 'node-ort';
    ready: boolean;
    precision: SenseVoiceModelPrecision;
    model_sha256: string;
    tokens_sha256: string;
  }

  /** Per-inference telemetry. Only the fields this repo reads are declared. */
  export interface InferMeta {
    provider: SenseVoiceProvider;
    latency_ms: number;
  }

  /** One inference outcome. */
  export interface InferOutcome {
    result: SenseVoiceResult;
    meta: InferMeta;
  }

  /** A loaded production engine. */
  export interface ProductionEngine {
    readonly status: EngineStatus;
    readonly modelSha256: string;
    readonly tokensSha256: string;
    infer(pcm16le: Uint8Array): Promise<InferOutcome>;
    close(): Promise<void>;
  }

  /**
   * Load the package's production engine. This is the call that pays the
   * model-load cost; `index.ts` invokes it lazily from `installSenseVoiceCore`.
   */
  export function loadProductionEngine(options: ProductionEngineOptions): Promise<ProductionEngine>;
}
