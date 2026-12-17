/**
 * Prompt construction for the Qwen3-ASR validation arms (GOAL-066 / PREREG §2).
 *
 * Qwen3-ASR puts the context in a *separate system turn*; the user turn carries only the
 * audio token. That placement is the thing this task validates, so it lives in one function
 * (`buildMessages`) that both runtimes (vLLM chat completions and the transformers CPU
 * worker) consume, and the test asserts it directly.
 *
 * Arms:
 *   A0 `no-context`      — system = transcription instruction only, hotwords = []
 *   A1 `<hotwords tier>` — system = instruction + the frozen hotwords of that tier
 *
 * The instruction deliberately asks for verbatim transcription and forbids commentary: a
 * model that repeats the instruction or the hotword list is producing context echo, which
 * the scorer must be able to see (PREREG §3).
 */

export const PROMPT_VERSION = 'qwen3-asr-validation/v1';

export const BASE_INSTRUCTION =
  '你是一个语音转写器。请逐字转写音频内容，保留原有语言；不要翻译，不要补充解释，也不要输出任何标记。';

export const NO_CONTEXT_ARM = 'no-context';

export const HOTWORDS_TIERS = ['oracle-hotwords', 'project-index-hotwords'];

/** Trim, drop empties, de-duplicate case-insensitively, keep the frozen order. */
export function sanitizeHotwords(hotwords) {
  if (!Array.isArray(hotwords)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of hotwords) {
    if (typeof raw !== 'string') continue;
    const word = raw.trim();
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
  }
  return out;
}

/** The system text for one arm. Hotwords live in the system turn, never in the user turn. */
export function buildSystemText({ arm, hotwords = [] } = {}) {
  const words = arm === NO_CONTEXT_ARM ? [] : sanitizeHotwords(hotwords);
  if (words.length === 0) return BASE_INSTRUCTION;
  return `${BASE_INSTRUCTION}\n以下热词可能出现在音频中，请优先按这些写法转写：${words.join('、')}。`;
}

/** Chat-completions messages: [system, user(audio_url)] — the user turn has no text part. */
export function buildMessages({ arm, hotwords = [], audioUrl } = {}) {
  if (typeof audioUrl !== 'string' || audioUrl.length === 0) {
    throw new TypeError('buildMessages requires an audioUrl');
  }
  return [
    { role: 'system', content: buildSystemText({ arm, hotwords }) },
    { role: 'user', content: [{ type: 'audio_url', audio_url: { url: audioUrl } }] },
  ];
}

/** Request body sent to a vLLM `/v1/chat/completions` endpoint. */
export function buildChatRequest({ model, arm, hotwords = [], audioUrl, maxTokens = 512 } = {}) {
  return {
    model,
    messages: buildMessages({ arm, hotwords, audioUrl }),
    temperature: 0,
    max_tokens: maxTokens,
    stream: false,
  };
}

/**
 * The transformers backend takes the same system text as a `context` argument instead of a
 * system turn. Record which text was actually handed to the runtime.
 */
export function buildTransformersPrompt({ arm, hotwords = [] } = {}) {
  return { context: buildSystemText({ arm, hotwords }), placement: 'transformers-context' };
}

/** Every text part present in a messages array (used to prove the user turn is audio-only). */
export function messageTextParts(messages) {
  const parts = [];
  for (const message of messages || []) {
    if (typeof message.content === 'string') parts.push({ role: message.role, type: 'text', text: message.content });
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part && part.type === 'text' && typeof part.text === 'string') {
          parts.push({ role: message.role, type: 'text', text: part.text });
        }
      }
    }
  }
  return parts;
}

/** MIME/data-URI helper: the vLLM arm sends the local WAV as a data URI, not a remote URL. */
export function wavDataUri(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new TypeError('wavDataUri requires a non-empty Buffer');
  return `data:audio/wav;base64,${buffer.toString('base64')}`;
}
