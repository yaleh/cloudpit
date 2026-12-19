import fs from 'node:fs';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The older-page auto-load asks at the loaded window's top edge, not two screens early. A steady
// scroll up issues nothing until the gesture arrives at the top; each older page is at least 50
// rows, and the prepend leaves the row the user was reading where it was. The superseded AC-216
// two-screen trigger assertions live in the rewritten `top edge older page` case.
//
// Real Chromium against the real backend + Vite client started by playwright.config.ts (isolated
// data dir). The transcript is the shared long-session seed (`e2e-transcript-jump`), opened
// through the sidebar; the viewport is moved by real wheel gestures, and the network reading this
// criterion is taken from the app's own requests as they are issued — no request is stubbed.

/** ChatMessagesPane's scroll container. */
const PANE = '.chat-messages-pane';
/** Session the seeded transcript belongs to; mirrors playwright.config.ts's own seed. */
const SESSION_ID = 'e2e-transcript-jump';
/** Display name the sidebar renders for it. */
const SESSION_NAME = 'transcript-jump';
/** The project row's accessible name starts with the workspace's basename. */
const PROJECT_NAME = 'transcript-jump-workspace';
/**
 * A short, wide pane: desktop layout (the sidebar sits beside the pane), and little enough height
 * that the seeded first page stands well above the loaded top edge — which is what makes the
 * request below the wheel's arrival at the edge rather than an open-time read.
 */
const VIEWPORT = { width: 1200, height: 460 };
/**
 * A tall viewport: the seeded first page (20 messages) fits with no scrollbar at
 * all, so no scroll report is raised and only direct intent can ask for the older
 * page. 5200 leaves headroom over the measured first page (~4650px at 1200 wide).
 */
const VIEWPORT_SHORT = { width: 1200, height: 5200 };
/**
 * Even taller, for the smaller seeded conversation whose assistant rows are
 * long: its first page must fit too, or a resize would leave the control's
 * absent state unreachable before the press under test.
 */
const VIEWPORT_NO_OLDER = { width: 1200, height: 8000 };
/**
 * The smaller seeded conversation the no-older phase opens. 48 messages load as
 * a 20-row first page plus one older page, so a single press exhausts it — which
 * is what makes the control's absent state reachable in the real UI.
 */
const FOLLOW_SESSION_ID = 'e2e-transcript-follow';
const FOLLOW_SESSION_NAME = 'transcript-follow';
const FOLLOW_PROJECT_NAME = 'transcript-follow-workspace';
/** The control's accessible name, from `session.messages.loadEarlier`. */
const LOAD_EARLIER = 'Load earlier messages';
/** The criterion's own page floor, in rows. */
const PAGE_FLOOR = 50;
/** The loaded-window top edge; mirrors `OLDER_PAGE_TOP_EDGE_PX` in the session policy. */
const TOP_EDGE_PX = 120;
/** The anchored row's offset may move by at most this, in CSS pixels. */
const DRIFT_PX = 1;

/**
 * One request the app issued for a session's persisted history, as it was issued.
 *
 * The pane's geometry and the row the app's own restore would anchor on are read in the same
 * synchronous step the fetch is made in — the same step `captureScrollRestoreState` runs in — so
 * this is the position the app prefetch-armed at, not a later one.
 */
type HistoryRequest = {
  t: number;
  limit: number;
  offset: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  /** Rows in the pane when the request was issued. */
  rows: number;
  /** The timestamp of the row the restore would anchor on, if one is on screen. */
  anchorStamp: string | null;
  /** That row's offset from the pane's top, in CSS pixels. */
  anchorOffset: number | null;
};

/**
 * Records every history request the app makes, with the pane as it stood when the request went out.
 *
 * Installed before the app's first script runs, so no request escapes it: the pane opens at the
 * bottom and the first scroll it reports is already a candidate for a prefetch. Wrapping `fetch`
 * changes nothing the app does — the native function is still called with the same arguments — it
 * only appends the reading.
 */
const installHistoryRequestRecorder = () => {
  const state: { requests: HistoryRequest[] } = { requests: [] };
  (window as unknown as { __historyRequests?: typeof state }).__historyRequests = state;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const raw = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const url = new URL(raw, window.location.origin);
      const limitParam = url.searchParams.get('limit');
      if (limitParam !== null && /\/api\/providers\/sessions\/[^/]+\/messages$/.test(url.pathname)) {
        const pane = document.querySelector('.chat-messages-pane') as HTMLElement | null;
        const limit = Number(limitParam);
        if (pane && Number.isFinite(limit)) {
          const paneTop = pane.getBoundingClientRect().top;
          const rows = Array.from(pane.querySelectorAll('[data-message-timestamp]')) as HTMLElement[];
          // The same anchor `captureScrollRestoreState` picks — the first row whose bottom is at or
          // below the pane's top — narrowed to rows carrying their timestamp so the row can be found
          // again after the prepend. `.chat-message` is MessageComponent's own element.
          const anchor = (Array.from(pane.querySelectorAll('.chat-message[data-message-timestamp]')) as HTMLElement[]).find(
            (element) => element.getBoundingClientRect().bottom >= paneTop,
          );
          state.requests.push({
            t: Math.round(performance.now()),
            limit,
            offset: Number(url.searchParams.get('offset') ?? '0'),
            scrollTop: pane.scrollTop,
            clientHeight: pane.clientHeight,
            scrollHeight: pane.scrollHeight,
            rows: rows.filter((row) => !row.parentElement?.closest('[data-message-timestamp]')).length,
            anchorStamp: anchor?.getAttribute('data-message-timestamp') ?? null,
            anchorOffset: anchor ? anchor.getBoundingClientRect().top - paneTop : null,
          });
        }
      }
    } catch {
      // A non-URL fetch argument is not one of ours; the real fetch below still runs.
    }
    return nativeFetch(input as RequestInfo, init);
  }) as typeof window.fetch;
};

/** Signs in, creating the account on the first run of the fixture database. */
const ensureSignedIn = async (page: Page) => {
  const shellReady = () =>
    page
      .locator('button:has-text("Create Account"), button:has-text("Settings"), #username')
      .first()
      .waitFor({ state: 'visible', timeout: 8_000 })
      .then(() => true, () => false);

  await page.goto('/');
  let ready = await shellReady();
  for (let attempt = 0; !ready && attempt < 3; attempt += 1) {
    await page.reload().catch(() => undefined);
    ready = await shellReady();
  }
  if (!ready) throw new Error('the app shell never rendered; the page had no Create Account / Settings / #username');

  const createAccount = page.getByRole('button', { name: 'Create Account' });
  const settings = page.getByRole('button', { name: 'Settings' }).first();
  if (await createAccount.count()) {
    await page.locator('#username').fill('e2euser');
    await page.locator('input[type=password]').nth(0).fill('e2epassword');
    await page.locator('input[type=password]').nth(1).fill('e2epassword');
    await createAccount.click();
    await page.getByPlaceholder('John Doe').fill('E2E User');
    await page.getByPlaceholder('john@example.com').fill('e2e@example.com');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Complete Setup' }).click();
    await expect(settings).toBeVisible({ timeout: 15_000 });
  } else if (await page.locator('#username').count()) {
    await page.locator('#username').fill('e2euser');
    await page.locator('input[type=password]').first().fill('e2epassword');
    await page.locator('form button[type=submit]').click();
    await expect(settings).toBeVisible({ timeout: 15_000 });
  }
};

/** The sidebar row for a seeded session. */
const sessionLink = (page: Page, name = SESSION_NAME) =>
  page.locator('a[href^="/session/"]').filter({ hasText: name });

/**
 * Opens a seeded session through the sidebar's own link — never by writing the
 * store or the URL. The jump session is the default; the no-older phase below
 * opens a smaller seeded conversation by name.
 */
