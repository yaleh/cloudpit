#!/usr/bin/env node
/**
 * Read-only probe: does `thinking.display` control how many Anthropic `thinking`
 * blocks the local gateway (LiteLLM, http://127.0.0.1:26510) returns for
 * `gpt-6.1-sol`?
 *
 * Task: gap-claude-thinking-display-updates-gateway-probe
 *
 * Three arms, identical prompt / tools / max_tokens, only `thinking` differs:
 *   A `updates`    -> { type: 'adaptive', display: 'updates' }
 *   B `summarized` -> { type: 'adaptive', display: 'summarized' }
 *   C `omitted`    -> thinking field not sent at all
 *
 * Each arm runs RUNS_PER_ARM times (default 2), streams SSE, and records per
 * request: status, thinkingBlockCount, thinkingLengths, thinkingCharsTotal,
 * durationMs, model, display, usage. Raw SSE bodies are saved next to the
 * readings so the result can be re-inspected.
 *
 * Credentials: read in-process from ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN.
 * They are never logged, never written to evidence, and never embedded here.
 *
 * Usage:
 *   node experiments/thinking-display-updates-probe.mjs
 *   node experiments/thinking-display-updates-probe.mjs --fresh --append --arms=summarized --runs=2
 *   node experiments/thinking-display-updates-probe.mjs --count-tokens   # estimate input tokens
 *
 * The gateway has LiteLLM response caching on (redis, 600s TTL) and its cache key
 * does not include `thinking.display`, so a repeat of an identical body is served
 * from cache (~60-90ms). `--fresh` adds the LiteLLM per-request cache directive
 * {"no-cache":true,"no-store":true} so a run is a genuine upstream sample; the
 * default run records whatever the gateway serves (cache hits are labelled by the
 * per-record `cacheControl` field). `--append` merges new runs into the existing
 * readings.json instead of overwriting it, preserving the total request count.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const EVIDENCE_DIR = join(REPO_ROOT, 'docs', 'evidence', 'thinking-display-updates-gateway-probe');

const BASE_URL = (process.env.ANTHROPIC_BASE_URL || 'http://127.0.0.1:26510/').replace(/\/*$/, '/');
const MODEL = process.env.PROBE_MODEL || 'gpt-6.1-sol';
const MAX_TOKENS = 4096;
const ARG_RUNS = process.argv.find((a) => a.startsWith('--runs='))?.slice('--runs='.length);
const RUNS_PER_ARM = ARG_RUNS ? Math.max(1, Number(ARG_RUNS)) : Math.max(2, Number(process.env.PROBE_RUNS_PER_ARM || 2));
const APPEND = process.argv.includes('--append');
const FRESH = process.argv.includes('--fresh');
const ARM_FILTER = process.argv
  .find((a) => a.startsWith('--arms='))
  ?.slice('--arms='.length)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const COUNT_TOKENS = process.argv.includes('--count-tokens');
// Proposal budget: at most 3 arms x 3 runs. Keep the run count inside it.
const REQUEST_BUDGET = 9;
const REQUEST_TIMEOUT_MS = 240_000;
const RAW_SSE_CAP_BYTES = 400_000;

// Same beta header the real session used (api-request line 685 of transcript
// e810facd-...); identical for every arm so only `thinking` varies.
const BETAS = [
  'claude-code-20250219',
  'interleaved-thinking-2025-05-14',
  'context-management-2025-06-27',
  'mid-conversation-tool-changes-2026-07-01',
  'inline-tools-2026-09-15',
  'advisor-tool-2026-03-01',
  'thinking-token-count-2026-05-13',
  'advanced-tool-use-2025-11-20',
  'effort-2025-11-24',
  'thinking-display-updates-2026-08-18',
];

const SYSTEM_PROMPT =
  'You are a senior database reliability engineer performing a careful, step-by-step ' +
  'pre-flight review. Reason through every step before writing the final answer.';

// One prompt for all arms. It asks for a multi-step review, which is the shape
// that produced many incremental reasoning summaries in the target session.
const USER_PROMPT = `请按顺序审阅下面的 8 步数据库上线计划，一步都不能跳过。对每一步，先判断它的失败模式与对前序步骤的依赖，再给出一个可观测的验收信号（具体命令或指标）。全部审阅完成后，输出一张按风险从高到低排序的表格。

1. 冻结 schema，并用 migration 工具生成可回滚的 DDL。
2. 在影子库重放最近 7 天的写入流量。
3. 给主表增加一个可空的索引列，先不回填。
4. 后台分批回填该索引列，每批 5 万行。
5. 建立唯一索引，同时保留旧索引。
6. 把读路径切换到新索引，观察 p99 延迟。
7. 删除旧索引，并回收磁盘空间。
8. 解冻 schema，恢复常规发布。

请直接给出结论，不要调用工具。`;

const TOOLS = [
  {
    name: 'record_finding',
    description:
      'Record exactly one finding for the review. Optional: the review can be answered directly without calling this tool.',
    input_schema: {
      type: 'object',
      properties: {
        step: { type: 'integer', description: '1-based plan step' },
        risk: { type: 'string', description: 'One-sentence risk statement' },
        signal: { type: 'string', description: 'Observable acceptance signal' },
      },
      required: ['step', 'risk', 'signal'],
    },
  },
];

const ARMS = [
  { key: 'updates', display: 'updates', thinking: { type: 'adaptive', display: 'updates' } },
  { key: 'summarized', display: 'summarized', thinking: { type: 'adaptive', display: 'summarized' } },
  { key: 'omitted', display: 'omitted', thinking: null },
];

function authHeaders() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const authToken = process.env.ANTHROPIC_AUTH_TOKEN;
  if (!apiKey && !authToken) {
    throw new Error(
      'no gateway credential in process env (set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN)',
    );
  }
  const headers = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    'anthropic-beta': BETAS.join(','),
  };
  if (apiKey) headers['x-api-key'] = apiKey;
  if (authToken) headers.authorization = `Bearer ${authToken}`;
  return headers;
}

function buildBody(arm) {
  const body = {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    stream: true,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: USER_PROMPT }] }],
    tools: TOOLS,
    output_config: { effort: 'high' },
  };
  if (arm.thinking) body.thinking = arm.thinking;
  // LiteLLM per-request cache directive: force a real upstream sample.
  // (Anthropic wire params prompt/tools/max_tokens/thinking stay identical.)
  if (FRESH) body.cache = { 'no-cache': true, 'no-store': true };
  return body;
}

function safeErrorMessage(error) {
  // Never surface a credential even if a library error string echoes headers.
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/sk-[A-Za-z0-9_-]+/g, 'sk-<redacted>')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer <redacted>')
    .slice(0, 500);
}

async function readSSE(res, onEvent) {
  if (!res.body) throw new Error('response has no body');
  const decoder = new TextDecoder();
  let buffer = '';
  let raw = '';
  let rawTruncated = false;
  const consume = (text, flush) => {
    buffer += text;
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart());
      if (dataLines.length === 0) continue;
      const data = dataLines.join('\n');
      if (data === '[DONE]') continue;
      try {
        onEvent(JSON.parse(data));
      } catch {
        // Ignore keep-alive / non-JSON frames; the raw body is kept anyway.
      }
    }
    if (flush && buffer.trim()) {
      // Some proxies omit the trailing blank line.
      const data = buffer
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data && data !== '[DONE]') {
        try {
          onEvent(JSON.parse(data));
        } catch {
          /* ignore */
        }
      }
      buffer = '';
    }
  };
  for await (const chunk of res.body) {
    const text = decoder.decode(chunk, { stream: true });
    if (!rawTruncated) {
      raw += text;
      if (raw.length >= RAW_SSE_CAP_BYTES) {
        raw = raw.slice(0, RAW_SSE_CAP_BYTES);
        rawTruncated = true;
      }
    }
    consume(text, false);
  }
  consume(decoder.decode(), true);
  return { raw, rawTruncated };
}

