/**
 * The typed failure vocabulary of the shared inference layer.
 *
 * WHY A HIERARCHY AND A CLOSED CODE SET. The panel, the run manifest and the
 * criteria all need one stable word per refusal: "not configured" and "the upstream
 * timed out" are different operator actions, and a free-text message is not
 * assertable. Every code below is part of that contract; adding one is a deliberate
 * API change, never an incidental string in a catch block.
 *
 * NO SECRET AND NO PATH. A message is built from the code and a short reason only.
 * The settings file path and the API key stay out, so an `InferenceError` can travel
 * to the HTTP surface and the report panel unchanged.
 */

/** The stable reasons a shared-inference call can refuse or fail with. */
export type InferenceErrorCode =
  | 'profile-not-found'
  | 'profile-invalid'
  | 'profile-unconfigured'
  | 'capability-missing'
  | 'budget-exceeded'
  | 'upstream-timeout'
  | 'upstream-http'
  | 'upstream-network'
  | 'upstream-parse'
  | 'upstream-shape';

/** One typed refusal/failure. `code` is the wire reason; `message` is safe to show. */
export class InferenceError extends Error {
  readonly code: InferenceErrorCode;

  /** A short, path-free explanation of what was missing or refused. */
  readonly detail: string | null;

  constructor(code: InferenceErrorCode, message: string, detail: string | null = null) {
    super(message);
    this.name = 'InferenceError';
    this.code = code;
    this.detail = detail;
  }

  /** The stable wire/criterion shape: never the message alone. */
  toReason(): { code: InferenceErrorCode; message: string } {
    return { code: this.code, message: this.message };
  }
}

/** True for the layer's own errors, including one crossing a module boundary. */
export function isInferenceError(value: unknown): value is InferenceError {
  return value instanceof InferenceError;
}

/** Build one error; kept so call sites never spell the class twice per branch. */
export function inferenceError(
  code: InferenceErrorCode,
  message: string,
  detail: string | null = null,
): InferenceError {
  return new InferenceError(code, message, detail);
}
