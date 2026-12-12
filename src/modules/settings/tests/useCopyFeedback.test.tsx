import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { COPIED_TICK_MS, useCopyFeedback } from '@/modules/settings/hooks/useCopyFeedback';

const mocks = vi.hoisted(() => ({ copyTextToClipboard: vi.fn() }));

vi.mock('@/shared/utils', () => ({ copyTextToClipboard: mocks.copyTextToClipboard }));

const copyError = new Error('clipboard denied');

beforeEach(() => {
  mocks.copyTextToClipboard.mockReset();
  mocks.copyTextToClipboard.mockResolvedValue(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('the copied tick shows after a copy and resets after exactly two seconds', async () => {
  const { result } = renderHook(() => useCopyFeedback('MCP endpoint'));

  assert.equal(result.current.copied, false);

  await act(async () => {
    await result.current.copy('http://127.0.0.1:3001/mcp');
  });

  assert.deepEqual(mocks.copyTextToClipboard.mock.calls, [['http://127.0.0.1:3001/mcp']]);
  assert.equal(result.current.copied, true);

  act(() => {
    vi.advanceTimersByTime(COPIED_TICK_MS - 1);
  });
  assert.equal(result.current.copied, true, 'one millisecond short is still inside the tick');

  act(() => {
    vi.advanceTimersByTime(1);
  });
  assert.equal(result.current.copied, false);
});

test('a second copy restarts the two-second window instead of the first timer clearing it early', async () => {
  const { result } = renderHook(() => useCopyFeedback('MCP endpoint'));

  await act(async () => {
    await result.current.copy('first');
  });
  act(() => {
    vi.advanceTimersByTime(COPIED_TICK_MS - 500);
  });

  await act(async () => {
    await result.current.copy('second');
  });
  act(() => {
    vi.advanceTimersByTime(COPIED_TICK_MS - 1);
  });
  assert.equal(result.current.copied, true);

  act(() => {
    vi.advanceTimersByTime(1);
  });
  assert.equal(result.current.copied, false);
});

test('a failed copy logs its label and leaves the tick down', async () => {
  mocks.copyTextToClipboard.mockRejectedValue(copyError);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { result } = renderHook(() => useCopyFeedback('OAuth client secret'));

  await act(async () => {
    await result.current.copy('secret-value');
  });

  assert.equal(result.current.copied, false);
  expect(errorSpy).toHaveBeenCalledWith('Failed to copy OAuth client secret:', copyError);
});

test('the failure log names the label the caller passed, not a shared constant', async () => {
  mocks.copyTextToClipboard.mockRejectedValue(copyError);
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const endpoint = renderHook(() => useCopyFeedback('MCP endpoint'));
  const secret = renderHook(() => useCopyFeedback('OAuth client secret'));

  await act(async () => {
    await endpoint.result.current.copy('endpoint');
    await secret.result.current.copy('secret');
  });

  assert.deepEqual(
    errorSpy.mock.calls.map((call) => call[0]),
    ['Failed to copy MCP endpoint:', 'Failed to copy OAuth client secret:'],
  );
});