async function runArm(arm, runIndex) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const record = {
    arm: arm.key,
    run: runIndex,
    status: 'error',
    httpStatus: null,
    model: MODEL,
    display: arm.display,
    thinkingSent: Boolean(arm.thinking),
    cacheControl: FRESH ? 'no-cache,no-store' : 'default',
    thinkingBlockCount: 0,
    thinkingLengths: [],
    thinkingCharsTotal: 0,
    thinkingTexts: [],
    durationMs: 0,
    inputTokens: null,
    outputTokens: null,
    stopReason: null,
    error: null,
  };
  let raw = '';
  let rawTruncated = false;
  try {
    const res = await fetch(new URL('v1/messages', BASE_URL), {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(buildBody(arm)),
      signal: controller.signal,
    });
    record.httpStatus = res.status;
    let apiError = null;
    let model = MODEL;
    let inputTokens = null;
    let outputTokens = null;
    let stopReason = null;
    const blocks = new Map(); // content-block index -> thinking text

    const streamed = await readSSE(res, (event) => {
      switch (event.type) {
        case 'message_start': {
          if (event.message?.model) model = event.message.model;
          if (typeof event.message?.usage?.input_tokens === 'number') {
            inputTokens = event.message.usage.input_tokens;
          }
          break;
        }
        case 'content_block_start': {
          const block = event.content_block;
          if (block?.type === 'thinking') {
            const index = event.index ?? blocks.size;
            blocks.set(index, typeof block.thinking === 'string' ? block.thinking : '');
          }
          break;
        }
        case 'content_block_delta': {
          const delta = event.delta;
          if (delta?.type === 'thinking_delta' && event.index != null) {
            blocks.set(event.index, (blocks.get(event.index) ?? '') + (delta.thinking ?? ''));
          }
          break;
        }
        case 'message_delta': {
          if (typeof event.usage?.output_tokens === 'number') {
            outputTokens = event.usage.output_tokens;
          }
          if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
          break;
        }
        case 'error': {
          apiError = event.error ?? { message: 'unknown error event' };
          break;
        }
        default:
          break;
      }
    });
    raw = streamed.raw;
    rawTruncated = streamed.rawTruncated;

    const indices = [...blocks.keys()].sort((a, b) => a - b);
    record.model = model;
    record.thinkingLengths = indices.map((i) => blocks.get(i).length);
    record.thinkingCharsTotal = record.thinkingLengths.reduce((sum, n) => sum + n, 0);
    record.thinkingBlockCount = indices.length;
    record.thinkingTexts = indices.map((i) => blocks.get(i));
    record.inputTokens = inputTokens;
    record.outputTokens = outputTokens;
    record.stopReason = stopReason;
    if (apiError) {
      record.error = safeErrorMessage(apiError.message ?? JSON.stringify(apiError));
    }
    record.status = res.ok && !apiError ? 'ok' : 'error';
    if (!res.ok && !record.error) record.error = `HTTP ${res.status}`;
  } catch (error) {
    record.error = safeErrorMessage(error);
  } finally {
    clearTimeout(timer);
    record.durationMs = Date.now() - startedAt;
  }
  return { record, raw, rawTruncated };
}

