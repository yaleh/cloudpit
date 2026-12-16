import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type {
  AppTab,
  Project,
  ProjectSession,
  QuayGanttLanes,
  QuayInFlightTask,
  QuaySessionMentionGoal,
  QuaySessionMentionTask,
  QuaySessionMentionsReading,
  QuaySnapshot,
} from '@/shared/types';
import { cn, formatRelativeTime } from '@/shared/utils';
import {
  QUAY_IN_FLIGHT_PHASE_META,
  QUAY_TASK_BADGE_BASE_CLASS,
  QUAY_TASK_STATUS_BADGE_CLASSES,
} from '@/shared/constants';
import enCommon from '@/modules/i18n/locales/en/common.json';
import LoopPulseGantt from '@/modules/quay/LoopPulseGantt';
import QuayPanel from '@/modules/quay/QuayPanel';
import SessionPulse from '@/modules/quay/SessionPulse';
import {
  readPulseWindowHours,
  pulseWindowStorageKey,
} from '@/modules/quay/hooks/useSessionPulse';

/**
 * The title bar's Loop pulse entry (gap-workspace-header-quay-pulse-trigger-and-session-popover).
 *
 * The trigger's polling and the popover's one-shot list are exercised through the real
 * components: the network hop is the only stub. Everything else — the header-width breakpoint,
 * the shared bar-colour vocabulary, the per-project window storage, the sort/fold of the list —
 * is read back off the DOM, because those are the properties the task is defined by.
 */

const apiMock = vi.hoisted(() => ({
  quayLanes: vi.fn(),
  quaySessionMentions: vi.fn(),
  quaySnapshot: vi.fn(),
}));
vi.mock('@/shared/api', () => ({ api: apiMock }));

vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({
    plugins: [],
    loading: false,
    pluginsError: null,
    refreshPlugins: async () => {},
    installPlugin: async () => ({ success: true }),
    uninstallPlugin: async () => ({ success: true }),
    updatePlugin: async () => ({ success: true }),
    togglePlugin: async () => ({ success: true, error: null }),
  }),
  // The workspace tab strip has no plugin in this fixture, so the icon never renders.
  PluginIcon: () => null,
}));

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['common'],
  defaultNS: 'common',
  resources: { en: { common: enCommon } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

/** A ResizeObserver double whose callbacks the cases drive with an explicit header width. */
type ObserverRecord = {
  target: Element | null;
  fire: (width: number) => void;
};
const observers: ObserverRecord[] = [];

class TestResizeObserver {
  private readonly callback: ResizeObserverCallback;
  private target: Element | null = null;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    const record: ObserverRecord = {
      target: null,
      fire: (width: number) => {
        this.callback(
          [{ target: this.target, contentRect: { width } } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      },
    };
    // Keep one record per instance, but expose the target through the record's getter below.
    Object.defineProperty(record, 'target', { get: () => this.target });
    observers.push(record);
  }

  observe(target: Element): void {
    this.target = target;
  }

  unobserve(): void {}

  // The widths are always filtered by target, so a record whose callback would fire after a
  // disconnect is harmless here; there is nothing to unregister.
  disconnect(): void {}
}
globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function fireHeaderWidth(width: number): Promise<void> {
  const header = document.querySelector('header[data-app-header]');
  assert.ok(header, 'premise: the harness must render a header');
  await act(async () => {
    for (const record of observers.filter((candidate) => candidate.target === header)) {
      record.fire(width);
    }
  });
}

const jsonResponse = (body: unknown, ok = true, status = 200): Response =>
  ({ ok, status, json: async () => body }) as Response;

const NOW = Date.parse('2026-02-01T12:00:00.000Z');
const HOUR = 3_600_000;

const PROJECT: Project = {
  projectId: 'proj-a',
  displayName: 'Quay probe',
  fullPath: '/repo',
  hasQuayConfig: true,
};
const SESSION: ProjectSession = { id: 's1', projectId: 'proj-a' } as ProjectSession;

const interval = (
  taskId: string,
  phase: string | null,
  finalState: string | null,
  startHoursAgo: number,
  endHoursAgo: number,
) => ({
  taskId,
  runId: `run-${taskId}`,
  startMs: NOW - startHoursAgo * HOUR,
  endMs: NOW - endHoursAgo * HOUR,
  phase,
  finalState,
  fanInOutcome: null,
});

/** One interval per state the card and the trigger must colour identically. */
const FOUR_STATE_GANTT: QuayGanttLanes = {
  windowHours: 3,
  nowMs: NOW,
  lanes: [[
    interval('t-completed', null, 'completed', 2.5, 2),
    interval('t-failed', null, 'failed', 2.4, 1.9),
    interval('t-timed-out', null, 'timed-out', 2.3, 1.8),
    interval('t-fanin', 'fan-in', null, 1.5, 0),
  ]],
  overflow: 0,
};

const EMPTY_GANTT: QuayGanttLanes = { windowHours: 3, nowMs: NOW, lanes: [[], [], [], [], []], overflow: 0 };

const lanesReading = (gantt: QuayGanttLanes | null) => ({
  ok: true,
  gantt,
  ganttUnavailable: gantt === null ? 'lanes-read-failed' : null,
  generatedAt: new Date(NOW).toISOString(),
});

const MENTION_TASKS: QuaySessionMentionTask[] = [
  { taskId: 't-impl', title: 'Implementing task', status: 'ready', phase: 'implementing', goalId: 'GOAL-1', mentionCount: 2, lastMentionAt: new Date(NOW - 120_000).toISOString() },
  { taskId: 't-fanin', title: 'Fan-in task', status: 'ready', phase: 'fan-in', goalId: 'GOAL-1', mentionCount: 1, lastMentionAt: null },
  { taskId: 't-awaiting', title: 'Awaiting land task', status: 'ready', phase: 'awaiting-land', goalId: null, mentionCount: 1, lastMentionAt: null },
  { taskId: 't-landed', title: 'Landed task', status: 'ready', phase: 'landed', goalId: null, mentionCount: 1, lastMentionAt: null },
];

const MENTION_GOALS: QuaySessionMentionGoal[] = [
  { goalId: 'GOAL-1', title: 'Active goal', status: 'active', viaTaskCount: 2, mentionedDirectly: false, criteriaTotal: 2, criteriaAchieved: 1 },
  { goalId: 'GOAL-2', title: 'Achieved goal', status: 'achieved', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: 1, criteriaAchieved: 1 },
];

const mentionsReading = (
  tasks: QuaySessionMentionTask[] = MENTION_TASKS,
  goals: QuaySessionMentionGoal[] = MENTION_GOALS,
  transcript: QuaySessionMentionsReading['transcript'] = 'ok',
) => ({
  ok: true,
  sessionId: 's1',
  projectId: 'proj-a',
  tasks,
  goals,
  transcript,
  generatedAt: new Date(NOW).toISOString(),
});

/**
 * The project snapshot behind the popover's counts band and in-flight list. Every reading the
 * task renders is populated here; each case overrides exactly the field it is about, so a null
 * arm and an empty arm differ in one place only.
 */
const snapshotReading = (overrides: Partial<QuaySnapshot> = {}): QuaySnapshot => ({
  projectId: 'proj-a',
  projectPath: '/repo',
  generatedAt: new Date(NOW).toISOString(),
  cached: false,
  driver: null,
  tasks: {
    total: 6,
    byStatus: { ready: 2, done: 3, 'needs-human': 1 },
    ready: 2,
    needsHuman: 1,
    done: 3,
    recent: [],
  },
  goals: {
    total: 5,
    achieved: 4,
    breakdown: { byStatus: { active: 1, achieved: 4 }, recent: [] },
  },
  adrs: null,
  configIssues: null,
  tests: { current: null, recentRounds: [] },
  fanIn: { recent: [] },
  inFlight: [],
  gantt: null,
  ganttUnavailable: null,
  dashboardUrl: null,
  warnings: [],
  ...overrides,
});

const trigger = (): HTMLButtonElement => {
  const element = document.querySelector('[data-testid="quay-pulse-trigger"]') as HTMLButtonElement | null;
  assert.ok(element, 'the quay pulse trigger must be rendered');
  return element;
};
const popover = (): HTMLElement | null =>
  document.querySelector('[data-testid="quay-pulse-popover"]');

async function openPopover(): Promise<void> {
  fireEvent.click(trigger());
  await flush();
}

/**
 * A textarea shaped like the composer's suggestion-chip handler: on Escape it calls
 * `preventDefault()` and `stopPropagation()` and counts the call. The popover must claim the
 * key before this ever runs; when it is the one that runs, the popover lost.
 */
function EscapeSwallowingTextarea({ onEscape }: { onEscape: () => void }) {
  return (
    <textarea
      data-testid="escape-swallowing-textarea"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onEscape();
        }
      }}
    />
  );
}