const openSeededSession = async (
  page: Page,
  seeded: { name: string; projectName: string; sessionId: string } = {
    name: SESSION_NAME,
    projectName: PROJECT_NAME,
    sessionId: SESSION_ID,
  },
) => {
  const projectRow = () =>
    page.getByRole('button', { name: new RegExp(`^${seeded.projectName}`) }).first();
  await expect(projectRow(), 'indexing the seeded transcript must register its project').toBeVisible({ timeout: 30_000 });

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await sessionLink(page, seeded.name).isVisible().catch(() => false)) break;
    await projectRow().click();
    try {
      await expect(sessionLink(page, seeded.name)).toBeVisible({ timeout: 10_000 });
      break;
    } catch {
      // Collapsed again (or the click missed); the loop clicks once more.
    }
  }
  await expect(sessionLink(page, seeded.name)).toBeVisible({ timeout: 30_000 });
  await sessionLink(page, seeded.name).click({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/session/${seeded.sessionId}$`));
  await expect(page.locator(`${PANE} .chat-message`).first()).toBeVisible({ timeout: 30_000 });
};

type Geometry = { scrollTop: number; scrollHeight: number; clientHeight: number; gap: number };

/**
 * Reads the pane's geometry once a frame's rendering steps have run, so a write deferred to a
 * frame of its own has landed before the read.
 */
const readGeometry = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Geometry>((resolve) => {
        requestAnimationFrame(() => {
          setTimeout(() => {
            const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
            resolve({
              scrollTop: pane.scrollTop,
              scrollHeight: pane.scrollHeight,
              clientHeight: pane.clientHeight,
              gap: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
            });
          }, 0);
        });
      }),
  );

/** The number of rows the pane currently holds. */
const readRows = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    return (Array.from(pane.querySelectorAll('[data-message-timestamp]')) as HTMLElement[]).filter(
      (row) => !row.parentElement?.closest('[data-message-timestamp]'),
    ).length;
  });

/** Every history request the app has issued, newest last. */
const readHistoryRequests = (page: Page): Promise<HistoryRequest[]> =>
  page.evaluate(() =>
    JSON.parse(JSON.stringify(
      (window as unknown as { __historyRequests?: { requests: HistoryRequest[] } }).__historyRequests?.requests ?? [],
    )) as HistoryRequest[],
  );

/** The requests that asked for an older page — the criterion's own page floor. */
const readOlderPageRequests = async (page: Page): Promise<HistoryRequest[]> =>
  (await readHistoryRequests(page)).filter((request) => request.limit >= PAGE_FLOOR);

/**
 * Clears the request recorder, then waits until no new history request has been
 * issued for `quietMs`. A fresh open of a pane taller than its first page runs
 * the bounded attached-latest fill (older pages read without a gesture), so a
 * reading taken too early would attribute the fill's requests to the gesture.
 */
const settleHistoryReads = async (page: Page, quietMs = 800) => {
  const clear = () => page.evaluate(() => {
    const state = (window as unknown as { __historyRequests?: { requests: unknown[] } }).__historyRequests;
    if (state) state.requests.length = 0;
  });
  await clear();
  let last = 0;
  let quietSince = Date.now();
  for (let attempt = 0; attempt < 150; attempt += 1) {
    await page.waitForTimeout(100);
    const now = (await readHistoryRequests(page)).length;
    if (now !== last) {
      last = now;
      quietSince = Date.now();
      continue;
    }
    if (Date.now() - quietSince >= quietMs) {
      await clear();
      return;
    }
  }
  throw new Error('the history reads never went quiet');
};

/** The offset of a row's top from the pane's top, in CSS pixels — the row's place in the viewport. */
const readRowOffset = (page: Page, stamp: string) =>
  page.evaluate((target) => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    const row = (Array.from(pane.querySelectorAll('.chat-message[data-message-timestamp]')) as HTMLElement[]).find(
      (node) => node.getAttribute('data-message-timestamp') === target,
    );
    return row ? row.getBoundingClientRect().top - pane.getBoundingClientRect().top : null;
  }, stamp);

/**
 * Waits for the pane to stop moving, and returns the geometry it stopped at. The follow and the
 * prepend's restore are allowed to land a frame or more after the change that caused them, so the
 * steady state — not the first read — is what a measurement is taken from.
 */
const waitForSettledPane = async (page: Page): Promise<Geometry> => {
  let previous: Geometry | null = null;
  let stable = 0;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const current = await readGeometry(page);
    if (
      previous
      && Math.abs(current.scrollTop - previous.scrollTop) < 0.5
      && Math.abs(current.gap - previous.gap) < 0.5
    ) {
      stable += 1;
      if (stable >= 3) return current;
    } else {
      stable = 0;
    }
    previous = current;
    await page.waitForTimeout(80);
  }
  throw new Error('the transcript pane never stopped moving');
};

/**
 * Puts the pointer over the middle of the pane, so the wheel gestures land on the transcript. A
 * wheel is aimed at whatever is under the pointer, and the sidebar is beside the pane at this
 * width but over it at a phone's, so every gesture aims rather than inheriting a position.
 */
const pointAtPane = async (page: Page) => {
  const box = await page.locator(PANE).boundingBox();
  if (!box) throw new Error('the transcript pane has no box to aim a gesture at');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};

/** One assignment to an element's `scrollTop`, as it was made. */
type PaneWrite = { value: number; t: number; isPane: boolean };

/**
 * Records every assignment to `scrollTop` on any element, tagged with whether it was the transcript
 * pane. Installed before the wheel, so the write the prepend's anchor restore makes is caught.
 *
 * The setter keeps its own descriptor and calls through to it, so the write is counted without
 * being altered. A wheel, a key and the browser's own scroll anchoring never go through a JS setter,
 * so a recorded pane write is one the *app* made — which is what separates the app's restore from
 * the browser silently holding the row on its own.
 */
const installPaneWriteRecorder = () => {
  const state: { writes: PaneWrite[] } = { writes: [] };
  (window as unknown as { __paneWrites?: typeof state }).__paneWrites = state;
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (descriptor?.get && descriptor?.set) {
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      enumerable: descriptor.enumerable,
      get(this: Element) {
        return descriptor.get!.call(this);
      },
      set(this: Element, value: number) {
        state.writes.push({
          value,
          t: Math.round(performance.now()),
          isPane: this.classList?.contains('chat-messages-pane') ?? false,
        });
        descriptor.set!.call(this, value);
      },
    });
  }
};

/** The `scrollTop` writes the app has made, oldest first. */
const readPaneWrites = (page: Page): Promise<PaneWrite[]> =>
  page.evaluate(() =>
    JSON.parse(JSON.stringify(
      (window as unknown as { __paneWrites?: { writes: PaneWrite[] } }).__paneWrites?.writes ?? [],
    )) as PaneWrite[],
  );

/**
 * Samples the two readings the feedback criterion is about: when the loaded
 * share grew (the page landed), when the out-of-scroller notice appeared, and
 * whether the in-flow bar was still inside the pane at that moment.
 *
 * The notice is transient, so the observations are monotonic: once the notice
 * has been seen on screen the sampler keeps that fact rather than overwriting it
 * with a later frame in which it has already expired.
 */
type OlderHistoryFeedbackReading = {
  baselineShown: number | null;
  landedAt: number | null;
  noticeAt: number | null;
  noticeText: string | null;
  noticeSeen: boolean;
  barVisibleAfterLanding: boolean | null;
};

const installOlderHistoryFeedbackSampler = () => {
  const state: OlderHistoryFeedbackReading = {
    baselineShown: null,
    landedAt: null,
    noticeAt: null,
    noticeText: null,
    noticeSeen: false,
    barVisibleAfterLanding: null,
  };
  (window as unknown as { __olderHistoryFeedback?: OlderHistoryFeedbackReading }).__olderHistoryFeedback = state;
  const shownOf = () => {
    const marker = document.querySelector('[data-older-history-shown]');
    return marker ? Number(marker.getAttribute('data-older-history-shown')) : null;
  };
  state.baselineShown = shownOf();
  const startedAt = performance.now();
  const tick = () => {
    const shown = shownOf();
    if (state.landedAt === null && state.baselineShown !== null && shown !== null && shown > state.baselineShown) {
      state.landedAt = performance.now();
    }
    const notice = document.querySelector('[data-older-history-notice]') as HTMLElement | null;
    if (notice) {
      if (state.noticeAt === null) state.noticeAt = performance.now();
      state.noticeText = notice.textContent;
      const box = notice.getBoundingClientRect();
      if (box.height > 0 && box.bottom > 0 && box.top < window.innerHeight) state.noticeSeen = true;
    }
    if (state.landedAt !== null) {
      const pane = document.querySelector('.chat-messages-pane');
      const bar = document.querySelector('[data-older-history]') as HTMLElement | null;
      if (pane && bar) {
        const paneBox = pane.getBoundingClientRect();
        const barBox = bar.getBoundingClientRect();
        state.barVisibleAfterLanding = barBox.height > 0 && barBox.bottom > paneBox.top && barBox.top < paneBox.bottom;
      }
    }
    const now = performance.now();
    if (now - startedAt < 8_000 && (state.landedAt === null || now - state.landedAt < 6_000)) {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
};

const readOlderHistoryFeedback = (page: Page): Promise<OlderHistoryFeedbackReading | null> =>
  page.evaluate(() => JSON.parse(JSON.stringify(
    (window as unknown as { __olderHistoryFeedback?: OlderHistoryFeedbackReading }).__olderHistoryFeedback ?? null,
  )));

/** Waits until the sampler has seen the loaded share grow, or fails naming the wait. */
const waitForOlderHistoryLanding = async (page: Page): Promise<OlderHistoryFeedbackReading> => {
  let reading: OlderHistoryFeedbackReading | null = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    reading = await readOlderHistoryFeedback(page);
    if (reading?.landedAt !== null && reading?.landedAt !== undefined) return reading;
    await page.waitForTimeout(50);
  }
  throw new Error(`the older page never landed (${JSON.stringify(reading)})`);
};

/**
 * The reading anchor the transcript itself captures before a prepend: the first
 * permanent row wrapper at the pane's top edge (the same element the app's
 * semantic restore resolves). A work segment is anchored by its first member.
 */
type TranscriptSemanticObservation = {
  kind: 'message' | 'work-segment-header';
  identity: string | null;
  offset: number;
};

const readTranscriptSemanticAnchor = (page: Page): Promise<TranscriptSemanticObservation | null> =>
  page.evaluate(() => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    const paneTop = pane.getBoundingClientRect().top;
    const wrappers = Array.from(
      pane.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'),
    );
    const selected = wrappers
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom >= paneTop)
      .sort((left, right) => left.rect.top - right.rect.top)[0];
    if (!selected) return null;
    const raw = selected.element.dataset.transcriptAnchorMembers;
    let members: string[] = [];
    try {
      const parsed: unknown = JSON.parse(raw ?? 'null');
      if (Array.isArray(parsed)) members = parsed.filter((value): value is string => typeof value === 'string');
    } catch {
      members = (raw ?? '').split(/\s+/).filter(Boolean);
    }
    return {
      kind: members.length > 0 ? 'work-segment-header' as const : 'message' as const,
      identity: members.length > 0 ? members[0]! : (selected.element.dataset.transcriptViewportId ?? null),
      offset: selected.rect.top - paneTop,
    };
  });

/** The same wrapper's offset after the prepend, resolved by identity. */
const readTranscriptAnchorOffset = (page: Page, anchor: TranscriptSemanticObservation): Promise<number | null> =>
  page.evaluate((target) => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    const paneTop = pane.getBoundingClientRect().top;
    const wrappers = Array.from(
      pane.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'),
    );
    const parseMembers = (value: string | undefined): string[] => {
      if (!value) return [];
      try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.filter((member): member is string => typeof member === 'string') : [];
      } catch {
        return value.split(/\s+/).filter(Boolean);
      }
    };
    const element = wrappers.find((candidate) => (
      target.kind === 'message'
        ? candidate.dataset.transcriptViewportId === target.identity
        : parseMembers(candidate.dataset.transcriptAnchorMembers).includes(target.identity ?? '')
    ));
    return element ? element.getBoundingClientRect().top - paneTop : null;
  }, anchor);

type AnchorTraceFrame = {
  t: number;
  barHeight: number;
  barState: string | null;
  scrollTop: number;
  scrollHeight: number;
  anchorOffset: number | null;
};

/**
 * Frame-by-frame trace of the anchored wrapper, the bar's box/state and the
 * pane's geometry, so a drift can be attributed to the bar's own re-layout or
 * to a later placeholder-estimate change above the anchor.
 */
const installAnchorTraceSampler = (anchor: TranscriptSemanticObservation) => {
  const frames: AnchorTraceFrame[] = [];
  (window as unknown as { __anchorTrace?: AnchorTraceFrame[] }).__anchorTrace = frames;
  const startedAt = performance.now();
  const parseMembers = (value: string | undefined): string[] => {
    if (!value) return [];
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((member): member is string => typeof member === 'string') : [];
    } catch {
      return value.split(/\s+/).filter(Boolean);
    }
  };
  const read = (): AnchorTraceFrame | null => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement | null;
    const bar = document.querySelector('[data-older-history]') as HTMLElement | null;
    if (!pane || !bar) return null;
    const paneTop = pane.getBoundingClientRect().top;
    const element = Array.from(
      pane.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'),
    ).find((candidate) => (
      anchor.kind === 'message'
        ? candidate.dataset.transcriptViewportId === anchor.identity
        : parseMembers(candidate.dataset.transcriptAnchorMembers).includes(anchor.identity ?? '')
    ));
    return {
      t: Math.round(performance.now() - startedAt),
      barHeight: Math.round(bar.getBoundingClientRect().height * 100) / 100,
      barState: bar.getAttribute('data-older-history'),
      scrollTop: Math.round(pane.scrollTop),
      scrollHeight: Math.round(pane.scrollHeight),
      anchorOffset: element ? Math.round((element.getBoundingClientRect().top - paneTop) * 100) / 100 : null,
    };
  };
  const tick = () => {
    const frame = read();
    if (frame) {
      const last = frames[frames.length - 1];
      const changed = !last
        || last.barHeight !== frame.barHeight
        || last.barState !== frame.barState
        || last.scrollTop !== frame.scrollTop
        || last.scrollHeight !== frame.scrollHeight
        || last.anchorOffset !== frame.anchorOffset;
      if (changed) frames.push(frame);
    }
    if (performance.now() - startedAt < 5_000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const readAnchorTrace = (page: Page): Promise<AnchorTraceFrame[]> =>
  page.evaluate(() => JSON.parse(JSON.stringify(
    (window as unknown as { __anchorTrace?: AnchorTraceFrame[] }).__anchorTrace ?? [],
  )));

test.describe.configure({ timeout: 120_000 });

test.describe('transcript prefetch before the edge', () => {
  /**
   * The top-edge auto-load (the AC-216 contract, rewritten).
   *
   * AC-216 used to pin a prefetch that armed two screens before the loaded top.
   * That behavior is superseded: the auto-load now asks for an older page only
   * when the upward gesture actually arrives at the loaded window's top edge, so
   * a steady scroll through the middle of the transcript issues nothing. The
   * anchor restore is retained — the prepend still leaves the row the reader was
   * on exactly where it was.
   */
  test('top edge older page (AC-216): an upward gesture asks once at the loaded top, not two screens early, without moving the anchored row', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);

    const opened = await waitForSettledPane(page);
    const openedRows = await readRows(page);
    await page.evaluate(installHistoryRequestRecorder);
    await page.evaluate(installPaneWriteRecorder);
    await pointAtPane(page);

    // The premise: the first screen opens at its bottom, well above the top edge,
    // so the request below can only be the wheel's arrival at the loaded top.
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX})`,
    ).toBeGreaterThan(TOP_EDGE_PX);

    // A steady, human-sized scroll from the middle. The first request's own
    // recorded offset (read in the fetch's step) is what proves it was issued at
    // the edge: the prepend's restore can move the pane before the next reading.
    const step = Math.max(80, Math.round(opened.clientHeight / 3));
    let olderRequests: HistoryRequest[] = [];
    let rowsAfter = openedRows;
    for (let attempt = 0; attempt < 160 && olderRequests.length === 0; attempt += 1) {
      await page.mouse.wheel(0, -step);
      await page.waitForTimeout(140);
      olderRequests = await readOlderPageRequests(page);
    }
    expect(olderRequests.length, 'the wheel up must reach the loaded top and ask for a page').toBe(1);

    // The request is recorded as it is issued; the prepend it answers lands after
    // it. Wait for the rows to actually grow, and for the restore to settle.
    for (let attempt = 0; attempt < 60; attempt += 1) {
      rowsAfter = await readRows(page);
      if (rowsAfter > openedRows) break;
      await page.waitForTimeout(100);
    }
    const settled = await waitForSettledPane(page);

    const first = olderRequests[0];
    const readings = await readHistoryRequests(page);
    console.log(`top edge older page readings ${JSON.stringify({
      viewport: VIEWPORT,
      topEdgePx: TOP_EDGE_PX,
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight), rows: openedRows },
      firstRequest: {
        scrollTop: Math.round(first.scrollTop),
        clientHeight: first.clientHeight,
        limit: first.limit,
        offset: first.offset,
        rowsAtRequest: first.rows,
        anchorStamp: first.anchorStamp,
        anchorOffset: first.anchorOffset === null ? null : Math.round(first.anchorOffset * 100) / 100,
      },
      rowsAfter,
      settled: { scrollTop: Math.round(settled.scrollTop), clientHeight: Math.round(settled.clientHeight) },
      olderRequests: readings
        .filter((request) => request.limit >= PAGE_FLOOR)
        .map((request) => ({ offset: request.offset, scrollTop: Math.round(request.scrollTop), limit: request.limit })),
    })}`);

    // 1. The request was made at the loaded top, not two screens early: the
    //    superseded band would have armed at ~2 * clientHeight.
    expect(
      first.scrollTop,
      `the page must be asked for at the loaded top edge (<= ${TOP_EDGE_PX}px), not before it (asked at ${first.scrollTop})`,
    ).toBeLessThanOrEqual(TOP_EDGE_PX + 1);

    // 2. Each older page is at least the floor: asked for, and delivered.
    expect(first.limit, `the older page must ask for at least ${PAGE_FLOOR} rows`).toBeGreaterThanOrEqual(PAGE_FLOOR);
    expect(
      rowsAfter - openedRows,
      `the prepend must draw at least half a page of new rows (${openedRows} → ${rowsAfter})`,
    ).toBeGreaterThanOrEqual(PAGE_FLOOR / 2);

    // 3. The anchored row did not move, and the app's own restore is what kept it.
    expect(first.anchorStamp, 'the request must have been made with a row on screen to anchor on').not.toBeNull();
    expect(first.anchorOffset, 'the anchored row must have a measured offset').not.toBeNull();
    const anchorAfter = await readRowOffset(page, first.anchorStamp!);
    expect(anchorAfter, 'the anchored row must still be in the pane after the prepend').not.toBeNull();
    const drift = Math.abs(anchorAfter! - first.anchorOffset!);
    expect(
      drift,
      `the prepend must leave the anchored row where it was (offset ${first.anchorOffset} → ${anchorAfter}, drift ${drift}px)`,
    ).toBeLessThanOrEqual(DRIFT_PX);

    const paneWrites = (await readPaneWrites(page)).filter((write) => write.isPane && write.t >= first.t);
    console.log(`top edge older page restore drift=${drift.toFixed(2)}px paneWrites=${JSON.stringify(paneWrites.map((write) => ({ value: Math.round(write.value), t: write.t })))}`);
    expect(
      paneWrites.length,
      `the prepend must re-place the viewport with the anchor restore — no pane write was made after the fetch at t${first.t} `
      + `(writes ${JSON.stringify(paneWrites)})`,
    ).toBeGreaterThan(0);

    // 4. One request for the one arrival: the reports the landing raises must not
    //    storm, and no page may be asked for twice.
    const offsets = readings.filter((request) => request.limit >= PAGE_FLOOR).map((request) => request.offset);
    expect(
      offsets.length,
      `the one upward arrival must issue exactly one page (offsets ${JSON.stringify(offsets)})`,
    ).toBe(1);
    expect(new Set(offsets).size, 'the page must not be requested twice').toBe(offsets.length);
  });

  /**
   * The negative control: a downward input is never a reach for older history.
   * The pane opens at the bottom of a transcript far longer than its window, so
   * the viewport is already detached from the top and only the direction of the
   * wheel can be what asks (or does not ask) for older rows.
   */
  test('downward input: a wheel down never asks for older history', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    const opened = await waitForSettledPane(page);
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX})`,
    ).toBeGreaterThan(TOP_EDGE_PX);

    await page.evaluate(installHistoryRequestRecorder);
    await pointAtPane(page);

    const step = Math.max(120, Math.round(opened.clientHeight / 3));
    for (let tick = 0; tick < 4; tick += 1) {
      await page.mouse.wheel(0, step);
      await page.waitForTimeout(120);
    }
    expect(
      (await readOlderPageRequests(page)).length,
      'a downward wheel asks for nothing older',
    ).toBe(0);
  });

  /**
   * The top release.
   *
   * The auto-load arms the offset it asked from and used to release only when the anchor
   * restore carried the viewport below that offset. A reader who stays at the loaded window's top
   * has nowhere below to move to: the first auto page lands, the hold stays armed, and every later
   * gesture up is read as the same arrival. The reading below is the reader's own path — wheel up
   * until the loaded rows' top, wait out the gesture quiet window, then one more wheel-up from
   * `scrollTop = 0` — with no down-scroll anywhere. It must issue the next older page and grow the
   * bar's `loaded` (raw persisted rows).
   *
   * The same case then holds the viewport after an explicit `Load earlier` press and presses
   * PageDown/PageUp: the jitter fix (the gesture owns the viewport; no correction hold over input)
   * must still write no `scrollTop` at all, and the single older-history marker must survive.
   */
  test('top older-page release: a new wheel-up at the loaded top asks again without a down-scroll', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);

    const opened = await waitForSettledPane(page);
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX}), or the first page below is not the gesture's`,
    ).toBeGreaterThan(TOP_EDGE_PX);
    await page.evaluate(installHistoryRequestRecorder);
    await page.evaluate(installPaneWriteRecorder);
    await pointAtPane(page);

    /** The bar's own `loaded` (raw persisted rows) reading, whatever its state. */
    const readLoaded = () => page.evaluate(() => {
      const marker = document.querySelector('[data-older-history-loaded]');
      return marker ? Number(marker.getAttribute('data-older-history-loaded')) : null;
    });
    const readMarkerCount = () => page.evaluate(
      () => document.querySelectorAll('[data-older-history]').length,
    );

    // Scroll to the loaded rows' top. Home is a real input whose default action
    // animates the pane up; the first older page is asked for on the way, while
    // that gesture still owns the viewport. That is the shape that leaves the
    // armed hold behind above the request offset: the landing's anchor restore is
    // deliberately skipped over the moving gesture, so nothing moves the viewport
    // below the offset the page was asked from.
    await page.locator(PANE).focus();
    await page.keyboard.press('Home');
    const step = Math.max(120, Math.round(opened.clientHeight / 2));
    let reachedTop = false;
    for (let round = 0; round < 4 && !reachedTop; round += 1) {
      await page.waitForTimeout(500);
      const settled = await waitForSettledPane(page);
      reachedTop = settled.scrollTop < 1;
      if (!reachedTop) {
        await page.keyboard.press('Home');
      }
    }
    expect(reachedTop, 'the Home gesture has to reach the loaded window top').toBe(true);
    // The gesture window is 200ms; the settle above already spans it, and this
    // makes the quiet explicit for the reading.
    await page.waitForTimeout(250);

    // The first auto page was asked for on the way up, by the same upward gesture.
    const requestsAtTop = await readOlderPageRequests(page);
    expect(
      requestsAtTop.length,
      `scrolling up to the top must have issued an older-page request (${JSON.stringify(requestsAtTop)})`,
    ).toBeGreaterThan(0);
    const loadedAtTop = await readLoaded();
    expect(loadedAtTop, 'the older-history bar has to report the loaded share').not.toBeNull();
    const top = await readGeometry(page);
    expect(top.scrollTop, 'the quiet pane has to be at the top before the new gesture').toBeLessThan(1);

    // One new wheel-up, after the gesture quiet window, with no down-scroll. It is a new trusted
    // input, so the session layer must not treat it as the arrival the first page answered.
    await pointAtPane(page);
    await page.mouse.wheel(0, -step);
    let requestsAfter = requestsAtTop;
    for (let attempt = 0; attempt < 80 && requestsAfter.length <= requestsAtTop.length; attempt += 1) {
      await page.waitForTimeout(100);
      requestsAfter = await readOlderPageRequests(page);
    }
    const nextPage = requestsAfter.slice(requestsAtTop.length);
    console.log(`top older-page release readings ${JSON.stringify({
      viewport: VIEWPORT,
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight) },
      atTop: { scrollTop: Math.round(top.scrollTop), loaded: loadedAtTop },
      firstAuto: requestsAtTop.map((request) => ({ offset: request.offset, scrollTop: Math.round(request.scrollTop) })),
      next: nextPage.map((request) => ({ offset: request.offset, scrollTop: Math.round(request.scrollTop) })),
    })}`);
    expect(
      nextPage.length,
      `one new wheel-up at the top must issue exactly one older page, with no down-scroll (first ${JSON.stringify(requestsAtTop)}, then ${JSON.stringify(requestsAfter)})`,
    ).toBe(1);
    expect(
      nextPage[0].scrollTop,
      `the new page must be asked for at the top, not after a down-scroll (asked at scrollTop ${nextPage[0].scrollTop})`,
    ).toBeLessThan(1);
    expect(nextPage[0].offset, 'the new page must be the next older page').not.toBe(requestsAtTop[requestsAtTop.length - 1].offset);

    let loadedAfter = loadedAtTop!;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      loadedAfter = (await readLoaded()) ?? loadedAfter;
      if (loadedAfter > loadedAtTop!) break;
      await page.waitForTimeout(100);
    }
    expect(
      loadedAfter,
      `the released page must grow the loaded share (loaded ${loadedAtTop} → ${loadedAfter})`,
    ).toBeGreaterThan(loadedAtTop!);
    await waitForSettledPane(page);

    // The jitter fix, after an explicit older page. The control sits over the loaded rows, so
    // pressing it scrolls the pane up to it first; let that and its restore settle before
    // taking the keyboard reading. PageDown/PageUp then move the pane themselves, and the app
    // must write nothing over the gesture that holds it.
    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });
    await expect(loadEarlier).toBeVisible({ timeout: 15_000 });
    const beforePress = await readOlderPageRequests(page);
    await loadEarlier.click();
    let afterPress = beforePress;
    for (let attempt = 0; attempt < 80 && afterPress.length <= beforePress.length; attempt += 1) {
      await page.waitForTimeout(100);
      afterPress = await readOlderPageRequests(page);
    }
    expect(afterPress.length, 'the press must load exactly one older page').toBe(beforePress.length + 1);
    await waitForSettledPane(page);

    const keyStart = await page.evaluate(() => Math.round(performance.now()));
    await page.locator(PANE).focus();
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(120);
    await page.keyboard.press('PageUp');
    await page.waitForTimeout(120);
    const keyWrites = (await readPaneWrites(page)).filter((write) => write.isPane && write.t >= keyStart);
    console.log(`top older-page release key arm ${JSON.stringify({ keyWrites })}`);
    expect(
      keyWrites,
      `PageDown/PageUp after Load earlier must write no pane offset (${JSON.stringify(keyWrites)})`,
    ).toEqual([]);
    expect(await readMarkerCount(), 'exactly one older-history marker must remain').toBe(1);
  });

  // AC: direction intent and the explicit control, on a first page that cannot
  // scroll at all. The 20-message first page of the same seeded conversation fits
  // a tall viewport, so the browser raises no `scroll` report for a gesture to
  // trigger a scroll-report-driven read with; the wheel itself must ask. A downward
  // wheel is the negative control: near the top, but the wrong direction.
  test('short first page: an upward wheel asks for one older page and the Load Earlier control covers both states', async ({ page }) => {
    // Open at a short pane first: a fresh open of a pane taller than its first
    // page runs the bounded attached-latest fill (automatic older reads), which
    // would overflow the pane before the direct-intent reading. The fill is
    // one-shot, so resizing after the open leaves the non-overflow shape this
    // entry exists for while older history stays behind it.
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);
    await page.setViewportSize(VIEWPORT_SHORT);
    const opened = await waitForSettledPane(page);
    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });

    // The premise the wheel's reading rests on: no overflow, yet older history
    // exists — so only direct intent can ask for the older page.
    expect(
      opened.scrollHeight,
      `the first page must fit the pane with no scrollbar (scrollHeight ${opened.scrollHeight} > clientHeight ${opened.clientHeight})`,
    ).toBeLessThanOrEqual(opened.clientHeight);
    await expect(
      loadEarlier,
      'older history exists on the first page, so the control must be on screen',
    ).toBeVisible({ timeout: 15_000 });

    await page.evaluate(installHistoryRequestRecorder);
    await page.evaluate(installPaneWriteRecorder);
    await pointAtPane(page);
    // Any read the resize or the first open left in flight is not the gesture's.
    await settleHistoryReads(page);
    const quiet = await readGeometry(page);
    expect(
      quiet.scrollHeight,
      `the resize must leave the pane with no scrollbar (scrollHeight ${quiet.scrollHeight} > clientHeight ${quiet.clientHeight})`,
    ).toBeLessThanOrEqual(quiet.clientHeight);

    // Negative control: a wheel down at the same geometry is not older intent.
    await page.mouse.wheel(0, Math.max(160, Math.round(opened.clientHeight / 4)));
    await page.waitForTimeout(500);
    expect(
      (await readOlderPageRequests(page)).length,
      'a downward wheel must not fetch older history merely because the pane is at the top',
    ).toBe(0);

    const openedRows = await readRows(page);
    await page.mouse.wheel(0, -Math.max(160, Math.round(opened.clientHeight / 4)));

    let older = await readOlderPageRequests(page);
    for (let attempt = 0; attempt < 60 && older.length === 0; attempt += 1) {
      await page.waitForTimeout(100);
      older = await readOlderPageRequests(page);
    }
    console.log(`short first page readings ${JSON.stringify({
      viewport: VIEWPORT_SHORT,
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight), scrollHeight: Math.round(opened.scrollHeight), rows: openedRows },
      barState: await page.evaluate(() => document.querySelector('[data-older-history]')?.getAttribute('data-older-history') ?? null),
      olderRequests: older.map((request) => ({ offset: request.offset, limit: request.limit })),
    })}`);
    expect(older.length, 'the wheel up over a pane with no scrollbar must ask for one older page').toBe(1);
    expect(older[0].limit, `the older page must ask for at least ${PAGE_FLOOR} rows`).toBeGreaterThanOrEqual(PAGE_FLOOR);

    let rowsAfter = openedRows;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      rowsAfter = await readRows(page);
      if (rowsAfter > openedRows) break;
      await page.waitForTimeout(100);
    }
    expect(rowsAfter, 'the older page must have been rendered').toBeGreaterThan(openedRows);

    // The same pane is scrollable after the prepend, and the control is still there.
    const afterWheel = await waitForSettledPane(page);
    expect(afterWheel.scrollHeight).toBeGreaterThan(afterWheel.clientHeight);
    await expect(loadEarlier).toBeVisible();

    // One press, one page — through the same guarded dispatcher the gesture used.
    await loadEarlier.click();
    let afterClick = await readOlderPageRequests(page);
    for (let attempt = 0; attempt < 60 && afterClick.length < 2; attempt += 1) {
      await page.waitForTimeout(100);
      afterClick = await readOlderPageRequests(page);
    }
    expect(afterClick.length, 'the control must load exactly one older page').toBe(2);
    expect(afterClick[1].offset, 'the second page must be a different offset than the first').not.toBe(afterClick[0].offset);

    // The control's other state: gone once no older page remains. The smaller
    // seeded conversation loads as a first page plus one older page, so a single
    // press exhausts it. Open it at the short pane for the same reason as above —
    // the one-shot fill must not read the remaining page before the press — then
    // widen the pane so the first page fits.
    await page.setViewportSize(VIEWPORT);
    await page.waitForTimeout(300);
    await openSeededSession(page, {
      name: FOLLOW_SESSION_NAME,
      projectName: FOLLOW_PROJECT_NAME,
      sessionId: FOLLOW_SESSION_ID,
    });
    await waitForSettledPane(page);
    await page.setViewportSize(VIEWPORT_NO_OLDER);
    await waitForSettledPane(page);
    // Clear only after the long session's pane is gone: resizing to the taller
    // viewport puts its pane near the top edge, and a throttled scroll report can
    // still ask for one last page a few hundred milliseconds later.
    // That request belongs to the previous conversation, not to the press under
    // test, and the follow pane has no scrollbar to arm one of its own.
    await page.evaluate(() => {
      const state = (window as unknown as { __historyRequests?: { requests: unknown[] } }).__historyRequests;
      if (state) state.requests.length = 0;
    });

    const followControl = page.getByRole('button', { name: LOAD_EARLIER });
    await expect(
      followControl,
      'the smaller seeded conversation has an older page, so the control must be on screen',
    ).toBeVisible({ timeout: 15_000 });
    await followControl.click();
    let followRequests = await readOlderPageRequests(page);
    for (let attempt = 0; attempt < 60 && followRequests.length === 0; attempt += 1) {
      await page.waitForTimeout(100);
      followRequests = await readOlderPageRequests(page);
    }
    console.log(`follow older-page readings ${JSON.stringify(followRequests.map((request) => ({ offset: request.offset, limit: request.limit, scrollTop: Math.round(request.scrollTop), rows: request.rows })))}`);
    expect(followRequests.length, 'the press must load the remaining older page').toBe(1);
    await expect(
      followControl,
      'with no older page left, the control must be absent',
    ).toHaveCount(0, { timeout: 20_000 });
  });

  // The loading manual intent criterion: a slow automatic page read must not be a
  // dead window. The older-page route is held 2.5 s, so the automatic page the
  // walk to the top starts is in flight while the bar is on screen. The bar must
  // keep its action drawn (announced disabled), and a press that lands in that
  // window must be queued and served exactly once after the automatic page
  // settles — two requests, two pages, no storm.
  test('loading manual intent: a press during a delayed automatic older page is served once', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    const opened = await waitForSettledPane(page);
    // The premise: the open lands above the top edge, so the automatic page
    // below can only be the walk's arrival at the top.
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX})`,
    ).toBeGreaterThan(TOP_EDGE_PX);

    const OLDER_DELAY_MS = 2_500;
    // Only older pages are delayed; the first page above is already read.
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get('offset') ?? '0');
      if (offset > 0) {
        await new Promise((resolve) => { setTimeout(resolve, OLDER_DELAY_MS); });
      }
      await route.continue();
    });

    const marker = page.locator('[data-older-history]');
    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });
    const readShown = () => page.evaluate(() => {
      const shownMarker = document.querySelector('[data-older-history-shown]');
      return shownMarker ? Number(shownMarker.getAttribute('data-older-history-shown')) : null;
    });

    await page.evaluate(installHistoryRequestRecorder);
    await pointAtPane(page);
    const shownBefore = await readShown();
    expect(shownBefore, 'the bar must already report the first page’s loaded share').not.toBeNull();

    // Walk up to the loaded top. The automatic page is issued on arrival at the
    // edge and the route holds it, so the bar's loading state is a real window.
    const step = Math.max(80, Math.round(opened.clientHeight / 3));
    let older: HistoryRequest[] = [];
    for (let attempt = 0; attempt < 100 && older.length === 0; attempt += 1) {
      await page.mouse.wheel(0, -step);
      await page.waitForTimeout(120);
      older = await readOlderPageRequests(page);
    }
    expect(older.length, 'the walk to the top must issue the automatic older page').toBe(1);

    // The automatic page is in flight: `loading`, with the action still drawn.
    await expect(marker, 'the delayed automatic page must report `loading`').toHaveAttribute(
      'data-older-history',
      'loading',
      { timeout: 5_000 },
    );
    await expect(loadEarlier, 'the manual entry must stay on screen during loading').toBeVisible();
    const loadingReading = {
      barState: await marker.getAttribute('data-older-history'),
      actionVisible: await loadEarlier.isVisible(),
      ariaDisabled: await loadEarlier.getAttribute('aria-disabled'),
      buttonCount: await page.locator('[data-older-history] button').count(),
      markerCount: await marker.count(),
    };
    expect(
      loadingReading.ariaDisabled,
      'the busy action is announced disabled rather than removed',
    ).toBe('true');
    expect(
      await page.locator('[data-older-history] button').count(),
      'no older-history control is duplicated while loading',
    ).toBe(2);
    expect(await marker.count(), 'there is still exactly one older-history surface').toBe(1);

    // The press lands inside the held window. The dispatcher queues it instead
    // of dropping it.
    await loadEarlier.click();
    await marker.screenshot({ path: 'docs/evidence/older-history-loading/manual-intent-loading.png' });

    let requests: HistoryRequest[] = older;
    for (let attempt = 0; attempt < 160 && requests.length < 2; attempt += 1) {
      await page.waitForTimeout(100);
      requests = await readOlderPageRequests(page);
    }
    // The queued page is delayed by the same route, so its request being issued
    // is not its landing: wait for the bar to report both pages' rows.
    let shownAfter = shownBefore!;
    for (let attempt = 0; attempt < 160 && shownAfter < shownBefore! + 2 * PAGE_FLOOR; attempt += 1) {
      await page.waitForTimeout(100);
      shownAfter = (await readShown()) ?? shownAfter;
    }
    await waitForSettledPane(page);
    requests = await readOlderPageRequests(page);

    console.log(`older history loading manual intent readings ${JSON.stringify({
      viewport: VIEWPORT,
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight) },
      routeDelayMs: OLDER_DELAY_MS,
      loading: loadingReading,
      shownBefore,
      shownAfter,
      requests: requests.map((request) => ({
        offset: request.offset,
        limit: request.limit,
        scrollTop: Math.round(request.scrollTop),
      })),
    })}`);

    expect(requests.length, 'one automatic page plus the queued press is exactly two requests').toBe(2);
    expect(requests[1].offset, 'the queued page is the next older page, not a repeat').not.toBe(requests[0].offset);
    expect(
      shownAfter! - shownBefore!,
      `two settled pages must advance the loaded share by two pages (${shownBefore} → ${shownAfter})`,
    ).toBe(2 * PAGE_FLOOR);
    expect(requests.length, 'the landing must not have issued a third page after the queued one').toBe(2);
    await expect(marker, 'the settled bar is no longer loading').not.toHaveAttribute('data-older-history', 'loading');
    expect(await marker.count(), 'exactly one older-history surface after the settle').toBe(1);
    await page.screenshot({ path: 'docs/evidence/older-history-loading/manual-intent-settled-1200x460.png' });
  });

  // The failure's own criterion: a transient 5xx on the older-page read must
  // not look like "there is nothing older". It gets one automatic retry, then a
  // visible error with a manual Retry that keeps the last count; removing the
  // injection and pressing Retry loads the page and clears the error.
  test('older-page retry: a 500 opens error + Retry and a later retry loads the page', async ({ page }) => {
    await page.setViewportSize(VIEWPORT_SHORT);
    await ensureSignedIn(page);
    await openSeededSession(page);

    const marker = page.locator('[data-older-history]');
    await expect(marker, 'the seeded first page leaves a network older page').toHaveAttribute(
      'data-older-history',
      'page',
    );
    const shownBefore = await marker.getAttribute('data-older-history-shown');
    const totalBefore = await marker.getAttribute('data-older-history-total');
    const rowsBefore = await readRows(page);

    // Fail only older-page reads. The first tail page (offset 0) has already
    // landed, so the session opens; the bar's own press is what is injected.
    const isOlderPageRead = (url: URL) => {
      if (!/\/api\/providers\/sessions\/[^/]+\/messages$/.test(url.pathname)) return false;
      if (url.searchParams.get('limit') === null) return false;
      return Number(url.searchParams.get('offset') ?? '0') > 0;
    };
    let olderAttempts = 0;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      if (isOlderPageRead(new URL(route.request().url()))) {
        olderAttempts += 1;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: 'injected older-page failure' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: LOAD_EARLIER }).click();
    await expect(
      marker,
      'a 5xx that outlives the one automatic retry must surface as an error',
    ).toHaveAttribute('data-older-history', 'error', { timeout: 15_000 });
    expect(
      olderAttempts,
      'a transient 5xx gets exactly one automatic retry (2 attempts total)',
    ).toBe(2);
    await expect(
      marker.getByRole('button', { name: 'Retry' }),
      'the failed bar must offer a manual Retry',
    ).toBeVisible();
    expect(await marker.getAttribute('data-older-history-shown'), 'the last count is kept through the failure').toBe(shownBefore);
    expect(await marker.getAttribute('data-older-history-total')).toBe(totalBefore);
    expect(await readRows(page), 'a failed page must not change the drawn rows').toBe(rowsBefore);
    await marker.screenshot({ path: 'docs/evidence/older-page-retry/error.png' });

    // The cursor is latched: passive top-edge intent at the same cursor must not
    // reopen it. The pane is placed at its loaded top first, so every wheel up is
    // an arrival at the top edge, then the route's attempt counter must not move.
    await pointAtPane(page);
    await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement | null;
      if (pane) pane.scrollTop = 0;
    });
    const attemptsAtFailure = olderAttempts;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(200);
    }
    await page.waitForTimeout(800);
    expect(
      olderAttempts,
      'a latched cursor must not be retried by passive top-edge scroll reports',
    ).toBe(attemptsAtFailure);

    // Remove the injection; the manual Retry is the reader's own second chance.
    // Count the new chain: it is one request (the first attempt lands) and no
    // wheel above it may add another.
    let retryAttempts = 0;
    await page.unroute('**/api/providers/sessions/*/messages*');
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      if (isOlderPageRead(new URL(route.request().url()))) retryAttempts += 1;
      await route.continue();
    });
    await marker.getByRole('button', { name: 'Retry' }).click();
    await expect(marker, 'a successful retry leaves the error state').toHaveAttribute(
      'data-older-history',
      'page',
      { timeout: 20_000 },
    );
    let rowsAfter = rowsBefore;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      rowsAfter = await readRows(page);
      if (rowsAfter > rowsBefore) break;
      await page.waitForTimeout(100);
    }
    expect(rowsAfter, 'the manual retry must actually load the older page').toBeGreaterThan(rowsBefore);
    expect(
      retryAttempts,
      'explicit Retry opens exactly one new request chain (one landing attempt, no automatic repeat)',
    ).toBe(1);
    console.log(`older-page retry readings ${JSON.stringify({
      shownBefore: Number(shownBefore),
      totalBefore: Number(totalBefore),
      rowsBefore,
      automaticAttempts: olderAttempts,
      latchedAttempts: attemptsAtFailure,
      retryAttempts,
      rowsAfter,
    })}`);
    await marker.screenshot({ path: 'docs/evidence/older-page-retry/retry-loaded.png' });
  });

  // The unification's own criterion: whatever state the transcript is in, the
  // top of the pane carries exactly one older-history surface, and its marker —
  // not its button copy — says which state that is. The `page` arm is a first
  // page with a network older page left; the `local` arm is the same session
  // after `Load all messages` read the rest of the transcript into the store, so
  // every row is held and only the drawn window is narrower. `Show earlier` must
  // widen that window without a network read, and `Show all` must settle the
  // marker at `exhausted` with no second control anywhere.
  test('one older history control: page mode and local mode each draw exactly one', async ({ page }) => {
    // The tall viewport keeps the first page from raising a scroll report, so
    // the bar sits at a stable scrollTop 0 and the evidence shot is taken from
    // the settled `page` controls rather than from a scroll-armed loading state.
    await page.setViewportSize(VIEWPORT_SHORT);
    await ensureSignedIn(page);
    await openSeededSession(page);

    const marker = page.locator('[data-older-history]');
    await expect(marker, 'the transcript must publish exactly one older-history marker').toHaveCount(1);
    await expect(marker, 'a first page with a server-side older page is `page`').toHaveAttribute(
      'data-older-history',
      'page',
    );

    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });
    const loadAll = page.getByRole('button', { name: /Load all messages/ });
    await expect(loadEarlier, 'page mode must offer the network page control').toBeVisible({ timeout: 15_000 });
    await expect(loadAll, 'page mode must offer the whole-transcript read').toBeVisible();
    await expect(loadAll, 'there must be exactly one Load all surface').toHaveCount(1);
    await expect(
      page.getByText(/Showing last \d+ messages/),
      'the legacy `Showing last N messages (M total)` row must be gone',
    ).toHaveCount(0);
    // The tall viewport leaves the first page un-scrollable, so the bar is on
    // screen without a scroll report and no proximity read is armed.
    await marker.screenshot({ path: 'docs/evidence/older-history-bar/page.png' });

    await loadAll.click();
    await expect(
      marker,
      'with every row held but only the drawn window narrower, the state is `local`',
    ).toHaveAttribute('data-older-history', 'local', { timeout: 90_000 });
    await expect(marker).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Show earlier messages' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show all messages' })).toBeVisible();
    await expect(page.getByRole('button', { name: LOAD_EARLIER }), 'local mode must not offer a network read').toHaveCount(0);
    await expect(page.getByRole('button', { name: /Load all messages/ }), 'local mode must not offer Load all again').toHaveCount(0);
    // No older page remains, so bringing the bar into view cannot arm a read.
    await page.locator('.chat-messages-pane').evaluate((pane) => {
      (pane as HTMLElement).scrollTop = 0;
    });
    await expect(marker, 'the settled local bar is still the state after the scroll').toHaveAttribute(
      'data-older-history',
      'local',
    );
    await marker.screenshot({ path: 'docs/evidence/older-history-bar/local.png' });

    await page.evaluate(installHistoryRequestRecorder);
    await page.getByRole('button', { name: 'Show earlier messages' }).click();
    await page.waitForTimeout(400);
    expect(
      (await readHistoryRequests(page)).length,
      'Show earlier must widen the drawn window from rows already held — no history request',
    ).toBe(0);
    expect(await marker.getAttribute('data-older-history'), 'a widening press is still `local`').toBe('local');

    await page.getByRole('button', { name: 'Show all messages' }).click();
    await expect(
      marker,
      'with every held row drawn, nothing older is left — and the marker reads it',
    ).toHaveAttribute('data-older-history', 'exhausted');
    await expect(marker, 'there is still exactly one control surface').toHaveCount(1);
    expect(
      await page.locator('[data-older-history] button').count(),
      'the exhausted bar must offer no older-history action',
    ).toBe(0);
  });

  // The visual refinement's own criterion: the capsule keeps its structure and
  // its two actions when the colour scheme is dark and when the viewport is a
  // phone. The dark capture is the settled `page` state; the phone capture is
  // taken after `Load all messages`, so no server-side older page remains and
  // the short pane cannot arm a prefetch mid-shot. The mobile one also proves
  // the two-row card does not truncate either label.
  test('capsule dark and mobile: the History controls survive both', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize(VIEWPORT_SHORT);
    await ensureSignedIn(page);
    await openSeededSession(page);

    const marker = page.locator('[data-older-history]');
    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });
    const loadAll = page.getByRole('button', { name: /Load all messages/ });

    await expect(marker, 'the transcript must publish exactly one older-history marker').toHaveCount(1);
    await expect(marker, 'a first page with a server-side older page is `page`').toHaveAttribute(
      'data-older-history',
      'page',
    );
    await expect(loadEarlier, 'the primary outlined pill must be visible in dark mode').toBeVisible({ timeout: 15_000 });
    await expect(loadAll, 'the ghost secondary action must be visible in dark mode').toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.classList.contains('dark')),
      'the dark colour scheme must actually apply the dark token set',
    ).toBe(true);
    await marker.screenshot({ path: 'docs/evidence/older-history-bar/capsule-page-dark.png' });

    // Read every row in, so only the drawn window is narrower: `local` has no
    // network page left and cannot be caught as `loading` by a resize.
    await loadAll.click();
    await expect(marker, 'with every row held the bar is `local`').toHaveAttribute('data-older-history', 'local', {
      timeout: 90_000,
    });
    const showEarlier = page.getByRole('button', { name: 'Show earlier messages' });
    const showAll = page.getByRole('button', { name: 'Show all messages' });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(marker, 'the phone pane must still read `local`').toHaveAttribute('data-older-history', 'local');
    await expect(showEarlier, 'the primary action is still visible on a phone').toBeVisible();
    await expect(showAll, 'the secondary action is still visible on a phone').toBeVisible();
    expect(await page.locator('[data-older-history] button').count()).toBe(2);

    // Two rows: the capsule stacks the check/count row above the two actions.
    const capsule = page.locator('[data-older-history] > div');
    expect(
      await capsule.evaluate((element) => getComputedStyle(element).flexDirection),
      'the phone capsule must stack into a two-row card',
    ).toBe('column');
    const chip = page.locator('[data-older-history-count]');
    const chipBox = await chip.boundingBox();
    const capsuleBox = await capsule.boundingBox();
    const earlierBox = await showEarlier.boundingBox();
    const allBox = await showAll.boundingBox();
    expect(chipBox, 'the count chip must be drawn on a phone').not.toBeNull();
    expect(capsuleBox, 'the capsule must be drawn on a phone').not.toBeNull();
    await expect(
      page.locator('[data-older-history]').getByText('All messages loaded'),
      'the completed-read chip shares the first row',
    ).toBeVisible();
    const metaRow = await capsule.locator('> div').first().boundingBox();
    expect(metaRow, 'the check/count row must be drawn').not.toBeNull();
    expect(
      (metaRow as { width: number }).width,
      'the check/count row must span the card rather than hug its content',
    ).toBeGreaterThan((capsuleBox as { width: number }).width - 16);
    expect(earlierBox, 'the primary action must be laid out').not.toBeNull();
    expect(allBox, 'the secondary action must be laid out').not.toBeNull();
    expect(
      Math.abs((earlierBox as { y: number }).y - (allBox as { y: number }).y),
      'the two actions must share the card\'s second row',
    ).toBeLessThanOrEqual(2);
    for (const button of [showEarlier, showAll]) {
      expect(
        await button.evaluate((element) => element.scrollWidth - element.clientWidth),
        `the phone card must not truncate ${await button.textContent()}`,
      ).toBeLessThanOrEqual(1);
    }
    await marker.screenshot({ path: 'docs/evidence/older-history-bar/capsule-mobile.png' });
  });

  // The feedback visibility criterion (different from the AC-216 anchor restore,
  // which must survive): the bar rides inside the scroll content, so the restore
  // that keeps the reader's row in place carries the count and the completed
  // chip above the viewport. A press must still leave feedback on screen.
  test('older history feedback: an explicit Load earlier leaves a visible count and its anchor after the restore', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);

    // Reach the loaded top through real input, so the rows that come on screen
    // are mounted rather than left as placeholders — the anchor restore reads
    // real geometry. Home also runs the automatic read on arrival; that page
    // settles before the explicit press below.
    await page.locator(PANE).focus();
    await page.keyboard.press('Home');
    let reachedTop = false;
    for (let round = 0; round < 5 && !reachedTop; round += 1) {
      await page.waitForTimeout(500);
      const settled = await waitForSettledPane(page);
      reachedTop = settled.scrollTop < 1;
      if (!reachedTop) await page.keyboard.press('Home');
    }
    expect(reachedTop, 'the Home gesture has to reach the loaded window top').toBe(true);
    // The gesture window is 200 ms; the settle above already spans it.
    await page.waitForTimeout(250);
    await waitForSettledPane(page);

    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });
    await expect(loadEarlier, 'the loaded top must still offer a network older page').toBeVisible({ timeout: 15_000 });

    // The app's own reading anchor: the first permanent row wrapper at the
    // pane's top edge. The restore preserves this wrapper's offset; measuring an
    // inner message row would also see a segment's internal header re-layout.
    const anchor = await readTranscriptSemanticAnchor(page);
    expect(anchor, 'a row wrapper must be on screen to anchor the restore').not.toBeNull();
    expect(anchor!.identity, 'the anchor wrapper must carry an identity').not.toBeNull();

    await page.evaluate(installHistoryRequestRecorder);
    await page.evaluate(installPaneWriteRecorder);
    // Reaching the top may have left the automatic page's notice on screen.
    // Clear it, so the notice timestamps below belong to this press alone.
    await page.evaluate(() => { window.dispatchEvent(new Event('pointerdown')); });
    await expect(page.locator('[data-older-history-notice]'), 'the previous notice must be gone').toHaveCount(0);
    await page.evaluate(installOlderHistoryFeedbackSampler);
    await page.evaluate(installAnchorTraceSampler, anchor!);
    await loadEarlier.click();

    const landed = await waitForOlderHistoryLanding(page);
    let reading = landed;
    for (let attempt = 0; attempt < 20 && !reading.noticeSeen; attempt += 1) {
      await page.waitForTimeout(20);
      reading = (await readOlderHistoryFeedback(page)) ?? reading;
    }
    // The criterion's first half: a visible count/notice within 200 ms of the landing.
    expect(reading.noticeAt, 'a count notice must be drawn after the page lands').not.toBeNull();
    expect(
      reading.noticeAt! - reading.landedAt!,
      `the notice must appear within 200 ms of the landing (landed ${reading.landedAt}, notice ${reading.noticeAt})`,
    ).toBeGreaterThanOrEqual(0);
    expect(reading.noticeAt! - reading.landedAt!).toBeLessThanOrEqual(200);
    expect(reading.noticeSeen, 'the notice must be inside the viewport, not only in the DOM').toBe(true);
    expect(reading.noticeText ?? '', 'the notice must report the updated loaded count').toContain('Showing');

    // ...and the second half: the notice survives the criterion's full 2.5 s.
    await page.waitForTimeout(2_500);
    const notice = page.locator('[data-older-history-notice]');
    await expect(notice, 'the notice must remain visible for at least 2.5 s').toBeVisible();
    await expect(notice).toBeInViewport();
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control').toBe(1);

    // The anchor restore itself is not traded away for the notice (AC-216).
    // The drift is read at the placement the restore makes once the prepended
    // window commits — the app's own reading position. Rows above the anchor
    // then re-latch their placeholder heights as they mount near the viewport,
    // which moves the content under an otherwise-settled restore; that late
    // virtualisation churn is recorded below rather than attributed to the
    // placement.
    await waitForSettledPane(page);
    const anchorAfter = await readTranscriptAnchorOffset(page, anchor!);
    const requests = await readOlderPageRequests(page);
    expect(requests.length, 'the press must issue exactly one older page').toBe(1);
    const diagnostics = await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
      const bar = document.querySelector('[data-older-history]') as HTMLElement;
      const paneBox = pane.getBoundingClientRect();
      const barBox = bar.getBoundingClientRect();
      return {
        scrollTop: Math.round(pane.scrollTop),
        scrollHeight: Math.round(pane.scrollHeight),
        clientHeight: pane.clientHeight,
        barTop: Math.round(barBox.top - paneBox.top),
        barHeight: Math.round(barBox.height),
        barState: bar.getAttribute('data-older-history'),
      };
    });
    const paneWrites = (await readPaneWrites(page)).filter((write) => write.isPane);
    const anchorTrace = await readAnchorTrace(page);
    const loadingFrameIndex = anchorTrace.findIndex((frame) => frame.barState === 'loading');
    const placement = anchorTrace
      .slice(Math.max(0, loadingFrameIndex))
      .find((frame) => frame.scrollTop > 0 && frame.anchorOffset !== null);
    console.log(`older history feedback explicit trace ${JSON.stringify(anchorTrace)}`);
    console.log(`older history feedback explicit diagnostics ${JSON.stringify({
      anchor,
      placement,
      settledAnchorOffset: anchorAfter,
      requests: requests.map((request) => ({
        offset: request.offset,
        scrollTop: Math.round(request.scrollTop),
        anchorStamp: request.anchorStamp,
        anchorOffset: request.anchorOffset,
      })),
      diagnostics,
      paneWrites: paneWrites.map((write) => ({ value: Math.round(write.value), t: write.t })),
    })}`);
    expect(
      placement,
      `the restore must place the viewport after the prepend (${JSON.stringify(diagnostics)})`,
    ).toBeDefined();
    expect(
      paneWrites.length,
      'the prepend must re-place the viewport with the app\'s own restore write',
    ).toBeGreaterThan(0);
    const drift = Math.abs(placement!.anchorOffset! - anchor!.offset);
    expect(
      drift,
      `the restore must leave the anchored wrapper where it was (offset ${anchor!.offset} → ${placement!.anchorOffset}, drift ${drift}px)`,
    ).toBeLessThanOrEqual(DRIFT_PX);
    expect(anchorAfter, 'the anchored wrapper must still be drawn').not.toBeNull();

    console.log(`older history feedback explicit readings ${JSON.stringify({
      viewport: VIEWPORT,
      landedAt: reading.landedAt,
      noticeAt: reading.noticeAt,
      noticeText: reading.noticeText,
      barVisibleAfterLanding: reading.barVisibleAfterLanding,
      drift,
    })}`);
    await page.screenshot({ path: 'docs/evidence/older-history-feedback/explicit-load-earlier-1200x460.png' });
  });

  test('older history feedback: Load all keeps All messages loaded on screen at 1200x460', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);
    await page.locator(PANE).evaluate((pane) => { (pane as HTMLElement).scrollTop = 0; });
    await page.waitForTimeout(400);
    await waitForSettledPane(page);

    const loadAll = page.getByRole('button', { name: /Load all messages/ });
    await expect(loadAll, 'the completed read must be offered at the loaded top').toBeVisible({ timeout: 15_000 });
    const before = await page.locator('[data-older-history-count]').textContent();
    await loadAll.click();

    const notice = page.locator('[data-older-history-notice="all"]');
    await expect(notice, 'the completed read must be drawn outside the scroll content').toBeVisible({ timeout: 90_000 });
    await expect(notice).toHaveAttribute('role', 'status');
    await expect(notice).toContainText('All messages loaded');
    await expect(notice).toBeInViewport();

    await page.waitForTimeout(300);
    await expect(notice, 'All messages loaded must still be visible at t=300ms').toBeVisible();
    await expect(notice).toBeInViewport();
    await page.waitForTimeout(1_700);
    await expect(notice, 'All messages loaded must still be visible at t=2000ms').toBeVisible();
    await expect(notice).toBeInViewport();

    expect(await page.locator('[data-older-history]').count(), 'no second older-history control').toBe(1);
    console.log(`older history feedback load-all readings ${JSON.stringify({
      viewport: VIEWPORT,
      before,
      noticeText: await notice.textContent(),
    })}`);
    await page.screenshot({ path: 'docs/evidence/older-history-feedback/load-all-1200x460.png' });
  });

  test('older history feedback: Load all keeps All messages loaded on screen at 390x844', async ({ page }) => {
    // The bar is reachable at the tall desktop viewport; the completed notice is
    // then read after a phone-sized viewport change, with no gesture in between.
    await page.setViewportSize(VIEWPORT_SHORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);

    const loadAll = page.getByRole('button', { name: /Load all messages/ });
    await expect(loadAll, 'the completed read must be offered in the tall pane').toBeVisible({ timeout: 15_000 });
    await loadAll.click();

    const notice = page.locator('[data-older-history-notice="all"]');
    await expect(notice, 'the completed read must be drawn outside the scroll content').toBeVisible({ timeout: 90_000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(notice, 'All messages loaded must be visible at the phone width').toBeInViewport();
    await page.waitForTimeout(300);
    await expect(notice, 'All messages loaded must still be visible at t=300ms on a phone').toBeVisible();
    await expect(notice).toBeInViewport();
    await page.waitForTimeout(1_700);
    await expect(notice, 'All messages loaded must still be visible at t=2000ms on a phone').toBeVisible();
    await expect(notice).toBeInViewport();

    expect(await page.locator('[data-older-history]').count(), 'no second older-history control').toBe(1);
    console.log(`older history feedback load-all phone readings ${JSON.stringify({
      viewport: { width: 390, height: 844 },
      noticeText: await notice.textContent(),
    })}`);
    await page.screenshot({ path: 'docs/evidence/older-history-feedback/load-all-390x844.png' });
  });

  test('older history feedback: an automatic older page surfaces a notice once the bar scrolls away', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    const opened = await waitForSettledPane(page);
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX})`,
    ).toBeGreaterThan(TOP_EDGE_PX);

    await page.evaluate(installHistoryRequestRecorder);
    await page.evaluate(installOlderHistoryFeedbackSampler);
    await pointAtPane(page);

    const step = Math.max(80, Math.round(opened.clientHeight / 3));
    let older: HistoryRequest[] = [];
    for (let attempt = 0; attempt < 100 && older.length === 0; attempt += 1) {
      await page.mouse.wheel(0, -step);
      await page.waitForTimeout(140);
      older = await readOlderPageRequests(page);
    }
    expect(older.length, 'the upward wheel must issue an older page').toBeGreaterThan(0);
    expect(
      older[0].scrollTop,
      `the automatic page must be asked for at the loaded top edge (asked at scrollTop ${older[0].scrollTop})`,
    ).toBeLessThanOrEqual(TOP_EDGE_PX + 1);

    let reading = await waitForOlderHistoryLanding(page);
    for (let attempt = 0; attempt < 20 && !reading.noticeSeen; attempt += 1) {
      await page.waitForTimeout(20);
      reading = (await readOlderHistoryFeedback(page)) ?? reading;
    }
    await waitForSettledPane(page);
    reading = (await readOlderHistoryFeedback(page)) ?? reading;

    expect(reading.noticeAt, 'the automatic page must not leave the bar as the only feedback').not.toBeNull();
    expect(reading.noticeSeen, 'the notice must be visible, not only in the DOM').toBe(true);
    expect(reading.noticeText ?? '', 'the notice must report the loaded share').toContain('Showing');
    expect(
      reading.barVisibleAfterLanding,
      'the prepend must have carried the in-flow bar out of view, or the bar itself is the feedback',
    ).toBe(false);

    console.log(`older history feedback automatic readings ${JSON.stringify({
      viewport: VIEWPORT,
      requestedAt: older.map((request) => ({ offset: request.offset, scrollTop: Math.round(request.scrollTop) })),
      landedAt: reading.landedAt,
      noticeAt: reading.noticeAt,
      noticeText: reading.noticeText,
      barVisibleAfterLanding: reading.barVisibleAfterLanding,
    })}`);
    await page.screenshot({ path: 'docs/evidence/older-history-feedback/auto-page-1200x460.png' });
  });

  /**
   * The pane-level operation status.
   *
   * The in-flow bar is the only older-history control, and the prepend's anchor
   * restore can move it out of the pane while a read is still pending. This case
   * reads the status surface itself, not the bar:
   *
   * - `loading` is on screen while the delayed request is still held, so it is
   *   the accepted operation rather than the settled window;
   * - it remains on screen after the bar has left the viewport, and the landing
   *   reports the success reading from the same out-of-scroller surface;
   * - a persistent 5xx opens `error` with the manual Retry, survives ordinary
   *   scrolling, and stays readable at the phone width;
   * - the status Retry is the bounded replay: one new request chain, and the
   *   error reading is replaced rather than added to.
   */
  test('older history status: loading and failure stay visible after the bar leaves the pane', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await ensureSignedIn(page);
    await openSeededSession(page);
    const opened = await waitForSettledPane(page);
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX})`,
    ).toBeGreaterThan(TOP_EDGE_PX);

    /** Whether the in-flow control has a box inside the pane right now. */
    const readBarVisible = () => page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
      const bar = document.querySelector('[data-older-history]') as HTMLElement | null;
      if (!bar) return false;
      const paneBox = pane.getBoundingClientRect();
      const barBox = bar.getBoundingClientRect();
      return barBox.height > 0 && barBox.bottom > paneBox.top && barBox.top < paneBox.bottom;
    });

    // The automatic page is held open, so the loading reading is a real window
    // and the status can be read before the window grows.
    const OLDER_DELAY_MS = 6_000;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      const isOlderPage = url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0;
      if (isOlderPage) await new Promise((resolve) => { setTimeout(resolve, OLDER_DELAY_MS); });
      await route.continue();
    });

    await page.evaluate(installHistoryRequestRecorder);
    await pointAtPane(page);

    const step = Math.max(80, Math.round(opened.clientHeight / 3));
    let older: HistoryRequest[] = [];
    for (let attempt = 0; attempt < 100 && older.length === 0; attempt += 1) {
      await page.mouse.wheel(0, -step);
      await page.waitForTimeout(120);
      older = await readOlderPageRequests(page);
    }
    expect(older.length, 'the walk to the top must issue the automatic older page').toBe(1);

    // The reading is the accepted operation: the notice is up while the route
    // still holds the request, and it names the network page read.
    const loading = page.locator('[data-older-history-notice="loading"]');
    await expect(loading, 'the accepted read must report loading immediately').toBeVisible({ timeout: 5_000 });
    await expect(loading).toHaveAttribute('data-older-history-notice-source', 'page');
    await expect(loading).toHaveAttribute('data-older-history-notice-sticky', 'true');
    const loadingReading = await page.evaluate(() => {
      const notice = document.querySelector('[data-older-history-notice]') as HTMLElement | null;
      const bar = document.querySelector('[data-older-history]') as HTMLElement | null;
      return {
        now: Math.round(performance.now()),
        kind: notice?.getAttribute('data-older-history-notice') ?? null,
        source: notice?.getAttribute('data-older-history-notice-source') ?? null,
        text: notice?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
        barState: bar?.getAttribute('data-older-history') ?? null,
      };
    });
    const shownAtLoading = await page.evaluate(() => {
      const marker = document.querySelector('[data-older-history-shown]');
      return marker ? Number(marker.getAttribute('data-older-history-shown')) : null;
    });
    expect(loadingReading.kind, 'the held request must be the loading status').toBe('loading');
    expect(
      loadingReading.now,
      `the loading status must be up while the request is held (request at ${older[0].t}, status read at ${loadingReading.now})`,
    ).toBeGreaterThan(older[0].t);

    // Take the pane back while the read is still pending: the bar leaves the
    // viewport, the sticky status does not.
    await pointAtPane(page);
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(250);
    const barVisibleDuringLoading = await readBarVisible();
    expect(barVisibleDuringLoading, 'the scroll must carry the in-flow bar out of the pane').toBe(false);
    await expect(loading, 'the pending operation must stay readable off-pane').toBeVisible();
    await expect(loading).toBeInViewport();
    await page.screenshot({ path: 'docs/evidence/older-history-status/loading-offscreen-1200x460.png' });

    // The same out-of-scroller surface carries the success reading when the
    // held page lands, and the control still exists exactly once.
    const pageSuccess = page.locator('[data-older-history-notice="page"]');
    await expect(pageSuccess, 'the landing must report its success outside the scroller').toBeVisible({ timeout: 20_000 });
    await expect(pageSuccess).toContainText('Showing');
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control').toBe(1);
    await page.screenshot({ path: 'docs/evidence/older-history-status/success-offscreen-1200x460.png' });
    await waitForSettledPane(page);

    // The failure arm: every older-page read is refused. The status must name
    // the failure and offer the replay even after the bar scrolls away.
    await page.unroute('**/api/providers/sessions/*/messages*');
    let failureAttempts = 0;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      const isOlderPage = url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0;
      if (isOlderPage) {
        failureAttempts += 1;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: 'injected older-page failure' }),
        });
        return;
      }
      await route.continue();
    });

    // Place the pane at the loaded top without a history-triggering gesture, so
    // the failure under test is the explicit press (the automatic top read was
    // read in the loading phase above).
    await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement | null;
      if (pane) pane.scrollTop = 0;
    });
    await page.waitForTimeout(400);
    await waitForSettledPane(page);
    const loadEarlier = page.getByRole('button', { name: LOAD_EARLIER });
    await expect(loadEarlier, 'the loaded top must offer the network older page').toBeVisible({ timeout: 15_000 });
    // Ordinary scrolling may have left the previous success notice on screen;
    // clear it so the failure reading below is the next status drawn.
    await page.evaluate(() => { window.dispatchEvent(new Event('pointerdown')); });
    await loadEarlier.click();

    const errorNotice = page.locator('[data-older-history-notice="error"]');
    await expect(errorNotice, 'the exhausted failure must surface as error').toBeVisible({ timeout: 15_000 });
    await expect(errorNotice).toHaveAttribute('data-older-history-notice-source', 'older');
    await expect(errorNotice).toHaveAttribute('data-older-history-notice-sticky', 'true');
    await expect(
      errorNotice.locator('button'),
      'the unresolved failure must offer the bounded manual Retry off-pane',
    ).toBeVisible();
    expect(failureAttempts, 'the transient 5xx gets one automatic retry (2 attempts)').toBe(2);
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control').toBe(1);

    // Ordinary scrolling is not a dismissal of an unresolved failure.
    await pointAtPane(page);
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(300);
    expect(await readBarVisible(), 'the scroll must carry the in-flow bar out of the pane').toBe(false);
    await expect(errorNotice, 'the failure must survive ordinary scrolling').toBeVisible();
    await expect(errorNotice).toBeInViewport();
    await page.screenshot({ path: 'docs/evidence/older-history-status/error-offscreen-1200x460.png' });

    // The phone width still reads the same operation status.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(errorNotice, 'the failure must stay readable at the phone width').toBeInViewport({ timeout: 5_000 });
    await page.screenshot({ path: 'docs/evidence/older-history-status/error-offscreen-390x844.png' });

    // The status Retry is the bounded replay: one new request chain, and the
    // error reading is replaced by the landing rather than added to it.
    await page.unroute('**/api/providers/sessions/*/messages*');
    let retryAttempts = 0;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      const isOlderPage = url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0;
      if (isOlderPage) retryAttempts += 1;
      await route.continue();
    });
    await errorNotice.locator('button').click();
    await expect(page.locator('[data-older-history]'), 'a successful retry leaves the error state').not.toHaveAttribute(
      'data-older-history',
      'error',
      { timeout: 20_000 },
    );
    await expect(page.locator('[data-older-history-notice="error"]'), 'the failure reading is replaced').toHaveCount(0);
    expect(retryAttempts, 'the status Retry opens exactly one bounded request chain').toBe(1);
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control after Retry').toBe(1);
    await page.screenshot({ path: 'docs/evidence/older-history-status/retry-resolved-390x844.png' });

    const timeline = {
      viewport: VIEWPORT,
      phone: { width: 390, height: 844 },
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight) },
      requestedAt: older.map((request) => ({ offset: request.offset, t: request.t })),
      loading: { ...loadingReading, shown: shownAtLoading },
      barVisibleDuringLoading,
      automaticAttempts: failureAttempts,
      retryAttempts,
    };
    fs.writeFileSync(
      'docs/evidence/older-history-status/timeline.json',
      `${JSON.stringify(timeline, null, 2)}\n`,
    );
    console.log(`older history status readings ${JSON.stringify(timeline)}`);
  });
});