async function countInputTokens() {
  // Not an inference request: it only asks the gateway to tokenize the same
  // prompt/tools. Streaming /v1/messages reported input_tokens as 0 here.
  const body = {
    model: MODEL,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: USER_PROMPT }] }],
    tools: TOOLS,
  };
  const res = await fetch(new URL('v1/messages/count_tokens', BASE_URL), {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`count_tokens HTTP ${res.status}`);
  const json = await res.json();
  return typeof json.input_tokens === 'number' ? json.input_tokens : null;
}

async function main() {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  // Fail fast (before any request) if credentials are absent.
  authHeaders();

  const selectedArms = ARM_FILTER ? ARMS.filter((a) => ARM_FILTER.includes(a.key)) : ARMS;
  if (selectedArms.length === 0) {
    throw new Error(`no arm matched --arms=${ARM_FILTER?.join(',')}`);
  }

  const readingsPath = join(EVIDENCE_DIR, 'readings.json');
  if (COUNT_TOKENS) {
    const inputTokensEstimated = await countInputTokens();
    const readings = JSON.parse(await readFile(readingsPath, 'utf8'));
    readings.inputTokensEstimated = inputTokensEstimated;
    readings.inputTokensEstimateSource = 'gateway /v1/messages/count_tokens (same system/messages/tools)';
    await writeFile(readingsPath, `${JSON.stringify(readings, null, 2)}\n`);
    process.stderr.write(`[probe] inputTokensEstimated=${inputTokensEstimated}\n`);
    return;
  }
  let existing = null;
  if (APPEND) {
    try {
      existing = JSON.parse(await readFile(readingsPath, 'utf8'));
    } catch {
      existing = null;
    }
  }

  const arms = {};
  for (const arm of ARMS) {
    const prior = existing?.arms?.[arm.key];
    arms[arm.key] = Array.isArray(prior) ? [...prior] : [];
  }
  // Records written before the cache-control field existed were default-cache runs.
  for (const rec of Object.values(arms).flat()) {
    if (!rec.cacheControl) rec.cacheControl = 'default';
  }
  const rawByArm = {};
  let requestCount = Number(existing?.requestCount || 0);
  if (!requestCount) {
    requestCount = Object.values(arms).flat().length;
  }
  let stopReason = null;

  for (const arm of selectedArms) {
    // Continue run numbering after any prior records for this arm.
    const firstRun = arms[arm.key].length + 1;
    for (let offset = 0; offset < RUNS_PER_ARM; offset += 1) {
      const run = firstRun + offset;
      if (requestCount >= REQUEST_BUDGET) {
        stopReason = `request budget reached (${REQUEST_BUDGET}); remaining runs skipped`;
        break;
      }
      requestCount += 1;
      process.stderr.write(`[probe] arm=${arm.key} run=${run} (request ${requestCount}/${REQUEST_BUDGET})\n`);
      const { record, raw, rawTruncated } = await runArm(arm, run);
      arms[arm.key].push(record);
      if (!rawByArm[arm.key] && raw && !existing) {
        rawByArm[arm.key] = { raw, rawTruncated, run };
      }
      process.stderr.write(
        `[probe]   -> status=${record.status} http=${record.httpStatus} ` +
          `blocks=${record.thinkingBlockCount} chars=${record.thinkingCharsTotal} ` +
          `durationMs=${record.durationMs}\n`,
      );
    }
    if (stopReason) break;
  }

  const allRecords = Object.values(arms).flat();
  const usageTotals = allRecords.reduce(
    (acc, r) => {
      if (typeof r.inputTokens === 'number') acc.inputTokens += r.inputTokens;
      if (typeof r.outputTokens === 'number') acc.outputTokens += r.outputTokens;
      return acc;
    },
    { inputTokens: 0, outputTokens: 0 },
  );
  const readings = {
    task: 'gap-claude-thinking-display-updates-gateway-probe',
    generatedAt: new Date().toISOString(),
    gateway: BASE_URL,
    model: MODEL,
    maxTokens: MAX_TOKENS,
    runsPerArm: RUNS_PER_ARM,
    requestBudget: REQUEST_BUDGET,
    requestCount,
    stopReason,
    usageTotals,
    // No published per-token rate is asserted here; usage is the recorded cost basis.
    costEstimate: null,
    arms,
  };
  await writeFile(readingsPath, `${JSON.stringify(readings, null, 2)}\n`);

  // Only touch raw files for a full (non-append) run; appended runs keep the
  // first arm sample already on disk so the three raw fragments stay stable.
  if (!existing) {
    for (const arm of ARMS) {
      const saved = rawByArm[arm.key];
      const file = join(EVIDENCE_DIR, `${arm.key}.sse.txt`);
      await writeFile(file, saved ? saved.raw : '');
    }
  }

  const complete = ARMS.every((arm) => arms[arm.key].length >= 2);
  const anyError = allRecords.some((r) => r.status !== 'ok');
  if (!complete) {
    process.stderr.write('[probe] FAILED: an arm has fewer than 2 recorded runs\n');
    process.exitCode = 1;
  } else if (anyError) {
    process.stderr.write('[probe] FAILED: at least one request did not return 200/ok\n');
    process.exitCode = 1;
  } else {
    process.stderr.write(`[probe] OK: ${requestCount} requests, readings written\n`);
  }
}

main().catch((error) => {
  process.stderr.write(`[probe] fatal: ${safeErrorMessage(error)}\n`);
  process.exitCode = 1;
});