/** A header wrapper for the trigger; the popover measures its closest `header[data-app-header]`. */
function PulseHarness({
  projectId = 'proj-a',
  sessionId = 's1',
  isMobile = false,
  compact = false,
  onOpenQuayPanel = () => {},
}: {
  projectId?: string;
  sessionId?: string | null;
  isMobile?: boolean;
  /** The phone title row's 64×14 thumbnail. It changes the shape, never the click semantics. */
  compact?: boolean;
  onOpenQuayPanel?: () => void;
}) {
  return (
    <header data-app-header>
      <SessionPulse
        projectId={projectId}
        sessionId={sessionId}
        isMobile={isMobile}
        compact={compact}
        onOpenQuayPanel={onOpenQuayPanel}
      />
    </header>
  );
}

beforeEach(() => {
  // jsdom does not implement scrollIntoView; the header's active-tab scroll effect calls it
  // from a requestAnimationFrame, which lands after the synchronous assertions below.
  Element.prototype.scrollIntoView = () => {};
  observers.length = 0;
  window.localStorage.clear();
  apiMock.quayLanes.mockReset();
  apiMock.quaySessionMentions.mockReset();
  apiMock.quaySnapshot.mockReset();
  apiMock.quayLanes.mockResolvedValue(jsonResponse(lanesReading(FOUR_STATE_GANTT)));
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading()));
  apiMock.quaySnapshot.mockResolvedValue(jsonResponse(snapshotReading()));
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 });
});

afterEach(() => {
  vi.useRealTimers();
  // The visibility override is an own property; removing it restores jsdom's prototype getter.
  delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
});

/* ── 显隐 ─────────────────────────────────────────────────────────────── */

// The `shouldShowQuayTab` gate itself lives in the project-workspace test
// (`workspaceTabsResponsive.test.tsx`), because this module must not import that one.
test('a quay project renders the trigger on desktop and mobile', async () => {
  const desktop = render(<PulseHarness />);
  await flush();
  assert.ok(desktop.container.querySelector('[data-testid="quay-pulse-trigger"]'), 'desktop trigger');

  desktop.unmount();
  const mobile = render(<PulseHarness isMobile />);
  await flush();
  assert.ok(mobile.container.querySelector('[data-testid="quay-pulse-trigger"]'), 'mobile trigger');
});

/* ── 形态切换 ─────────────────────────────────────────────────────────── */

test('the trigger shape follows the HEADER width, and mobile is always the pulse strip', async () => {
  // The viewport is wide in this case: the 959 px reading must therefore come from the header,
  // not from the window. Falsifying the criterion by switching to `window.innerWidth` reds it.
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });
  render(<PulseHarness />);
  await flush();

  await fireHeaderWidth(1000);
  assert.equal(trigger().getAttribute('data-variant'), 'wide', '1000 px header is the mini gantt');
  assert.equal(trigger().style.width, '110px', 'the wide trigger is 110 px');

  await fireHeaderWidth(959);
  assert.equal(trigger().getAttribute('data-variant'), 'narrow', '959 px header is the pulse strip');
  assert.equal(trigger().style.width, '43px', 'the narrow trigger is 43 px');
});

test('mobile is the pulse strip at any header width', async () => {
  render(<PulseHarness isMobile />);
  await flush();

  await fireHeaderWidth(2000);
  assert.equal(trigger().getAttribute('data-variant'), 'narrow');
  assert.equal(trigger().style.width, '43px');
});

/* ── 手机 compact 形态 ────────────────────────────────────────────────── */

test('compact: the phone thumbnail keeps its 64×14 shape', async () => {
  render(<PulseHarness isMobile compact />);
  await flush();

  assert.equal(trigger().getAttribute('data-variant'), 'compact', 'the phone shape is the compact one');
  assert.equal(trigger().style.width, '64px');
  assert.equal(trigger().style.height, '14px');
  // The shape must not need a measurement to resolve: compact wins over every header width.
  await fireHeaderWidth(2000);
  assert.equal(trigger().getAttribute('data-variant'), 'compact');
  assert.equal(trigger().style.width, '64px');
});

test('compact: a press toggles the same popover and never switches to the Quay tab', async () => {
  const onOpenQuayPanel = vi.fn();
  render(<PulseHarness isMobile compact onOpenQuayPanel={onOpenQuayPanel} />);
  await flush();

  assert.equal(trigger().getAttribute('aria-haspopup'), 'dialog', 'the thumbnail opens a dialog');
  assert.equal(trigger().getAttribute('aria-expanded'), 'false');

  fireEvent.click(trigger());
  await flush();
  assert.ok(popover(), 'the compact trigger must render the popover');
  assert.equal(trigger().getAttribute('aria-expanded'), 'true');
  assert.equal(
    onOpenQuayPanel.mock.calls.length,
    0,
    'opening the popover is not opening the Quay panel',
  );

  fireEvent.click(trigger());
  await flush();
  assert.equal(popover(), null, 'a second press closes the popover');
  assert.equal(trigger().getAttribute('aria-expanded'), 'false');
  assert.equal(onOpenQuayPanel.mock.calls.length, 0);
});

