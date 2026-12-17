/**
 * The model-calling stage of the in-process task-history generation run.
 *
 * ONE IMPLEMENTATION, TWO CALLERS. The prompts, batch plan, response validators and
 * report builder come from the shared pipeline leaf — the same functions the offline
 * `scripts/task-history-report.mjs generate` command uses. This class only replaces
 * `spawnSync(provider.command)` with the shared `InferenceClient`, so production
 * makes one HTTP completion per pass and never starts a coding-agent process.
 *
 * FAIL CLOSED. A non-JSON answer, a response that fails the pass validator, or a
 * report that fails the versioned schema is an error; the orchestrator installs a
 * failed run manifest instead of publishing a partial success.
 */
import { inferenceError, isInferenceError } from '@/modules/llm-gateway/index.js';
import type { InferenceClient, InferenceProfileOverrides } from '@/modules/llm-gateway/index.js';
import { extractJsonObject } from '@shared/task-history/extract-json.js';
import { responseShapeFor } from '@shared/task-history/response-shapes.js';
import {
  buildExtractionPrompt,
  buildReport,
  buildSynthesisPrompt,
  canonicalJson,
  planBatches,
  PROMPT_VERSION,
  REPORT_SCHEMA,
  RUN_RECORD_SCHEMA,
  SCHEMA_VERSION,
  sha256Text,
  validateExtractionResponse,
  validateSynthesisResponse,
} from '@shared/task-history/pipeline.js';

const SYSTEM_PROMPT = [
  'You are a task-history semantic report generator.',
  'Answer with ONE JSON object matching the requested response schema and nothing else.',
  'Cite only task ids and section names present in the request. Do not invent evidence.',
].join('\n');

export type PipelineFrozenInput = Parameters<typeof buildExtractionPrompt>[0];
type PipelineExtraction = ReturnType<typeof validateExtractionResponse>;

export type TaskHistoryModelPassInput = {
  input: PipelineFrozenInput;
  batchSize: number;
  maxSectionChars: number;
  generatedAt: string;
  runId: string;
  overrides: InferenceProfileOverrides;
};

export type TaskHistoryModelPassResult = {
  report: Record<string, unknown>;
  runRecord: Record<string, unknown>;
};

type RawPrompt = Record<string, unknown>;
type Batch = { batchId: string; taskIds: string[] };
const TARGET_OUTPUT_TOKENS_PER_TASK = 4_000;
const EXTRACTION_CONCURRENCY = 4;

/** Keep per-batch semantic output within the configured response ceiling. */
export function outputSafeBatchSize(configuredBatchSize: number, maxOutputTokens: number): number {
  const outputBound = Math.max(1, Math.floor(maxOutputTokens / TARGET_OUTPUT_TOKENS_PER_TASK));
  return Math.max(1, Math.min(Math.trunc(configuredBatchSize), outputBound));
}

/** Keep each extraction request below the resolved profile's context ceiling. */
export function planContextBatches(
  input: PipelineFrozenInput,
  taskIds: readonly string[],
  batchSize: number,
  maxSectionChars: number,
  maxContextTokens: number,
  maxOutputTokens: number,
): Batch[] {
  // JSON task text can tokenize close to one token per character; use a conservative character
  // ceiling, reserve the output allowance and 8k tokens for tokenizer/system overhead.
  const maxPromptChars = Math.max(1_000, maxContextTokens - maxOutputTokens - 8_192
    - `${SYSTEM_PROMPT}\nRequired response shape: ${responseShapeFor('extraction')}`.length);
  const sorted = [...taskIds].sort();
  const batches: Batch[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    const planned = planBatches(current, current.length)[0] as Batch | undefined;
    if (planned === undefined) throw inferenceError('profile-invalid', 'task-history produced an empty extraction batch');
    batches.push(planned);
    current = [];
  };

  for (const taskId of sorted) {
    if (current.length >= Math.max(1, Math.trunc(batchSize))) flush();
    const candidate = [...current, taskId];
    const planned = planBatches(candidate, candidate.length)[0] as Batch;
    const prompt = buildExtractionPrompt(input, planned, maxSectionChars);
    if (current.length > 0 && JSON.stringify(prompt).length > maxPromptChars) {
      flush();
      current = [taskId];
    } else {
      current = candidate;
    }
  }
  flush();
  return batches;
}

/** One completion, parsed and shape-checked; the raw text is kept for replay. */
async function completeJson(
  client: InferenceClient,
  profileId: string,
  prompt: RawPrompt,
  pass: 'extraction' | 'synthesis',
  input: TaskHistoryModelPassInput,
): Promise<{ parsed: unknown; raw: string; promptHash: string }> {
  const completion = await client.complete(
    profileId,
    {
      system: `${SYSTEM_PROMPT}\nRequired response shape: ${responseShapeFor(pass)}`,
      user: JSON.stringify(prompt),
      responseFormat: 'json',
      runId: input.runId,
      promptVersion: PROMPT_VERSION,
      schemaVersion: SCHEMA_VERSION,
    },
    input.overrides,
  );
  const truncated = completion.truncated === true || completion.stopReason === 'length' || completion.stopReason === 'max_tokens';
  if (truncated) {
    throw inferenceError('upstream-parse', `the task-history ${pass} response reached the output limit`, 'response-truncated');
  }
  const json = extractJsonObject(completion.text);
  if (json === null) {
    const text = completion.text.trim();
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    const startsWithArray = text.startsWith('[');
    const fenced = text.includes('```');
    const shape = `chars=${text.length}, startsWithArray=${startsWithArray}, fenced=${fenced}, objectBounds=${firstBrace}:${lastBrace}, finish=${completion.stopReason ?? 'unknown'}`;
    throw inferenceError('upstream-parse', `the model returned no JSON object for task-history ${pass} (${shape})`);
  }
  const parsed: unknown = JSON.parse(json);
  return { parsed, raw: completion.text, promptHash: sha256Text(canonicalJson(prompt)) };
}

