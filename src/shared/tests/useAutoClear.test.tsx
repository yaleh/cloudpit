/**
 * `useAutoClear` — the single implementation of the "clear a transient status
 * after N ms" effect the three save-status controllers used to write by hand.
 *
 * The two production timings (2000 ms for MCP servers/settings, 6000 ms for
 * provider skills) are exercised as values so a future edit that hard-codes one
 * of them instead of taking the argument reds here.
 */
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAutoClear } from '@/shared/hooks/useAutoClear';

type SaveStatus = 'success' | 'error';

function useHarness(delayMs: number) {
  const [saveStatus, setSaveStatus] = useState<SaveStatus | null>(null);
  useAutoClear(saveStatus, setSaveStatus, delayMs);
  return { saveStatus, setSaveStatus };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useAutoClear', () => {
  it('schedules nothing while the value is null', () => {
    const { result } = renderHook(() => useHarness(2000));

    expect(result.current.saveStatus).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears a 2000 ms status exactly at the delay, not before', () => {
    const { result } = renderHook(() => useHarness(2000));

    act(() => {
      result.current.setSaveStatus('success');
    });

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(result.current.saveStatus).toBe('success');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.saveStatus).toBeNull();
  });

  it('keeps the 6000 ms provider-skills timing', () => {
    const { result } = renderHook(() => useHarness(6000));

    act(() => {
      result.current.setSaveStatus('error');
    });

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.saveStatus).toBe('error');

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(result.current.saveStatus).toBeNull();
  });

  it('restarts the delay when a new status lands before the old timer fires', () => {
    const { result } = renderHook(() => useHarness(2000));

    act(() => {
      result.current.setSaveStatus('success');
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    act(() => {
      result.current.setSaveStatus('error');
    });

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.saveStatus).toBe('error');

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.saveStatus).toBeNull();
  });

  it('cancels the pending clear on unmount', () => {
    const { result, unmount } = renderHook(() => useHarness(2000));

    act(() => {
      result.current.setSaveStatus('success');
    });
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