test('compact: the popover’s footer button is the one press that opens the full Quay panel', async () => {
  const onOpenQuayPanel = vi.fn();
  render(<PulseHarness isMobile compact onOpenQuayPanel={onOpenQuayPanel} />);
  await flush();
  await openPopover();

  const openPanel = document.querySelector('[data-testid="quay-pulse-open-panel"]') as HTMLElement | null;
  assert.ok(openPanel, 'the open popover must offer the way into the full panel');
  assert.equal(onOpenQuayPanel.mock.calls.length, 0, 'premise: merely opening the popover did not switch');

  await act(async () => {
    fireEvent.click(openPanel);
  });
  assert.equal(onOpenQuayPanel.mock.calls.length, 1, 'the footer button switches the tab exactly once');
  assert.equal(popover(), null, 'opening the full panel dismisses the popover');
});

/* ── 常态与点击态 ─────────────────────────────────────────────────────── */

test('the trigger is borderless and transparent at rest, accent-filled and expanded when open', async () => {
  render(<PulseHarness />);
  await flush();

  const classes = Array.from(trigger().classList);
  assert.ok(!classes.includes('bg-accent'), `closed trigger must not carry bg-accent: ${classes.join(' ')}`);
  assert.ok(!classes.some((name) => name === 'border' || name.startsWith('border-')), `closed trigger must carry no border: ${classes.join(' ')}`);
  assert.equal(trigger().getAttribute('aria-haspopup'), 'dialog');
  assert.equal(trigger().getAttribute('aria-expanded'), 'false');
  assert.ok((trigger().getAttribute('aria-label') ?? '').length > 0, 'the trigger needs a non-empty aria-label');
  assert.ok(classes.includes('focus-visible:ring-2'), 'keyboard focus ring');
  assert.ok(classes.includes('focus-visible:ring-primary/60'), 'keyboard focus ring colour');

  await openPopover();
  assert.ok(trigger().classList.contains('bg-accent'), 'the open trigger is accent-filled');
  assert.equal(trigger().getAttribute('aria-expanded'), 'true');

  await act(async () => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });
  assert.equal(trigger().getAttribute('aria-expanded'), 'false');
});

/* ── 画法同源 ─────────────────────────────────────────────────────────── */

test('the trigger draws each state with the card’s own colour class', async () => {
  render(
    <>
      <PulseHarness />
      <LoopPulseGantt gantt={FOUR_STATE_GANTT} />
    </>,
  );
  await flush();

  for (const state of ['completed', 'failed', 'timed-out', 'fan-in']) {
    const mini = document.querySelector(`[data-testid="quay-pulse-bar"][data-state="${state}"]`);
    const card = document.querySelector(`[data-testid="quay-gantt-bar"][data-state="${state}"]`);
    assert.ok(mini, `the trigger must draw a ${state} bar`);
    assert.ok(card, `the card must draw a ${state} bar`);
    assert.equal(
      mini.getAttribute('class'),
      card.getAttribute('class'),
      `the ${state} bar must use the card's colour class in both surfaces`,
    );
  }
});

test('an empty lane set still draws the five guide lines, with no bars', async () => {
  apiMock.quayLanes.mockResolvedValue(jsonResponse(lanesReading(EMPTY_GANTT)));
  render(<PulseHarness />);
  await flush();

  assert.equal(document.querySelectorAll('[data-testid="quay-pulse-lane"]').length, 5);
  assert.equal(document.querySelectorAll('[data-testid="quay-pulse-bar"]').length, 0);
  assert.equal(document.querySelector('[data-testid="quay-pulse-degraded"]'), null);
});

test('an unreadable lane set draws the guides plus the amber degraded dot and no bars', async () => {
  apiMock.quayLanes.mockResolvedValue(jsonResponse(lanesReading(null)));
  render(<PulseHarness />);
  await flush();

  assert.equal(document.querySelectorAll('[data-testid="quay-pulse-lane"]').length, 5);
  assert.equal(document.querySelectorAll('[data-testid="quay-pulse-bar"]').length, 0);
  assert.ok(document.querySelector('[data-testid="quay-pulse-degraded"]'), 'the degraded dot must be shown');
});

/* ── 按项目存窗口 ─────────────────────────────────────────────────────── */

test('the window is stored per project in localStorage, never sent to the server', async () => {
  render(<PulseHarness projectId="proj-a" />);
  await flush();
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-a', 3], 'a project with no choice reads 3h');

  await openPopover();
  await act(async () => {
    fireEvent.click(document.querySelector('[data-testid="quay-gantt-window-6"]') as HTMLElement);
  });
  await flush();

  assert.equal(window.localStorage.getItem(pulseWindowStorageKey('proj-a')), '6');
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-a', 6], 'the trigger re-reads the lanes for the new window');
  // No other api channel exists in this mock: no save endpoint was called to persist the window.
  assert.equal(apiMock.quaySessionMentions.mock.calls.length, 1, 'only the popover list read ran');
});

test('switching projects reads each project’s own stored window', async () => {
  window.localStorage.setItem(pulseWindowStorageKey('proj-a'), '6');
  window.localStorage.setItem(pulseWindowStorageKey('proj-b'), '12');

  const view = render(<PulseHarness projectId="proj-a" />);
  await flush();
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-a', 6]);

  view.rerender(<PulseHarness projectId="proj-b" />);
  await flush();
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-b', 12], 'project B keeps its own 12h reading');
});

test('an absent, illegal or unparseable stored window falls back to 3', () => {
  assert.equal(readPulseWindowHours('absent-project'), 3);
  window.localStorage.setItem(pulseWindowStorageKey('five-project'), '5');
  assert.equal(readPulseWindowHours('five-project'), 3, '5 is not one of the card’s windows');
  window.localStorage.setItem(pulseWindowStorageKey('abc-project'), 'abc');
  assert.equal(readPulseWindowHours('abc-project'), 3, 'an unparseable value reads as the default');
  window.localStorage.setItem(pulseWindowStorageKey('twelve-project'), '12');
  assert.equal(readPulseWindowHours('twelve-project'), 12);
});

/* ── 轮询 ─────────────────────────────────────────────────────────────── */

test('lanes poll every 30 s without re-rendering the parent, pause when hidden and catch up when visible', async () => {
  vi.useFakeTimers();
  let renderCount = 0;

  function Parent() {
    // Counted in an effect (a render-time reassignment is flagged as a side effect): the effect
    // runs once per committed Parent render, which is exactly what the case measures.
    useEffect(() => {
      renderCount += 1;
    });
    return <PulseHarness />;
  }

  render(<Parent />);
  await flush();
  assert.equal(apiMock.quayLanes.mock.calls.length, 1, 'one initial read');

  for (let poll = 0; poll < 3; poll += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
  }
  assert.equal(apiMock.quayLanes.mock.calls.length, 4, 'three polls after the initial read');
  assert.equal(renderCount, 1, 'the poll state lives inside the memoized pulse component');

  let visibility: DocumentVisibilityState = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  assert.equal(apiMock.quayLanes.mock.calls.length, 4, 'a hidden page spawns no read');

  visibility = 'visible';
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
  });
  assert.equal(apiMock.quayLanes.mock.calls.length, 5, 'becoming visible catches up immediately');
});

