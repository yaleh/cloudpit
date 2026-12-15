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
import { inferenceError } from '@/modules/llm-gateway/index.js';
import type { InferenceClient, InferenceProfileOverrides } from '@/modules/llm-gateway/index.js';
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

/** One completion, parsed and shape-checked; the raw text is kept for replay. */
async function completeJson(
  client: InferenceClient,
  profileId: string,
  prompt: RawPrompt,
  input: TaskHistoryModelPassInput,
): Promise<{ parsed: unknown; raw: string; promptHash: string }> {
  const completion = await client.complete(
    profileId,
    {
      system: SYSTEM_PROMPT,
      user: JSON.stringify(prompt),
      responseFormat: 'json',
      runId: input.runId,
      promptVersion: PROMPT_VERSION,
      schemaVersion: SCHEMA_VERSION,
    },
    input.overrides,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(completion.text);
  } catch {
    throw inferenceError('upstream-parse', 'the model returned a non-JSON task-history response');
  }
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

    for (const batch of planBatches(taskIds, input.batchSize) as Array<{ batchId: string; taskIds: string[] }>) {
      const prompt = buildExtractionPrompt(input.input, batch, input.maxSectionChars) as RawPrompt;
      const result = await completeJson(this.#client, this.#profileId, prompt, input);
      const extraction = validateExtractionResponse(result.parsed);
      if (extraction.batchId !== batch.batchId) {
        throw inferenceError('upstream-shape', 'the model answered a different batch than the one requested');
      }
      extractions.push(extraction);
      batches.push({
        pass: 'task-extraction',
        batchId: batch.batchId,
        taskIds: [...batch.taskIds],
        promptHash: result.promptHash,
        rawResponse: result.raw,
        responseHash: sha256Text(result.raw),
      });
    }

    const synthesisPrompt = buildSynthesisPrompt(extractions) as RawPrompt;
    const synthesisResult = await completeJson(this.#client, this.#profileId, synthesisPrompt, input);
    const synthesis = validateSynthesisResponse(synthesisResult.parsed);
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
