/**
 * Shared reading of `providerSelection.readyPrompt`, for the three provider-shaped frontend
 * criteria (`agy-read-facets`, `dsh-frontend`, `codebuddy-frontend`).
 *
 * Those criteria used to assert their own provider's entry of a per-provider map — `readyPrompt.agy`
 * is a string, `readyPrompt.dsh` matches `/\{\{model\}\}/` — and every one of them passed while the
 * screen rendered `Ready to use {{provider}} with v4.1flash.` The map is gone: one template serves
 * every provider and both names it prints are interpolation variables. So the reading that matters
 * is not "the value exists" but "the value declares exactly the variables the call site passes, and
 * renders without leaving a placeholder behind".
 *
 * Rendering goes through a real i18next instance configured the way the app configures it
 * (`escapeValue: false` and nothing else), because that configuration is exactly what makes a
 * missing variable come out VERBATIM rather than empty. A string check cannot see that.
 */
import assert from 'node:assert/strict';

import i18next from 'i18next';

/** The `chat.json` slice these criteria read. */
export type ReadyPromptChatPack = {
  providerSelection?: { readyPrompt?: unknown };
};

/** One locale's ready prompt, as both a contract and a rendered sentence. */
export type ReadyPromptReading = {
  /** The single template the locale ships. */
  template: string;
  /** Interpolation variables the template declares, sorted. */
  tokens: string[];
  /** The template rendered with `values`, the way the empty state renders it. */
  rendered: string;
};

const TOKEN_PATTERN = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** The variables a template declares, sorted and de-duplicated. */
export function interpolationTokens(template: string): string[] {
  return [...new Set([...template.matchAll(TOKEN_PATTERN)].map((match) => match[1]))].sort();
}

/**
 * Render `template` through i18next with the app's interpolation options.
 *
 * The template is registered under a synthetic key so the call exercises the real `t()` path —
 * including the missing-variable behaviour a hand-written `String.replace` would paper over.
 */
export function renderTranslation(template: string, values: Record<string, string>): string {
  const instance = i18next.createInstance();
  instance.init({
    lng: 'en',
    fallbackLng: false,
    initAsync: false,
    // The probe namespace is named explicitly: a resources object without `ns`/`defaultNS` leaves the
    // key unresolved and `t()` returns the key itself, which would make every assertion below vacuous.
    ns: ['probe'],
    defaultNS: 'probe',
    resources: { en: { probe: { template } } },
    interpolation: { escapeValue: false },
  });
  return instance.t('template', values);
}

/**
 * Read one locale's ready prompt: assert it is a single string, assert it declares exactly the two
 * variables the empty state passes, and return it rendered with `values`.
 *
 * `providerName` and `model` are what the assertion renders with; a template that names the provider
 * as a literal (`Ready to use Antigravity with {{model}}`) still renders, but its token set is not
 * this one and the assertion above fails first.
 */
export function readReadyPrompt(
  locale: string,
  chat: ReadyPromptChatPack,
  values: { providerName: string; model: string },
): ReadyPromptReading {
  const template = chat.providerSelection?.readyPrompt;
  assert.equal(
    typeof template,
    'string',
    `${locale}: providerSelection.readyPrompt must be one template, not a per-provider map`,
  );
  const tokens = interpolationTokens(template as string);
  assert.deepEqual(
    tokens,
    ['model', 'provider'],
    `${locale}: the ready prompt must declare provider and model, and nothing else`,
  );

  const rendered = renderTranslation(template as string, {
    provider: values.providerName,
    model: values.model,
  });
  assert.ok(
    !rendered.includes('{{'),
    `${locale}: the ready prompt left a placeholder unrendered (${rendered})`,
  );
  assert.ok(
    rendered.includes(values.providerName) && rendered.includes(values.model),
    `${locale}: the rendered prompt must name both the provider and the model (${rendered})`,
  );
  return { template: template as string, tokens, rendered };
}