/* ── 长窗口不轮询 ─────────────────────────────────────────────────────── */

test('a 24h window is the widest polled window: it still reads once per 30 s', async () => {
  vi.useFakeTimers();
  window.localStorage.setItem(pulseWindowStorageKey('proj-a'), '24');
  render(<PulseHarness />);
  await flush();
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-a', 24]);
  assert.equal(apiMock.quayLanes.mock.calls.length, 1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  assert.equal(apiMock.quayLanes.mock.calls.length, 2, '24h is still a live window');
});

test('7d/30d windows are read on open, switch and re-visible — never on the 30 s timer', async () => {
  vi.useFakeTimers();
  window.localStorage.setItem(pulseWindowStorageKey('proj-a'), '168');
  render(<PulseHarness />);
  await flush();
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-a', 168], 'opening reads the 7d window once');
  assert.equal(apiMock.quayLanes.mock.calls.length, 1);

  // Three poll intervals: a history window must not spawn a single one.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(90_000);
  });
  assert.equal(apiMock.quayLanes.mock.calls.length, 1, 'no timer is registered for a 7d window');

  // A window switch is a NEW reading and re-runs the effect exactly once.
  await openPopover();
  await act(async () => {
    fireEvent.click(document.querySelector('[data-testid="quay-gantt-window-720"]') as HTMLElement);
  });
  await flush();
  assert.equal(apiMock.quayLanes.mock.calls.length, 2, 'selecting 30d reads once');
  assert.deepEqual(apiMock.quayLanes.mock.calls.at(-1), ['proj-a', 720]);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(90_000);
  });
  assert.equal(apiMock.quayLanes.mock.calls.length, 2, 'switching to 30d does not arm a timer');

  // Re-visible is a fresh read for every window, even an unpolled one.
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
  });
  assert.equal(apiMock.quayLanes.mock.calls.length, 3, 're-visible triggers exactly one read');
});

test('the tab and popover windows persist under different keys and never overwrite each other', async () => {
  // The Quay tab owns `quay-tab-window:<id>`; the title bar popover owns
  // `quay-pulse-window:<id>`. Changing one must leave the other untouched — they are separate
  // settings even when they name the same project.
  window.localStorage.setItem('quay-tab-window:proj-a', '12');
  window.localStorage.setItem(pulseWindowStorageKey('proj-a'), '6');

  render(<PulseHarness />);
  await flush();
  assert.equal(trigger().getAttribute('data-window-hours'), '6', 'the popover reads its OWN key');

  await openPopover();
  await act(async () => {
    fireEvent.click(document.querySelector('[data-testid="quay-gantt-window-24"]') as HTMLElement);
  });
  await flush();

  assert.equal(window.localStorage.getItem(pulseWindowStorageKey('proj-a')), '24');
  assert.equal(window.localStorage.getItem('quay-tab-window:proj-a'), '12', 'the tab key is untouched');
});

test('a slow reply for the previous project cannot overwrite the new project’s view', async () => {
  let resolveSlow: (value: Response) => void = () => {};
  apiMock.quayLanes.mockImplementationOnce(
    () => new Promise<Response>((resolve) => {
      resolveSlow = resolve;
    }),
  );

  const slowGantt: QuayGanttLanes = {
    ...FOUR_STATE_GANTT,
    lanes: [[interval('slow-task', null, 'failed', 2, 1)]],
  };
  const fastGantt: QuayGanttLanes = {
    ...FOUR_STATE_GANTT,
    lanes: [[interval('fast-task', null, 'completed', 2, 1)]],
  };
  apiMock.quayLanes.mockResolvedValue(jsonResponse(lanesReading(fastGantt)));

  const view = render(<PulseHarness projectId="proj-a" />);
  await flush();

  view.rerender(<PulseHarness projectId="proj-b" />);
  await flush();
  assert.ok(document.querySelector('[data-testid="quay-pulse-bar"][data-state="completed"]'), 'project B’s reading is drawn');

  await act(async () => {
    resolveSlow(jsonResponse(lanesReading(slowGantt)));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(
    document.querySelector('[data-testid="quay-pulse-bar"][data-state="failed"]'),
    null,
    'the superseded project-A reply must be dropped',
  );
  assert.ok(document.querySelector('[data-testid="quay-pulse-bar"][data-state="completed"]'));
});

/* ── popover 几何与风格 ───────────────────────────────────────────────── */

test('the popover is a fixed dialog aligned with the transcript column, and its window drives both charts', async () => {
  render(<PulseHarness />);
  await flush();

  const header = document.querySelector('header[data-app-header]') as HTMLElement;
  header.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 1000, height: 60, top: 0, right: 1000, bottom: 60,
    left: 0, toJSON: () => ({}),
  }) as DOMRect;

  await openPopover();
  const panel = popover();
  assert.ok(panel, 'the popover must open');
  assert.equal(panel.getAttribute('role'), 'dialog');
  for (const required of ['rounded-xl', 'border', 'border-border', 'bg-popover', 'shadow-xl']) {
    assert.ok(panel.classList.contains(required), `the dialog must carry ${required}: ${panel.className}`);
  }

  // min(868, 1000 - 16) = 868; centred in a header that starts at 0.
  assert.equal(panel.style.width, '868px');
  assert.equal(panel.style.left, '66px');
  assert.equal(panel.style.top, '64px');

  assert.ok(panel.querySelector('[data-testid="quay-gantt"]'), 'the big gantt belongs in the popover');
  assert.ok(panel.querySelector('[data-testid="quay-gantt-windows"]'), 'the window selector belongs in the popover');

  await act(async () => {
    fireEvent.click(panel.querySelector('[data-testid="quay-gantt-window-6"]') as HTMLElement);
  });
  await flush();
  assert.equal(trigger().getAttribute('data-window-hours'), '6', 'the trigger follows the popover window');
  assert.equal(
    panel.querySelector('[data-testid="quay-gantt-window-6"]')?.getAttribute('aria-pressed'),
    'true',
    'the popover chart shows the selected window',
  );
});

test('the popover is viewport-wide on mobile', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
  render(<PulseHarness isMobile />);
  await flush();

  const header = document.querySelector('header[data-app-header]') as HTMLElement;
  header.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 390, height: 56, top: 0, right: 390, bottom: 56,
    left: 0, toJSON: () => ({}),
  }) as DOMRect;

  await openPopover();
  const panel = popover();
  assert.ok(panel);
  assert.equal(panel.style.width, '374px', 'viewport width minus the two 8 px margins');
  assert.equal(panel.style.left, '8px');
});

