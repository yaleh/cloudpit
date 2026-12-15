import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type {
  Clock,
  CockpitCard as CockpitCardData,
  CockpitCardOption,
  CockpitCardProviderDiagnostic,
} from '@/shared/types';
import { i18n } from '@/modules/i18n';
import CockpitColumn, {
  CockpitColumnKeyListener,
  CockpitColumnRegion,
} from '@/modules/cockpit/workspace/CockpitColumn';
import CockpitHeaderButton from '@/modules/cockpit/workspace/CockpitHeaderButton';
import { createCockpitCardController } from '@/modules/cockpit/derive/cockpitCardController';
import type { CockpitCardController } from '@/modules/cockpit/derive/cockpitCardController';
import { createCockpitColumnController } from '@/modules/cockpit/derive/cockpitColumnController';
import type {
  CockpitColumnController,
  CockpitColumnStorage,
} from '@/modules/cockpit/derive/cockpitColumnController';
import { CockpitColumnContext } from '@/modules/cockpit/hooks/useCockpitColumn';
import type { CockpitColumnBinding } from '@/modules/cockpit/hooks/useCockpitColumn';

/**
 * The PC column's rendered surface: the collapsed page is byte-identical to no column, the
 * expanded page carries the existing card list and the existing cockpit input, Details is pushed
 * inside with a way back, and the header badge is the controller's count.
 *
 * The hub and dictation hooks are stubbed: this criterion is about the column's frame, and the
 * real ones would open a websocket and a microphone. Everything else — the card controller, the
 * column controller, the card list, Details, the input, i18n — is the shipped code.
 */

vi.mock('@/modules/cockpit/hooks/useCockpitHub', () => ({
  useCockpitHub: () => ({
    state: { rev: 0 },
    connected: false,
    dispatch: vi.fn(),
    reportVisible: vi.fn(),
  }),
}));

vi.mock('@/modules/cockpit/hooks/useCockpitPushToTalk', () => ({
  useCockpitPushToTalk: () => ({ state: 'idle', inFlight: false, toggle: vi.fn() }),
}));

const NOW = Date.parse('2026-10-27T00:10:00.000Z');

const FAKE_CLOCK: Clock = {
  setTimeout: () => 1,
  clearTimeout: () => undefined,
  setInterval: () => 2,
  clearInterval: () => undefined,
  now: () => NOW,
};

function option(id: string, suggested = false): CockpitCardOption {
  return {
    id,
    label: id,
    does: `${id} does something`,
    suggested,
    source: 'provider',
    action: { executor: 'test.exec', params: { optionId: id } },
  };
}

function card(id: string, group = 'test', kind: CockpitCardData['kind'] = 'ask'): CockpitCardData {
  return {
    id,
    provider: 'test',
    revision: 1,
    kind,
    group,
    rank: 1,
    state: 'open',
    waitingSince: '2026-10-27T00:00:00.000Z',
    surfacedAt: '2026-10-27T00:00:01.000Z',
    subject: { uri: `cloudcli://test/${id}`, project: 'p1' },
    facts: [],
    options: [option('one', true), option('two')],
    ownReply: { executor: 'test.reply', params: {} },
    conversation: { sessionId: 'session-1' },
  };
}

type Fixture = {
  cards: CockpitCardController;
  column: CockpitColumnController;
};

