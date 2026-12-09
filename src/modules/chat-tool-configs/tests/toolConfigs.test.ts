import { describe, expect, it } from 'vitest';

import { TOOL_CONFIGS, getToolConfig } from '@/modules/chat-tool-configs/configs/toolConfigs';

/**
 * agy's ACP `run_command` has its own product presentation.
 *
 * The input is `{ CommandLine, WaitMsBeforeAsync, toolSummary }`. Before this
 * entry existed the tool fell through to `Default`, whose header summarized the
 * parameter keys and whose body was the whole input as pretty-printed JSON. The
 * command now reads on the header line and the bookkeeping only renders inside
 * the expanded body.
 */

const config = getToolConfig('run_command');
const title = config.input.title;

const summarize = (input: unknown): string =>
  typeof title === 'function' ? title(input) : String(title ?? '');

const input = {
  CommandLine: 'git status --porcelain | head -5',
  WaitMsBeforeAsync: 10000,
  toolSummary: 'Final state verification',
};

describe('run_command resolves to a dedicated config', () => {
  it('is not the Default fallback, and it collapses by default', () => {
    expect(config).toBe(TOOL_CONFIGS.run_command);
    expect(config).not.toBe(TOOL_CONFIGS.Default);
    expect(config.input.type).toBe('collapsible');
    expect(config.input.defaultOpen).toBe(false);
  });

  it('summarizes the command, not the parameters and not the raw JSON object', () => {
    const summary = summarize(input);
    expect(summary).toBe(input.CommandLine);
    expect(summary).not.toHaveLength(0);
    // The bookkeeping fields must not reach the header.
    expect(summary).not.toContain('WaitMsBeforeAsync');
    expect(summary).not.toContain('toolSummary');
    expect(summary).not.toContain('"CommandLine"');
    // Nor may the header be Default's whole-input JSON.
    expect(summary).not.toBe(JSON.stringify(input));
    expect(summary).not.toContain('{');
  });

  it('keeps a multi-line command on one line', () => {
    expect(summarize({ CommandLine: 'echo one\n  && echo two' })).toBe('echo one && echo two');
  });

  it('treats a bare string input as the command', () => {
    expect(summarize('echo hi')).toBe('echo hi');
  });

  it('falls back to a stable label for empty or non-object input', () => {
    for (const empty of [null, undefined, '', 42, true, [], {}, { CommandLine: '' }, { CommandLine: '   ' }, { CommandLine: 42 }]) {
      expect(summarize(empty), `input=${JSON.stringify(empty)}`).toBe('Command');
    }
  });

  it('puts the field names and values in the expanded detail, not the header', () => {
    const props = config.input.getContentProps?.(input);
    expect(props?.format).toBe('code');
    expect(props?.content).toContain('"CommandLine"');
    expect(props?.content).toContain(input.CommandLine);
    expect(props?.content).toContain('"WaitMsBeforeAsync"');
    expect(props?.content).toContain('10000');
    expect(props?.content).toContain('"toolSummary"');
    expect(props?.content).toContain('Final state verification');
  });
});