test('Goals and Tasks are sibling section containers whose headings share their own rows; the scroller has no padding', async () => {
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const panel = popover();
  assert.ok(panel);
  const goals = panel.querySelector('[data-testid="quay-pulse-goals"]');
  const tasks = panel.querySelector('[data-testid="quay-pulse-tasks"]');
  assert.ok(goals, 'the Goals section must render');
  assert.ok(tasks, 'the Tasks section must render');
  assert.equal(goals.parentElement, tasks.parentElement, 'the two sections are siblings');

  for (const [name, section] of [['goals', goals], ['tasks', tasks]] as const) {
    assert.ok(section.querySelector('h3'), `the ${name} heading lives in its own section`);
  }
  assert.ok(goals.querySelectorAll('[data-testid="quay-pulse-goal-row"]').length > 0, 'goal rows live in the Goals section');
  assert.ok(tasks.querySelectorAll('[data-testid="quay-pulse-task-row"]').length > 0, 'task rows live in the Tasks section');

  const list = panel.querySelector('[data-testid="quay-pulse-list"]') as HTMLElement;
  const paddingTokens = Array.from(list.classList).filter((name) => /^(p|px|py)-/.test(name));
  assert.deepEqual(paddingTokens, [], `the scroller must carry no padding class: ${list.className}`);
});

/* ── 行与徽标 ─────────────────────────────────────────────────────────── */

test('a task’s phase badge is byte-identical to the Quay panel’s in-flight badge', async () => {
  const inFlight: QuayInFlightTask[] = MENTION_TASKS.map((task, index) => ({
    taskId: task.taskId,
    phase: task.phase as QuayInFlightTask['phase'],
    startedAt: null,
    lastHeartbeat: new Date(NOW).toISOString(),
    workerPid: index + 1,
  }));
  const snapshot: QuaySnapshot = {
    projectId: 'proj-a',
    projectPath: '/repo',
    generatedAt: new Date(NOW).toISOString(),
    cached: false,
    driver: null,
    tasks: null,
    goals: null,
    adrs: null,
    configIssues: null,
    tests: { current: null, recentRounds: [] },
    fanIn: { recent: [] },
    inFlight,
    gantt: null,
    ganttUnavailable: 'lanes-read-failed',
    dashboardUrl: null,
    warnings: [],
  };

  render(
    <>
      <PulseHarness />
      <QuayPanel projectId="proj-a" view={{ status: 'loaded', snapshot }} onRefresh={() => {}} />
    </>,
  );
  await flush();
  await openPopover();

  for (const task of MENTION_TASKS) {
    const badge = document.querySelector(
      `[data-testid="quay-pulse-task-row"][data-task-id="${task.taskId}"] [data-testid="quay-pulse-task-badge"]`,
    );
    const cardBadge = document.querySelector(`[data-testid="quay-panel-inflight-phase-${task.phase}"]`);
    assert.ok(badge, `the popover must badge ${task.taskId}`);
    assert.ok(cardBadge, `the panel must badge ${task.taskId}`);
    assert.equal(
      badge.className,
      cardBadge.className,
      `${task.phase} must be the same badge in both surfaces`,
    );
    // The shared declaration is the premise of the equality above, not a replacement for it.
    assert.equal(
      badge.className,
      cn(QUAY_TASK_BADGE_BASE_CLASS, QUAY_IN_FLIGHT_PHASE_META[task.phase as QuayInFlightTask['phase']].className),
    );
  }
});

test('only a non-achieved goal draws the progress bar', async () => {
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const active = document.querySelector('[data-testid="quay-pulse-goal-row"][data-goal-id="GOAL-1"]');
  const achieved = document.querySelector('[data-testid="quay-pulse-goal-row"][data-goal-id="GOAL-2"]');
  assert.ok(active && achieved);
  assert.ok(active.querySelector('[data-testid="quay-pulse-goal-bar"]'), 'an active goal draws its bar');
  assert.equal(achieved.querySelector('[data-testid="quay-pulse-goal-bar"]'), null, 'an achieved goal draws no bar');
});

test('the goal bar is the measured criteria ratio, not a status constant', async () => {
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading([], [
    { goalId: 'GOAL-HALF', title: 'half its criteria', status: 'active', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: 2, criteriaAchieved: 1 },
    { goalId: 'GOAL-FULL', title: 'all its criteria', status: 'active', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: 1, criteriaAchieved: 1 },
  ])));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const fill = (goalId: string) => document.querySelector(
    `[data-testid="quay-pulse-goal-row"][data-goal-id="${goalId}"] [data-testid="quay-pulse-goal-bar-fill"]`,
  ) as HTMLElement | null;

  assert.equal(fill('GOAL-HALF')?.style.width, '50%', '1 of 2 criteria is half the bar');
  assert.equal(fill('GOAL-FULL')?.style.width, '100%', '1 of 1 criteria is the whole bar');
});

test('a goal with no linked criteria draws no bar and says so, never a 0/50% trough', async () => {
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading([], [
    { goalId: 'GOAL-NONE', title: 'no criteria', status: 'active', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: 0, criteriaAchieved: 0 },
    { goalId: 'GOAL-UNREAD', title: 'unreadable criteria', status: 'active', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: null, criteriaAchieved: null },
  ])));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const row = (goalId: string) => document.querySelector(
    `[data-testid="quay-pulse-goal-row"][data-goal-id="${goalId}"]`,
  );
  const none = row('GOAL-NONE');
  const unread = row('GOAL-UNREAD');
  assert.ok(none && unread);
  assert.equal(none.querySelector('[data-testid="quay-pulse-goal-bar"]'), null, '0 criteria means no bar');
  assert.ok(none.querySelector('[data-testid="quay-pulse-goal-no-ac"]'), 'the row says no AC is linked');
  assert.match(none.textContent ?? '', /no AC linked/);
  assert.equal(unread.querySelector('[data-testid="quay-pulse-goal-bar"]'), null, 'unreadable means no bar');
  assert.equal(unread.querySelector('[data-testid="quay-pulse-goal-no-ac"]'), null, 'unreadable is not "no criteria"');
});

test('an active goal whose criteria are all achieved reads awaiting adjudication, and still reads active', async () => {
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading([], [
    { goalId: 'GOAL-DONE', title: 'all achieved', status: 'active', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: 2, criteriaAchieved: 2 },
    { goalId: 'GOAL-OPEN', title: 'one open', status: 'active', viaTaskCount: 0, mentionedDirectly: true, criteriaTotal: 2, criteriaAchieved: 1 },
  ])));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const row = (goalId: string) => document.querySelector(
    `[data-testid="quay-pulse-goal-row"][data-goal-id="${goalId}"]`,
  );
  const done = row('GOAL-DONE');
  const open = row('GOAL-OPEN');
  assert.ok(done && open);

  assert.match(done.textContent ?? '', /AC 2\/2 achieved/);
  assert.ok(done.querySelector('[data-testid="quay-pulse-goal-awaiting-adjudication"]'), 'all criteria achieved while active');
  assert.match(done.textContent ?? '', /awaiting adjudication/);
  assert.match(done.textContent ?? '', /active/, 'the status text still reads active until adjudicated');

  assert.equal(open.querySelector('[data-testid="quay-pulse-goal-awaiting-adjudication"]'), null, 'an open criterion is not awaiting adjudication');
});