async function fixture(options: {
  cardCount?: number;
  /** How many of the cards belong to the rescue group (the rest are an ordinary group). */
  rescueCount?: number;
  /** One kind per card, in provider order; omitted cards are `ask`. */
  kinds?: readonly CockpitCardData['kind'][];
  /** The layout row's width the column is laid out against (defaults to the 1440-window row). */
  workspaceWidth?: number;
  expanded?: boolean;
  storage?: CockpitColumnStorage | null;
  /** Replaces the generated read, so a case can change what the next read answers. */
  fetchCards?: () => Promise<{
    cards: CockpitCardData[];
    diagnostics?: CockpitCardProviderDiagnostic[];
  }>;
  /** The two transports the third action uses; omitted, the surface offers no discard. */
  dismiss?: (request: { cardId: string; revision: number }) => Promise<{ ok: boolean }>;
  confirm?: (request: { cardId: string; revision: number; optionId?: string }) => Promise<{
    executor: string;
    result: unknown;
  }>;
} = {}): Promise<Fixture> {
  const count = options.cardCount ?? 2;
  const rescueCount = options.rescueCount ?? 0;
  const cards = createCockpitCardController({
    fetchCards:
      options.fetchCards ??
      (async () => ({
        cards: Array.from({ length: count }, (_, index) =>
          card(
            `c${index + 1}`,
            index < rescueCount ? 'rescue' : 'test',
            options.kinds?.[index] ?? 'ask',
          ),
        ),
      })),
    confirm:
      options.confirm ?? (async () => ({ executor: 'test.exec', result: { ok: true } })),
    ...(options.dismiss === undefined ? {} : { dismiss: options.dismiss }),
    clock: FAKE_CLOCK,
    refreshIntervalMs: 0,
  });
  await cards.load();
  const column = createCockpitColumnController({
    cards,
    readWorkspaceWidth: () => options.workspaceWidth ?? 1151,
    storage: options.storage ?? null,
  });
  column.start();
  if (options.expanded === true) column.setExpanded(true);
  return { cards, column };
}

/** The stored frame, as `localStorage` would hold it; `dump` reads what the column wrote. */
function memoryStorage(): CockpitColumnStorage & { dump: () => string | null } {
  let value: string | null = null;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    dump: () => value,
  };
}

/**
 * jsdom ships no ResizeObserver. This stub records the element it observes and replays a width,
 * so a case proves the column follows the MEASURED row rather than the window.
 */