export class TaskHistoryModelPass {
  readonly #client: InferenceClient;
  readonly #profileId: string;

  constructor(client: InferenceClient, profileId: string) {
    this.#client = client;
    this.#profileId = profileId;
  }

  async generate(input: TaskHistoryModelPassInput): Promise<TaskHistoryModelPassResult> {
    const profile = this.#client.resolve(this.#profileId, input.overrides);
    const taskIds = input.input.snapshot.tasks.map((task) => task.id);
    const extractions: PipelineExtraction[] = [];
    const batches: Array<Record<string, unknown>> = [];

    const outputSafeSize = outputSafeBatchSize(input.batchSize, profile.maxOutputTokens);
    const extractionQueue = planContextBatches(
      input.input,
      taskIds,
      outputSafeSize,
      input.maxSectionChars,
      profile.capabilities.maxContextTokens,
      profile.maxOutputTokens,
    );
    const extractionResults = new Map<string, {
      batch: Batch;
      extraction: PipelineExtraction;
      result: Awaited<ReturnType<typeof completeJson>>;
    }>();
    let extractionFailure: unknown = null;
    const worker = async (): Promise<void> => {
      while (extractionQueue.length > 0 && extractionFailure === null) {
        const batch = extractionQueue.shift();
        if (batch === undefined) break;
        const prompt = buildExtractionPrompt(input.input, batch, input.maxSectionChars) as RawPrompt;
        let result: Awaited<ReturnType<typeof completeJson>>;
        try {
          result = await completeJson(this.#client, this.#profileId, prompt, 'extraction', input);
        } catch (error) {
          if (isInferenceError(error) && error.detail === 'response-truncated' && batch.taskIds.length > 1) {
            const middle = Math.ceil(batch.taskIds.length / 2);
            const smaller = [batch.taskIds.slice(0, middle), batch.taskIds.slice(middle)]
              .filter((ids) => ids.length > 0)
              .map((ids) => planBatches(ids, ids.length)[0] as Batch);
            extractionQueue.unshift(...smaller);
            continue;
          }
          extractionFailure = error;
          return;
        }
        let extraction: PipelineExtraction;
        try {
          extraction = validateExtractionResponse(result.parsed);
        } catch (error) {
          const detail = error instanceof Error ? error.message.slice(0, 240) : 'schema validation failed';
          extractionFailure = inferenceError('upstream-shape', `the model returned an invalid task-history extraction response: ${detail}`);
          return;
        }
        if (extraction.batchId !== batch.batchId) {
          extractionFailure = inferenceError('upstream-shape', 'the model answered a different batch than the one requested');
          return;
        }
        extractionResults.set(batch.batchId, { batch, extraction, result });
      }
    };
    await Promise.all(Array.from({ length: Math.min(EXTRACTION_CONCURRENCY, extractionQueue.length) }, () => worker()));
    if (extractionFailure !== null) throw extractionFailure;
    for (const entry of [...extractionResults.values()].sort((a, b) => a.batch.batchId.localeCompare(b.batch.batchId))) {
      extractions.push(entry.extraction);
      batches.push({
        pass: 'task-extraction',
        batchId: entry.batch.batchId,
        taskIds: [...entry.batch.taskIds],
        promptHash: entry.result.promptHash,
        rawResponse: entry.result.raw,
        responseHash: sha256Text(entry.result.raw),
      });
    }

    const synthesisPrompt = buildSynthesisPrompt(extractions) as RawPrompt;
    const synthesisResult = await completeJson(this.#client, this.#profileId, synthesisPrompt, 'synthesis', input);
    let synthesis: ReturnType<typeof validateSynthesisResponse>;
    try {
      synthesis = validateSynthesisResponse(synthesisResult.parsed);
    } catch (error) {
      const detail = error instanceof Error ? error.message.slice(0, 240) : 'schema validation failed';
      throw inferenceError('upstream-shape', `the model returned an invalid task-history synthesis response: ${detail}`);
    }
    batches.push({
      pass: 'theme-synthesis',
      batchId: String(synthesisPrompt.batchId),
      taskIds: [],
      promptHash: synthesisResult.promptHash,
      rawResponse: synthesisResult.raw,
      responseHash: sha256Text(synthesisResult.raw),
    });

    const report = buildReport({
      input: input.input,
      extractions,
      synthesis,
      provider: {
        id: profile.id,
        kind: 'inference-profile',
        model: profile.model,
        profile: profile.id,
        protocol: profile.protocol,
      },
      generatedAt: input.generatedAt,
    }) as Record<string, unknown>;

    const runRecord: Record<string, unknown> = {
      schema: RUN_RECORD_SCHEMA,
      reportSchema: REPORT_SCHEMA,
      promptVersion: PROMPT_VERSION,
      schemaVersion: SCHEMA_VERSION,
      snapshotHash: input.input.snapshot.snapshotHash,
      inputHash: input.input.inputHash,
      generatedAt: input.generatedAt,
      provider: {
        id: profile.id,
        kind: 'inference-profile',
        model: profile.model,
        profile: profile.id,
        protocol: profile.protocol,
      },
      modelDependentVariation: true,
      batches,
      reportHash: report.reportHash,
      reportPath: '',
    };
    return { report, runRecord };
  }
}