test('in-flight and actionable tasks sort first; done and superseded fold under “Done · N”', async () => {
  const tasks: QuaySessionMentionTask[] = [
    { taskId: 't-todo', title: 'Todo', status: 'todo', phase: null, goalId: null, mentionCount: 1, lastMentionAt: null },
    { taskId: 't-done', title: 'Done task', status: 'done', phase: null, goalId: null, mentionCount: 1, lastMentionAt: null },
    { taskId: 't-needs', title: 'Needs human', status: 'needs-human', phase: null, goalId: null, mentionCount: 1, lastMentionAt: null },
    { taskId: 't-ready', title: 'Ready', status: 'ready', phase: null, goalId: null, mentionCount: 1, lastMentionAt: null },
    { taskId: 't-superseded', title: 'Superseded', status: 'superseded', phase: null, goalId: null, mentionCount: 1, lastMentionAt: null },
    { taskId: 't-flight', title: 'In flight', status: 'ready', phase: 'implementing', goalId: null, mentionCount: 1, lastMentionAt: null },
  ];
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading(tasks, [])));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const visibleIds = Array.from(document.querySelectorAll('[data-testid="quay-pulse-task-row"]')).map(
    (row) => row.getAttribute('data-task-id'),
  );
  assert.deepEqual(visibleIds, ['t-flight', 't-needs', 't-ready', 't-todo'], 'in-flight, then actionable, then the rest');

  const toggle = document.querySelector('[data-testid="quay-pulse-done-toggle"]');
  assert.ok(toggle, 'the folded Done group needs its toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'Done starts collapsed');
  assert.match(toggle.textContent ?? '', /Done · 2/, 'the toggle counts the folded rows');

  await act(async () => {
    fireEvent.click(toggle as HTMLElement);
  });
  const expandedIds = Array.from(document.querySelectorAll('[data-testid="quay-pulse-task-row"]')).map(
    (row) => row.getAttribute('data-task-id'),
  );
  assert.deepEqual(new Set(expandedIds), new Set([...visibleIds, 't-done', 't-superseded']), 'expanding shows every folded row');
});

test('when lanes are unreadable the list still renders, without phase badges, above an amber note', async () => {
  apiMock.quayLanes.mockResolvedValue(jsonResponse(lanesReading(null)));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  assert.ok(document.querySelector('[data-testid="quay-pulse-lanes-note"]'), 'the amber lanes note must show');
  const rows = document.querySelectorAll('[data-testid="quay-pulse-task-row"]');
  assert.ok(rows.length > 0, 'the list survives the lanes failure');
  const phaseLabels = Object.values(QUAY_IN_FLIGHT_PHASE_META).map((meta) => meta.label);
  for (const row of Array.from(rows)) {
    const badge = row.querySelector('[data-testid="quay-pulse-task-badge"]');
    assert.ok(badge);
    assert.ok(
      !phaseLabels.includes((badge.textContent ?? '').trim()),
      `a row must not claim a phase while lanes are unreadable; got "${badge.textContent}"`,
    );
  }
});

/* ── 四种状态 ─────────────────────────────────────────────────────────── */

test('the mention list has distinct loading, empty, unreadable and error states, none of which drops the gantt', async () => {
  // Loading: the read never settles for this arm.
  apiMock.quaySessionMentions.mockImplementationOnce(() => new Promise<Response>(() => {}));
  const loadingView = render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(document.querySelector('[data-testid="quay-pulse-loading"]'), 'the loading state');
  loadingView.unmount();

  // Empty: the read succeeded and named nothing.
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading([], [])));
  const emptyView = render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(document.querySelector('[data-testid="quay-pulse-empty"]'), 'the empty state');
  assert.ok(document.querySelector('[data-testid="quay-gantt"]'), 'the gantt survives an empty list');
  emptyView.unmount();

  // Transcript unreadable: the request succeeded, but the conversation itself could not be read.
  // This must NOT render as the empty state — that would report a failed read as "mentioned
  // nothing".
  apiMock.quaySessionMentions.mockResolvedValue(
    jsonResponse(mentionsReading([], [], 'unreadable')),
  );
  const unreadableView = render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(
    document.querySelector('[data-testid="quay-pulse-transcript-error"]'),
    'the transcript error state',
  );
  assert.ok(
    !document.querySelector('[data-testid="quay-pulse-empty"]'),
    'an unreadable transcript is not the empty state',
  );
  assert.ok(document.querySelector('[data-testid="quay-gantt"]'), 'the gantt survives an unreadable transcript');
  unreadableView.unmount();

  // List read failure: the lanes reading is unaffected.
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse({ ok: false, reason: 'boom' }, false, 500));
  render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(document.querySelector('[data-testid="quay-pulse-list-error"]'), 'the list error state');
  assert.ok(document.querySelector('[data-testid="quay-gantt"]'), 'the gantt survives a failed list read');
});

/* ── 取数时机 ─────────────────────────────────────────────────────────── */

test('session-mentions is read once per opening, never while closed and never polled', async () => {
  vi.useFakeTimers();
  render(<PulseHarness />);
  await flush();
  assert.equal(apiMock.quaySessionMentions.mock.calls.length, 0, 'a closed popover reads nothing');

  await openPopover();
  assert.equal(apiMock.quaySessionMentions.mock.calls.length, 1, 'opening reads exactly once');

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  assert.equal(apiMock.quaySessionMentions.mock.calls.length, 1, 'the open list is not polled');

  await act(async () => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });
  assert.equal(popover(), null, 'Escape closes the popover');

  await openPopover();
  assert.equal(apiMock.quaySessionMentions.mock.calls.length, 2, 'reopening reads again');
});

/* ── 项目读数：计数带与 in-flight 列表 ───────────────────────────────── */

test('the project snapshot is read once per opening with the current window, and never polled', async () => {
  vi.useFakeTimers();
  // A non-default window proves the request carries the popover's own value, not a constant.
  window.localStorage.setItem(pulseWindowStorageKey('proj-a'), '6');
  render(<PulseHarness />);
  await flush();
  assert.equal(apiMock.quaySnapshot.mock.calls.length, 0, 'a closed popover reads nothing');

  await openPopover();
  assert.equal(apiMock.quaySnapshot.mock.calls.length, 1, 'opening reads exactly once');
  assert.deepEqual(apiMock.quaySnapshot.mock.calls[0], ['proj-a', { hours: 6 }], 'the read carries the popover window');

  const lanesCallsBefore = apiMock.quayLanes.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  assert.equal(apiMock.quaySnapshot.mock.calls.length, 1, 'the open snapshot is not re-read on a timer');
  assert.equal(
    apiMock.quayLanes.mock.calls.length,
    lanesCallsBefore + 1,
    'the trigger still polls the lanes exactly once per 30 s, as before',
  );

  await act(async () => {
    fireEvent.keyDown(document, { key: 'Escape' });
  });
  assert.equal(popover(), null, 'Escape closes the popover');

  await openPopover();
  assert.equal(apiMock.quaySnapshot.mock.calls.length, 2, 'reopening reads the snapshot again');
});