class StubResizeObserver {
  static instances: StubResizeObserver[] = [];
  observed: Element | null = null;
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    StubResizeObserver.instances.push(this);
  }
  observe(element: Element): void {
    this.observed = element;
  }
  unobserve(): void {}
  disconnect(): void {}
  emit(width: number): void {
    this.callback(
      [{ contentRect: { width } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

/** The observer watching the layout row — the only one whose width is the workspace. */
function rowObserver(): StubResizeObserver {
  const row = document.querySelector('[data-workspace-session-layout]');
  const observer = StubResizeObserver.instances.find((candidate) => candidate.observed === row);
  if (observer === undefined) throw new Error('nothing observes the workspace row');
  return observer;
}

/** The production binding's shape, driven by both controllers' subscriptions. */
function TestBinding({ fixture: f, children }: { fixture: Fixture; children: ReactNode }) {
  const cardsSnapshot = useSyncExternalStore(
    f.cards.subscribe,
    f.cards.getSnapshot,
    f.cards.getSnapshot,
  );
  const columnSnapshot = useSyncExternalStore(
    f.column.subscribe,
    f.column.getSnapshot,
    f.column.getSnapshot,
  );
  const binding = useMemo<CockpitColumnBinding>(
    () => ({
      snapshot: columnSnapshot,
      controller: f.column,
      cards: { snapshot: cardsSnapshot, controller: f.cards },
    }),
    [cardsSnapshot, columnSnapshot, f.cards, f.column],
  );
  return (
    <I18nextProvider i18n={i18n}>
      <CockpitColumnContext.Provider value={binding}>{children}</CockpitColumnContext.Provider>
    </I18nextProvider>
  );
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

/**
 * The shipped window listener for a fixture controller.
 *
 * Production mounts it inside `CockpitColumnBoundary`; that boundary also builds its own card
 * controller over real transports, so the criterion mounts the same component here.
 */
function KeysHost({ controller }: { controller: CockpitColumnController }) {
  return <CockpitColumnKeyListener controller={controller} />;
}

/** A window bubble probe: reads `defaultPrevented` after the shipped listener has run. */
function collectKeyEvents(): KeyboardEvent[] {
  const records: KeyboardEvent[] = [];
  window.addEventListener('keydown', (event) => records.push(event));
  return records;
}

describe('keyboard ownership', () => {
  it('leaves ArrowUp/Down to a focused transcript inside the session area', async () => {
    const f = await fixture({ expanded: true });
    const selectCard = vi.spyOn(f.cards, 'selectCard');
    render(
      <TestBinding fixture={f}>
        <KeysHost controller={f.column} />
        <CockpitColumnRegion>
          <div data-testid="transcript" tabIndex={-1} />
        </CockpitColumnRegion>
      </TestBinding>,
    );

    const transcript = screen.getByTestId('transcript');
    transcript.focus();
    const records = collectKeyEvents();

    fireEvent.keyDown(transcript, { key: 'ArrowDown' });
    fireEvent.keyDown(transcript, { key: 'ArrowUp' });
    fireEvent.keyDown(transcript, { key: 'PageDown' });
    fireEvent.keyDown(transcript, { key: 'PageUp' });

    const readings = records.map((event) => ({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
      active: (document.activeElement as HTMLElement | null)?.tagName ?? 'none',
    }));
    // eslint-disable-next-line no-console -- the criterion asks for the reading itself
    console.log(`[session-area] ${JSON.stringify(readings)} selectedCardId=${f.cards.getSnapshot().selectedCardId}`);
    expect(readings.map((reading) => reading.defaultPrevented)).toEqual([false, false, false, false]);
    expect(selectCard).not.toHaveBeenCalled();
    // The listener never reached the controller: the selection is exactly where loading left it.
    expect(f.cards.getSnapshot().selectedCardId).toBe('c1');
  });

  it('navigates cards when focus is inside the column frame', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <KeysHost controller={f.column} />
        <CockpitColumnRegion>
          <div data-testid="transcript" tabIndex={-1} />
        </CockpitColumnRegion>
      </TestBinding>,
    );

    const column = screen.getByTestId('cockpit-column');
    expect(column.hasAttribute('data-cockpit-column-root')).toBe(true);
    const focusTarget = within(column).getByTestId('cockpit-column-collapse');
    focusTarget.focus();
    const records = collectKeyEvents();

    fireEvent.keyDown(focusTarget, { key: 'ArrowDown' });
    const afterDown = f.cards.getSnapshot().selectedCardId;
    fireEvent.keyDown(focusTarget, { key: 'ArrowUp' });
    const afterUp = f.cards.getSnapshot().selectedCardId;

    const readings = records.map((event) => ({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
    }));
    // eslint-disable-next-line no-console -- the criterion asks for the reading itself
    console.log(`[column] ${JSON.stringify(readings)} afterDown=${afterDown} afterUp=${afterUp}`);
    expect(readings).toEqual([
      { key: 'ArrowDown', defaultPrevented: true },
      { key: 'ArrowUp', defaultPrevented: true },
    ]);
    expect(afterDown).toBe('c2');
    expect(afterUp).toBe('c1');
  });

  it('navigates cards when nothing owns the focus (the body is the resting owner)', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <KeysHost controller={f.column} />
        <CockpitColumnRegion>
          <div data-testid="transcript" tabIndex={-1} />
        </CockpitColumnRegion>
      </TestBinding>,
    );

    const records = collectKeyEvents();
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    // eslint-disable-next-line no-console -- the criterion asks for the reading itself
    console.log(
      `[body] defaultPrevented=${records[0]?.defaultPrevented} selectedCardId=${f.cards.getSnapshot().selectedCardId}`,
    );
    expect(records[0]?.defaultPrevented).toBe(true);
    expect(f.cards.getSnapshot().selectedCardId).toBe('c2');
  });

  it('consumes no arrow from anywhere while the column is collapsed', async () => {
    const f = await fixture({ expanded: false });
    render(
      <TestBinding fixture={f}>
        <KeysHost controller={f.column} />
        <CockpitColumnRegion>
          <div data-testid="transcript" tabIndex={-1} />
        </CockpitColumnRegion>
      </TestBinding>,
    );

    expect(screen.queryByTestId('cockpit-column')).toBeNull();
    const transcript = screen.getByTestId('transcript');
    transcript.focus();
    const records = collectKeyEvents();

    fireEvent.keyDown(transcript, { key: 'ArrowDown' });
    // Drop the focus owner so the body is the active element; a collapsed column must still refuse.
    transcript.blur();
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    const readings = records.map((event) => ({
      key: event.key,
      defaultPrevented: event.defaultPrevented,
    }));
    // eslint-disable-next-line no-console -- the criterion asks for the reading itself
    console.log(`[collapsed] ${JSON.stringify(readings)} selectedCardId=${f.cards.getSnapshot().selectedCardId}`);
    expect(readings).toEqual([
      { key: 'ArrowDown', defaultPrevented: false },
      { key: 'ArrowUp', defaultPrevented: false },
    ]);
    expect(f.cards.getSnapshot().selectedCardId).toBe('c1');
  });

  it('leaves the column’s own textarea every key, arrows included', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <KeysHost controller={f.column} />
        <CockpitColumnRegion>
          <div data-testid="transcript" tabIndex={-1} />
        </CockpitColumnRegion>
      </TestBinding>,
    );

    const textarea = within(screen.getByTestId('cockpit-column')).getByRole('textbox');
    textarea.focus();
    const records = collectKeyEvents();
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    // eslint-disable-next-line no-console -- the criterion asks for the reading itself
    console.log(
      `[column-input] defaultPrevented=${records[0]?.defaultPrevented} selectedCardId=${f.cards.getSnapshot().selectedCardId}`,
    );
    expect(records[0]?.defaultPrevented).toBe(false);
    expect(f.cards.getSnapshot().selectedCardId).toBe('c1');
  });
});

