/**
 * Minimal local llama.cpp server supervisor for the Voxt portable revision run.
 * Loopback-only by construction; the caller supplies the model path.
 */
import { spawn } from 'node:child_process';
import { openSync, closeSync, readFileSync, existsSync } from 'node:fs';

export function assertLoopback(baseUrl) {
  const url = new URL(baseUrl);
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) {
    throw new Error(`revision server must be loopback, got ${url.hostname}`);
  }
  return baseUrl.replace(/\/$/, '');
}

export function readRssKb(pid) {
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.json();
}

export async function waitForHealth(baseUrl, { timeoutMs = 180000, pid = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const health = await getJson(`${baseUrl}/health`);
      if (health?.status === 'ok' || health?.status === 'ready') return health;
      lastError = new Error(`health status ${health?.status}`);
    } catch (error) {
      lastError = error;
    }
    if (pid && !existsSync(`/proc/${pid}`)) throw new Error(`llama-server exited during boot: ${lastError?.message}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`llama-server not healthy within ${timeoutMs} ms: ${lastError?.message}`);
}

export async function startLlamaServer({ serverBin, modelPath, port = 18081, threads = 32, ctxSize = 4096, logPath }) {
  if (!existsSync(serverBin)) throw new Error(`llama-server not found: ${serverBin}`);
  if (!existsSync(modelPath)) throw new Error(`revision model not found: ${modelPath}`);
  const fd = openSync(logPath, 'a');
  const child = spawn(serverBin, [
    '--model', modelPath,
    '--host', '127.0.0.1',
    '--port', String(port),
    '--threads', String(threads),
    '--threads-batch', String(threads),
    '--ctx-size', String(ctxSize),
    '--parallel', '1',
    '--no-webui',
  ], { stdio: ['ignore', fd, fd] });
  let exited = null;
  child.on('exit', (code, signal) => { exited = { code, signal }; closeSync(fd); });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl, { pid: child.pid });
  } catch (error) {
    child.kill('SIGTERM');
    throw error;
  }
  let props = null;
  try { props = await getJson(`${baseUrl}/props`); } catch { /* optional */ }
  return {
    baseUrl,
    pid: child.pid,
    child,
    props,
    async stop() {
      if (!child.killed) child.kill('SIGTERM');
      for (let i = 0; i < 50; i += 1) {
        if (exited) return exited;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      child.kill('SIGKILL');
      return exited;
    },
  };
}

export async function chatCompletion({ baseUrl, system, user, maxTokens = 512, timeoutMs = 180000 }) {
  const started = process.hrtime.bigint();
  const response = await fetch(`${assertLoopback(baseUrl)}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'local',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: 0,
      max_tokens: maxTokens,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`revision HTTP ${response.status}: ${body.slice(0, 500)}`);
  }
  const body = await response.json();
  const text = body?.choices?.[0]?.message?.content;
  return { text, latencyMs, usage: body?.usage ?? null, raw: body };
}