test('the counts band badges every task and goal status, and counts this session from the mention list', async () => {
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const segment = (testId: string): HTMLElement => {
    const element = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    assert.ok(element, `${testId} must render`);
    return element;
  };

  // The band says these are the PROJECT's counts; the session line below is the only
  // conversation-scoped number.
  assert.match(segment('quay-pulse-counts').textContent ?? '', /Project/);

  for (const [status, count] of Object.entries({ ready: 2, done: 3, 'needs-human': 1 })) {
    const badge = segment(`quay-pulse-task-count-${status}`);
    assert.equal(badge.getAttribute('data-count'), String(count), `${status} task count`);
    assert.equal((badge.textContent ?? '').trim(), `${status} ${count}`, `${status} badge text`);
    assert.equal(
      badge.className,
      cn(QUAY_TASK_BADGE_BASE_CLASS, QUAY_TASK_STATUS_BADGE_CLASSES[status]),
      `${status} must use the shared status-badge pair`,
    );
  }

  for (const [status, count] of Object.entries({ active: 1, achieved: 4 })) {
    const badge = segment(`quay-pulse-goal-count-${status}`);
    assert.equal(badge.getAttribute('data-count'), String(count), `${status} goal count`);
    assert.equal((badge.textContent ?? '').trim(), `${status} ${count}`, `${status} goal badge text`);
  }

  assert.equal(
    (segment('quay-pulse-session-counts').textContent ?? '').trim(),
    'This session · 4 tasks · 2 goals',
    'the session line is the mention list’s own task and goal counts',
  );
});

test('an unread task group says “not read” and draws no zero, while the goal group still reports', async () => {
  apiMock.quaySnapshot.mockResolvedValue(jsonResponse(snapshotReading({ tasks: null })));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const taskGroup = document.querySelector('[data-testid="quay-pulse-task-counts"]') as HTMLElement | null;
  assert.ok(taskGroup, 'the task group must still occupy its place');
  assert.ok(
    taskGroup.querySelector('[data-testid="quay-pulse-task-counts-unavailable"]'),
    'an unread task group must say so',
  );
  assert.ok(
    !(taskGroup.textContent ?? '').includes('0'),
    `an unread group must not fabricate a zero: "${taskGroup.textContent}"`,
  );
  assert.equal(
    taskGroup.querySelectorAll('[data-testid^="quay-pulse-task-count-"]').length,
    0,
    'no status badge is drawn for an unread group',
  );

  // The goal group is an independent reading and still reports.
  assert.ok(document.querySelector('[data-testid="quay-pulse-goal-count-active"]'), 'goals still report');
});

test('the in-flight list draws one row per task with the panel’s phase badge and a session mention marker', async () => {
  const inFlight: QuayInFlightTask[] = [
    { taskId: 't-impl', phase: 'implementing', startedAt: new Date(NOW - 5 * 60_000).toISOString(), lastHeartbeat: new Date(NOW).toISOString(), workerPid: 11 },
    { taskId: 't-fanin', phase: 'fan-in', startedAt: new Date(NOW - 2 * HOUR).toISOString(), lastHeartbeat: new Date(NOW).toISOString(), workerPid: 12 },
    { taskId: 't-stranger', phase: 'awaiting-land', startedAt: null, lastHeartbeat: new Date(NOW).toISOString(), workerPid: 13 },
  ];
  apiMock.quaySnapshot.mockResolvedValue(jsonResponse(snapshotReading({ inFlight })));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const rows = Array.from(document.querySelectorAll('[data-testid="quay-pulse-inflight-row"]'));
  assert.equal(rows.length, 3, 'one row per in-flight task');

  const rowFor = (taskId: string) => {
    const row = document.querySelector(
      `[data-testid="quay-pulse-inflight-row"][data-task-id="${taskId}"]`,
    ) as HTMLElement | null;
    assert.ok(row, `a row for ${taskId}`);
    return row;
  };

  for (const task of inFlight) {
    const badge = rowFor(task.taskId).querySelector(
      `[data-testid="quay-pulse-inflight-phase-${task.phase}"]`,
    );
    assert.ok(badge, `${task.taskId} must carry its phase badge`);
    assert.equal(
      badge.className,
      cn(QUAY_TASK_BADGE_BASE_CLASS, QUAY_IN_FLIGHT_PHASE_META[task.phase].className),
      `${task.phase} must use QUAY_IN_FLIGHT_PHASE_META's badge`,
    );
    assert.ok(
      rowFor(task.taskId).querySelector('[data-testid="quay-pulse-inflight-elapsed"]'),
      `${task.taskId} must show how long it has run`,
    );
  }

  // MENTION_TASKS names t-impl and t-fanin; t-stranger is not in this session's prose.
  for (const taskId of ['t-impl', 't-fanin']) {
    assert.ok(
      rowFor(taskId).querySelector('[data-testid="quay-pulse-inflight-mentioned"]'),
      `${taskId} is mentioned in this session and must be marked`,
    );
  }
  assert.equal(
    rowFor('t-stranger').querySelector('[data-testid="quay-pulse-inflight-mentioned"]'),
    null,
    'an unmentioned task must not carry the marker',
  );
});

test('an unread in-flight set and a read-but-empty set render different text', async () => {
  apiMock.quaySnapshot.mockResolvedValue(jsonResponse(snapshotReading({ inFlight: null })));
  const unread = render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(document.querySelector('[data-testid="quay-pulse-inflight-unavailable"]'), 'null says it was not read');
  assert.equal(document.querySelector('[data-testid="quay-pulse-inflight-empty"]'), null, 'null is not empty');
  unread.unmount();

  apiMock.quaySnapshot.mockResolvedValue(jsonResponse(snapshotReading({ inFlight: [] })));
  render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(document.querySelector('[data-testid="quay-pulse-inflight-empty"]'), '[] says nothing is running');
  assert.equal(document.querySelector('[data-testid="quay-pulse-inflight-unavailable"]'), null, 'empty is not unread');

  const emptyText = document.querySelector('[data-testid="quay-pulse-inflight-empty"]')?.textContent ?? '';
  assert.ok(!emptyText.includes('not read'), `the empty state must not borrow the unread wording: "${emptyText}"`);
});