describe('collapsed', () => {
  it('draws nothing, so the page is structurally identical to one without a column', async () => {
    const f = await fixture({ expanded: false });

    const withoutColumn = render(
      <TestBinding fixture={f}>
        <div data-testid="session-page">session</div>
      </TestBinding>,
    );
    const withoutHtml = withoutColumn.container.innerHTML;
    withoutColumn.unmount();

    const withColumn = render(
      <TestBinding fixture={f}>
        <div data-testid="session-page">session</div>
        <CockpitColumn />
      </TestBinding>,
    );

    expect(screen.queryByTestId('cockpit-column')).toBeNull();
    expect(withColumn.container.innerHTML).toBe(withoutHtml);
  });

  it('keeps the header button, but draws no badge at zero cards', async () => {
    const f = await fixture({ cardCount: 0, expanded: false });
    render(
      <TestBinding fixture={f}>
        <CockpitHeaderButton />
      </TestBinding>,
    );
    expect(screen.getByTestId('cockpit-header-button')).toBeTruthy();
    expect(screen.queryByTestId('cockpit-header-badge')).toBeNull();
    expect(screen.getByTestId('cockpit-header-button').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('expanded', () => {
  it('draws the existing card list and the existing cockpit input in the column', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    const column = screen.getByTestId('cockpit-column');
    expect(column.getAttribute('data-cockpit-column-layout')).toBe('squeeze');
    expect(screen.getByTestId('cockpit-card-list')).toBeTruthy();
    expect(screen.getByTestId('cockpit-column-composer')).toBeTruthy();
    expect(screen.getByTestId('cockpit-input')).toBeTruthy();
    expect(screen.getByTestId('cockpit-card-count-summary').textContent).toContain('2');
  });

  it('draws the provider warning in the column list, from the same controller reading', async () => {
    const f = await fixture({
      expanded: true,
      fetchCards: async () => ({
        cards: [card('c1')],
        diagnostics: [
          {
            provider: 'quay-fleet',
            ok: true,
            reason: 'read output was cut at the 8 MiB bound',
            cards: 1,
            skippedLines: 0,
            cached: false,
            truncated: true,
          },
        ],
      }),
    });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    // One controller reading feeds the column header and the list; the warning rides the list.
    expect(f.cards.getSnapshot().providerWarnings).toHaveLength(1);
    expect(f.cards.getSnapshot().degraded).toBe(true);
    const warning = within(screen.getByTestId('cockpit-column')).getByTestId(
      'cockpit-card-provider-warning',
    );
    expect(warning.textContent).toContain('read output was cut at the 8 MiB bound');
    // The salvaged card stays visible; the warning does not replace the wall.
    expect(screen.getByTestId('cockpit-card-c1')).toBeTruthy();
  });

  it('pushes Details inside the column and the back button returns to the list', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    act(() => f.cards.openDetails('c1'));

    expect(screen.getByTestId('cockpit-column-details')).toBeTruthy();
    // The page variant's floating layer must not appear: Details is pushed INSIDE.
    expect(screen.queryByTestId('cockpit-card-details-layer')).toBeNull();
    expect(screen.getByTestId('cockpit-card-details').getAttribute('data-cockpit-card-details-inline')).toBe('true');

    fireEvent.click(screen.getByTestId('cockpit-column-back'));

    expect(screen.queryByTestId('cockpit-column-details')).toBeNull();
    expect(screen.getByTestId('cockpit-card-list')).toBeTruthy();
  });

  it('returns the list to the card it left when Details closes', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    const list = screen.getByTestId('cockpit-card-list');
    list.scrollTop = 320;
    fireEvent.click(
      within(screen.getByTestId('cockpit-card-c1')).getByTestId('cockpit-card-zone-a'),
    );
    expect(screen.getByTestId('cockpit-column-details')).toBeTruthy();
    // A browser clamps the section to 0 once Details replaces the overflowing list; jsdom does
    // not clamp on its own, so the clamp is stated here. The assertion is that Back puts the
    // list's own offset back instead of landing on the first card.
    list.scrollTop = 0;

    fireEvent.click(screen.getByTestId('cockpit-column-back'));

    expect(screen.getByTestId('cockpit-card-list')).toBe(list);
    expect(list.scrollTop).toBe(320);
  });

  it('offers the third action inside the pushed Details: cancel keeps it, discard returns to the list', async () => {
    let visible = [card('c1'), card('c2')];
    const dismissRequests: { cardId: string; revision: number }[] = [];
    const confirmRequests: unknown[] = [];
    const f = await fixture({
      expanded: true,
      fetchCards: async () => ({ cards: visible }),
      dismiss: async (request) => {
        dismissRequests.push(request);
        visible = visible.filter((entry) => entry.id !== request.cardId);
        return { ok: true };
      },
      confirm: async (request) => {
        confirmRequests.push(request);
        return { executor: 'test.exec', result: { ok: true } };
      },
    });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    act(() => f.cards.openDetails('c1'));
    // The first press opens the in-place confirmation inside the pushed Details; nothing sent.
    fireEvent.click(screen.getByTestId('cockpit-card-details-dismiss'));
    expect(screen.getByTestId('cockpit-card-details-dismiss-confirm')).toBeTruthy();
    expect(dismissRequests).toHaveLength(0);
    expect(confirmRequests).toHaveLength(0);

    // Cancel sends nothing and keeps the sheet reading the card.
    fireEvent.click(screen.getByTestId('cockpit-card-details-dismiss-cancel'));
    expect(screen.queryByTestId('cockpit-card-details-dismiss-confirm')).toBeNull();
    expect(screen.getByTestId('cockpit-column-details')).toBeTruthy();
    expect(dismissRequests).toHaveLength(0);

    // The second round discards through the dismiss channel only, and the successful re-read
    // returns the column to the list, where the one-line notice outlives the removed row.
    fireEvent.click(screen.getByTestId('cockpit-card-details-dismiss'));
    await act(async () => {
      await f.cards.confirmDismiss();
    });

    expect(dismissRequests).toEqual([{ cardId: 'c1', revision: 1 }]);
    expect(confirmRequests).toHaveLength(0);
    expect(screen.queryByTestId('cockpit-column-details')).toBeNull();
    expect(screen.getByTestId('cockpit-card-list')).toBeTruthy();
    expect(screen.queryByTestId('cockpit-card-c1')).toBeNull();
    expect(screen.getByTestId('cockpit-card-c2')).toBeTruthy();
    expect(screen.getByTestId('cockpit-card-dismiss-notice').getAttribute('data-ok')).toBe('true');
  });

  it('opens the card’s conversation on the left and marks it while the squeeze layout stays open', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    act(() => f.cards.openDetails('c1'));
    const link = screen.getByTestId('cockpit-card-conversation-link');
    fireEvent.click(link);

    expect(f.column.getSnapshot().openedCardId).toBe('c1');
    expect(f.column.getSnapshot().openedSessionId).toBe('session-1');
    expect(f.column.getSnapshot().expanded).toBe(true);
    expect(screen.getByTestId('cockpit-card-opened-in-session')).toBeTruthy();
  });
});

describe('the column title', () => {
  it('counts stuck cards by kind, so a rescue-group question is not called stuck', async () => {
    // The live shape: quay-fleet files every session-ask card in the rescue GROUP, while its
    // kind is `ask`/`need`/`decision`. Counting `card.group === 'rescue'` would read 7 stuck.
    const f = await fixture({
      cardCount: 7,
      rescueCount: 7,
      kinds: ['ask', 'ask', 'ask', 'ask', 'ask', 'need', 'decision'],
      expanded: true,
    });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    expect(f.cards.getSnapshot().typeCounts.stuck ?? 0).toBe(0);
    expect(screen.getByTestId('cockpit-card-count-summary').textContent).toContain('7 needs you');
    expect(screen.queryByTestId('cockpit-column-stuck-count')).toBeNull();
    const title = screen.getByTestId('cockpit-column-title').textContent ?? '';
    expect(title).not.toContain('stuck');
  });

  it('shows the stuck segment only when stuck cards exist, with the controller’s own count', async () => {
    const f = await fixture({
      cardCount: 5,
      // Every card is in the rescue group, but only two are kind `stuck`: a group-shaped count
      // would read 5, the kind count reads 2.
      rescueCount: 5,
      kinds: ['ask', 'stuck', 'need', 'stuck', 'decision'],
      expanded: true,
    });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    const controllerCount = f.cards.getSnapshot().typeCounts.stuck ?? 0;
    expect(controllerCount).toBe(2);
    expect(screen.getByTestId('cockpit-column-stuck-count').textContent).toBe(
      `${controllerCount} stuck`,
    );
    expect(screen.getByTestId('cockpit-card-count-summary').textContent).toContain('5 needs you');
    expect(screen.getByTestId('cockpit-column-title').textContent).toContain('2 stuck');
  });

  it('reads zero when no card is of kind stuck', async () => {
    const f = await fixture({ cardCount: 2, expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumn />
      </TestBinding>,
    );

    expect(screen.queryByTestId('cockpit-column-stuck-count')).toBeNull();
    expect(screen.getByTestId('cockpit-column-title').textContent).not.toContain('stuck');
  });

  it('draws ONE count line covering needs-you, waiting-for-fleet and answered, and fades the filter strip', async () => {
    // One card per state, so the line is a partition of what is on screen rather than a repeat of
    // one number: c1 is answered and awaiting the fleet's receipt, c2 was answered and the fleet
    // kept it (the server leaves a notice beside the card), c3 still needs the person.
    const cards = createCockpitCardController({
      fetchCards: async () => ({
        cards: [
          {
            ...card('c1'),
            feedback: {
              cardId: 'c1',
              revision: 1,
              feedbackId: 'f1',
              optionId: 'one',
              label: 'one',
              sentAt: new Date(NOW - 30_000).toISOString(),
              outcome: { executor: 'test.exec', ok: true },
              canResend: false,
            },
          },
          {
            ...card('c2'),
            feedbackNotice: { cardId: 'c2', feedbackId: 'f2', kind: 'kept' },
          },
          card('c3'),
        ],
      }),
      confirm: async () => ({ executor: 'test.exec', result: { ok: true } }),
      clock: FAKE_CLOCK,
      refreshIntervalMs: 0,
    });
    await cards.load();
    const column = createCockpitColumnController({
      cards,
      readWorkspaceWidth: () => 1151,
      storage: null,
    });
    column.start();
    column.setExpanded(true);
    render(
      <TestBinding fixture={{ cards, column }}>
        <CockpitColumn />
      </TestBinding>,
    );

    const summary = screen.getByTestId('cockpit-card-count-summary');
    expect(summary.textContent).toBe(
      '1 needs you · 1 waiting for the fleet · 1 answered cards still open',
    );
    // The old two-count header is gone: neither the column title's `N waiting for you` badge nor
    // the list's `N cards, M waiting...` sentence is rendered anywhere.
    expect(screen.queryByTestId('cockpit-column-count')).toBeNull();
    expect(screen.queryByText(/\d+ waiting for you/)).toBeNull();
    expect(screen.queryByText(/\d+ cards?, \d+ waiting for the fleet/)).toBeNull();

    // The horizontally scrolling filter strip ends under a fade, so a cut chip reads as "more to
    // the right" instead of as the end of the row.
    const chips = screen.getByTestId('cockpit-card-filter-types');
    expect(chips.getAttribute('style') ?? '').toContain('mask-image: linear-gradient');
  });
});

describe('the session layout', () => {
  it('places the squeeze column beside the whole session area, not inside its content', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumnRegion>
          <header data-testid="session-header">header</header>
          <div data-testid="session-content">content</div>
        </CockpitColumnRegion>
      </TestBinding>,
    );

    const column = screen.getByTestId('cockpit-column');
    const header = screen.getByTestId('session-header');
    const content = screen.getByTestId('session-content');
    const sessionArea = header.closest<HTMLElement>('[data-workspace-session-area]');
    expect(sessionArea).not.toBeNull();
    // The session area owns the header AND the content, but the column is its SIBLING: a column
    // inside the area would start below the header and the header would keep its full width.
    expect(sessionArea!.contains(content)).toBe(true);
    expect(sessionArea!.contains(column)).toBe(false);
    expect(column.parentElement).toBe(sessionArea!.parentElement);
  });

  it('draws the column’s own title row, whose collapse button drives the header button', async () => {
    const f = await fixture({ expanded: true });
    render(
      <TestBinding fixture={f}>
        <CockpitColumnRegion>
          <CockpitHeaderButton />
        </CockpitColumnRegion>
      </TestBinding>,
    );

    const column = screen.getByTestId('cockpit-column');
    expect(within(column).getByText('Cockpit')).toBeTruthy();
    expect(within(column).getByTestId('cockpit-card-count-summary').textContent).toContain('2');
    expect(screen.getByTestId('cockpit-header-button').getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(within(column).getByTestId('cockpit-column-collapse'));

    // ONE state: the column is gone and the header button reads the same collapse.
    expect(f.column.getSnapshot().expanded).toBe(false);
    expect(screen.queryByTestId('cockpit-column')).toBeNull();
    expect(screen.getByTestId('cockpit-header-button').getAttribute('aria-pressed')).toBe('false');
  });

  it('takes the layout from the measured workspace row, not from the window', async () => {
    vi.stubGlobal('ResizeObserver', StubResizeObserver);
    StubResizeObserver.instances = [];
    try {
      // The injected reading is the 1440-window row (1151 px). The stub then reports the row of
      // a 1280 window — 991 px once the 289 px sidebar has taken its share — which is where the
      // old viewport rule left the session 591 px.
      const f = await fixture({ expanded: true, workspaceWidth: 1151 });
      render(
        <TestBinding fixture={f}>
          <CockpitColumnRegion>
            <div data-testid="session-content">content</div>
          </CockpitColumnRegion>
        </TestBinding>,
      );
      const column = screen.getByTestId('cockpit-column');
      expect(column.getAttribute('data-cockpit-column-layout')).toBe('squeeze');
      expect(column.getAttribute('data-cockpit-column-width')).toBe('400');
      expect(1151 - Number(column.getAttribute('data-cockpit-column-width'))).toBeGreaterThanOrEqual(640);

      act(() => rowObserver().emit(991));

      // The width steps down to the readable minimum instead of clipping the session at 591.
      expect(column.getAttribute('data-cockpit-column-workspace')).toBe('991');
      expect(column.getAttribute('data-cockpit-column-layout')).toBe('squeeze');
      expect(column.getAttribute('data-cockpit-column-width')).toBe('320');
      expect(991 - Number(column.getAttribute('data-cockpit-column-width'))).toBe(671);
      expect(991 - Number(column.getAttribute('data-cockpit-column-width'))).toBeGreaterThanOrEqual(640);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never lets a dragged width squeeze the session under 640 px or rewrite the remembered width', async () => {
    // A drag to 720 px at a 991 px workspace would leave the session 271 px. The frame keeps the
    // session at its floor by drawing at the 351 px the floor allows, and `cockpit.column.v1`
    // keeps the person's 720 px so the column returns to it on a wider workspace.
    const storage = memoryStorage();
    const f = await fixture({ workspaceWidth: 991, expanded: true, storage });
    render(
      <TestBinding fixture={f}>
        <CockpitColumnRegion>
          <div data-testid="session-content">content</div>
        </CockpitColumnRegion>
      </TestBinding>,
    );
    const column = screen.getByTestId('cockpit-column');

    act(() => f.column.setWidth(720));

    expect(column.getAttribute('data-cockpit-column-layout')).toBe('squeeze');
    const drawn = Number(column.getAttribute('data-cockpit-column-width'));
    expect(drawn).toBe(351);
    expect(991 - drawn).toBeGreaterThanOrEqual(640);
    expect(JSON.parse(storage.dump() ?? '{}')).toMatchObject({ width: 720 });
  });
});

describe('the header badge', () => {
  it('mirrors the open-card count and shows 99+ above 99', async () => {
    const three = await fixture({ cardCount: 3, expanded: false });
    const first = render(
      <TestBinding fixture={three}>
        <CockpitHeaderButton />
      </TestBinding>,
    );
    expect(screen.getByTestId('cockpit-header-badge').textContent).toBe('3');
    first.unmount();

    const hundred = await fixture({ cardCount: 100, expanded: false });
    render(
      <TestBinding fixture={hundred}>
        <CockpitHeaderButton />
      </TestBinding>,
    );
    expect(screen.getByTestId('cockpit-header-badge').textContent).toBe('99+');
  });

  it('is pressed while the column is open, and becomes the phone layer door when the column is hidden', async () => {
    const open = await fixture({ expanded: true });
    const first = render(
      <TestBinding fixture={open}>
        <CockpitHeaderButton />
      </TestBinding>,
    );
    expect(screen.getByTestId('cockpit-header-button').getAttribute('aria-pressed')).toBe('true');
    first.unmount();

    // Under 900 px the column has nowhere to draw (`hidden`), so the same control is the phone
    // layer's door instead of disappearing: it keeps the same count and is never "pressed",
    // because there is no column to toggle. The old pin — absent below 900 px — belonged to the
    // superseded "a separate page" decision; `CockpitOverlay.test.tsx` is the behavioural reading
    // of what the door opens. The router stands in for the workspace because the door reads the
    // current address to decide between the layer and the standalone page.
    const phone = await fixture({ expanded: true, workspaceWidth: 500 });
    render(
      <MemoryRouter initialEntries={['/']}>
        <TestBinding fixture={phone}>
          <CockpitHeaderButton />
        </TestBinding>
      </MemoryRouter>,
    );
    const door = screen.getByTestId('cockpit-header-button');
    expect(door.getAttribute('aria-pressed')).toBe('false');
    expect(door.getAttribute('data-cockpit-column-count')).toBe('2');
    expect(door.getAttribute('aria-label')).toBe('Cards');
  });
});

/** Renders the column under a route whose `sessionId` is what the left pane shows. */
function renderAtSession(f: Fixture, sessionId: string) {
  return render(
    <MemoryRouter initialEntries={[`/session/${sessionId}`]}>
      <Routes>
        <Route
          path="/session/:sessionId"
          element={
            <TestBinding fixture={f}>
              <CockpitColumn />
            </TestBinding>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('the already-open-on-the-left marker', () => {
  it('marks a card whose conversation is the route session instead of rendering the link', async () => {
    const f = await fixture({ expanded: true });
    renderAtSession(f, 'session-1');

    act(() => f.cards.openDetails('c1'));

    expect(screen.getByTestId('cockpit-card-opened-in-session')).toBeTruthy();
    expect(screen.queryByTestId('cockpit-card-conversation-link')).toBeNull();
  });

  it('renders the link when the route session is a different conversation', async () => {
    const f = await fixture({ expanded: true });
    renderAtSession(f, 'session-2');

    act(() => f.cards.openDetails('c1'));

    expect(screen.getByTestId('cockpit-card-conversation-link')).toBeTruthy();
    expect(screen.queryByTestId('cockpit-card-opened-in-session')).toBeNull();
  });
});