test('a failed snapshot read degrades both project blocks but leaves the chart and session list standing', async () => {
  apiMock.quaySnapshot.mockRejectedValue(new Error('boom'));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  assert.ok(document.querySelector('[data-testid="quay-pulse-counts-error"]'), 'the counts band states the failure');
  assert.ok(document.querySelector('[data-testid="quay-pulse-inflight-error"]'), 'the in-flight block states the failure');
  assert.ok(document.querySelector('[data-testid="quay-gantt"]'), 'the chart is from the lanes read and survives');
  assert.ok(
    document.querySelectorAll('[data-testid="quay-pulse-task-row"]').length > 0,
    'the session mention list is an independent read and survives',
  );
});

/* ── 关闭与焦点 ───────────────────────────────────────────────────────── */

test('clicking outside closes the popover and returns focus to the trigger', async () => {
  render(<PulseHarness />);
  await flush();
  await openPopover();
  assert.ok(popover());

  await act(async () => {
    fireEvent.mouseDown(document.body);
  });
  assert.equal(popover(), null, 'an outside click closes the popover');
  assert.equal(document.activeElement, trigger(), 'focus returns to the trigger');
});

/* ── Escape 优先级 ────────────────────────────────────────────────────── */

test('Escape reaches the popover before a composer handler that swallows it', async () => {
  const composerEscape = vi.fn();
  render(
    <>
      <PulseHarness />
      <EscapeSwallowingTextarea onEscape={composerEscape} />
    </>,
  );
  await flush();
  await openPopover();

  const textarea = document.querySelector('[data-testid="escape-swallowing-textarea"]') as HTMLTextAreaElement | null;
  assert.ok(textarea, 'premise: the fixture textarea must render');
  textarea.focus();
  assert.equal(document.activeElement, textarea, 'premise: focus is in the fixture textarea');

  // ONE key. The old document-bubble listener never saw it: the React handler below called
  // preventDefault + stopPropagation first, which is exactly the reported bug.
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Escape' });
  });
  // Boolean forms here: a failing `assert.equal(popover(), null)` serialises the whole DOM node
  // into its message and OOM-kills the worker, hiding which assertion actually failed.
  assert.ok(popover() === null, 'a single Escape closes the popover');
  assert.equal(composerEscape.mock.calls.length, 0, 'the composer handler must not receive the key');
  // Cast because `assert.ok(active === textarea)` above narrowed `document.activeElement` to
  // HTMLTextAreaElement for the rest of the block; focus has moved by now.
  assert.ok((document.activeElement as HTMLElement | null) === trigger(), 'focus returns to the trigger');

  // Control 1: with the popover closed, the same key still reaches the fixture handler once.
  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Escape' });
  });
  assert.equal(composerEscape.mock.calls.length, 1, 'without a layer the key reaches the handler exactly once');
});

test('an open listbox keeps Escape for itself; the popover does not steal it', async () => {
  const composerEscape = vi.fn();
  render(
    <>
      <PulseHarness />
      <EscapeSwallowingTextarea onEscape={composerEscape} />
      <div role="listbox" aria-label="suggestions" />
    </>,
  );
  await flush();
  await openPopover();

  const textarea = document.querySelector('[data-testid="escape-swallowing-textarea"]') as HTMLTextAreaElement | null;
  assert.ok(textarea);
  textarea.focus();

  await act(async () => {
    fireEvent.keyDown(textarea, { key: 'Escape' });
  });
  assert.ok(popover() !== null, 'the popover must stay open while another floating layer owns Escape');
  assert.equal(composerEscape.mock.calls.length, 1, 'the key reaches the layer that owns it');
});

/* ── 文案：复数与相对时间 ─────────────────────────────────────────────── */

test('viaTasks follows the plural category: one task, two tasks', async () => {
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading([], [
    { goalId: 'GOAL-ONE', title: 'One task', status: 'active', viaTaskCount: 1, mentionedDirectly: false, criteriaTotal: 0, criteriaAchieved: 0 },
    { goalId: 'GOAL-TWO', title: 'Two tasks', status: 'active', viaTaskCount: 2, mentionedDirectly: false, criteriaTotal: 0, criteriaAchieved: 0 },
  ])));
  render(<PulseHarness />);
  await flush();
  await openPopover();

  const rowText = (goalId: string) =>
    document.querySelector(`[data-testid="quay-pulse-goal-row"][data-goal-id="${goalId}"]`)?.textContent ?? '';

  assert.ok(rowText('GOAL-ONE').includes('via 1 task'), `a single task reads "via 1 task", got "${rowText('GOAL-ONE')}"`);
  assert.ok(!rowText('GOAL-ONE').includes('via 1 tasks'), 'a single task must not read "via 1 tasks"');
  assert.ok(rowText('GOAL-TWO').includes('via 2 tasks'), `two tasks read "via 2 tasks", got "${rowText('GOAL-TWO')}"`);
});

test('a mention reads the shared relative time at every distance, clamped against clock skew', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);

  const at = (millisecondsAgo: number) => new Date(NOW - millisecondsAgo).toISOString();
  const ages: Array<[string, number]> = [
    ['t-30s', 30_000],
    ['t-5min', 5 * 60_000],
    ['t-3h', 3 * HOUR],
    ['t-29h', 29 * HOUR],
    ['t-3d', 3 * 24 * HOUR],
    // A stamp slightly in the future: clock skew must read as "now", never "in 5 minutes".
    ['t-skew', -5 * 60_000],
  ];
  const tasks: QuaySessionMentionTask[] = ages.map(([taskId, millisecondsAgo]) => ({
    taskId,
    title: taskId,
    status: 'ready',
    phase: null,
    goalId: null,
    mentionCount: 1,
    lastMentionAt: at(millisecondsAgo),
  }));
  apiMock.quaySessionMentions.mockResolvedValue(jsonResponse(mentionsReading(tasks, [])));

  render(<PulseHarness />);
  await flush();
  await openPopover();

  const readout = (taskId: string) =>
    document.querySelector(
      `[data-testid="quay-pulse-task-row"][data-task-id="${taskId}"] [data-testid="quay-pulse-mentioned-ago"]`,
    )?.textContent?.trim() ?? '';

  for (const [taskId, millisecondsAgo] of ages) {
    if (taskId === 't-skew') {
      continue;
    }
    const iso = at(millisecondsAgo);
    const expected = formatRelativeTime(iso, 'en');
    assert.equal(readout(taskId), `Mentioned ${expected}`, `${taskId} must use the shared formatter`);
  }

  assert.ok(!readout('t-29h').includes('min'), `29 hours must not read in minutes: "${readout('t-29h')}"`);
  // The clamp is the point of this arm: the shared formatter alone would say "in 5 minutes".
  assert.equal(formatRelativeTime(at(-5 * 60_000), 'en'), 'in 5 minutes', 'premise: an unclamped future stamp reads "in …"');
  assert.ok(!readout('t-skew').includes('in '), `a future stamp must not read "in …": "${readout('t-skew')}"`);
});
