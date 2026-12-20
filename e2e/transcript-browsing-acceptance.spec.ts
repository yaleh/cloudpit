import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  REQUIRED_SCENARIO_KEYS,
  planEvidenceWrite,
  resolveRunLabel,
  writeEvidenceRun,
} from './support/transcriptEvidencePromotion';

// GOAL-069 / AC-546: the final real-browser acceptance for transcript browsing.
//
// This file does not implement a second viewport owner, a second pagination
// strategy or a second scrub mechanism. It drives the shipped product through the
// real UI and records, in one ledger, what the browser and the app did:
//
//   * top-edge older-page requests (where in the loaded window they were issued),
//   * the operation status surface (`loading` / `error` / success) while the
//     in-flow control is or is not on screen,
//   * a persistent 5xx, its latch (passive top-edge scroll cannot retry it) and
//     the explicit Retry's single new chain,
//   * a full reload and a workspace-tab reactivation (the app's own "inactive
//     transcript" lifecycle) preserving a real reading position,
//   * a direct layout growth above the reading position under native anchoring,
//   * an explicit outline jump, rapid re-targeting, and input takeover during a
//     pending restore (only the latest operation may move the pane),
//   * the current scroll surface's single-flight / latest-wins window reads.
//
// The ledger is read from three independent places and never collapsed:
// in-page instruments (fetch, the single scrollTop writer, inputs, frame samples,
// row provenance), the live DOM (semantic anchor identity + pane-relative
// coordinate, status markers), and Node-side source fingerprints of the tree the
// client/server were built from. Each run writes its OWN
// `docs/evidence/transcript-browsing-acceptance/<label>.json` (label from
// `ACCEPTANCE_RUN_LABEL`, otherwise a UTC stamp + pid) and its own labelled
// screenshots; only a run that recorded all four scenarios atomically promotes
// `latest.json`, so an early-stage crash leaves `<label>.failed.json` (with its
// `stage`) and cannot overwrite the last complete ledger.
//
// Real Chromium against the real backend + Vite client started by
// playwright.config.ts (isolated data dir). Nothing is stubbed except the two
// deliberate failure/delay arms, each of which records its injection.
//
// AC-218/AC-219 were retired (`superseded`) on 2026-10-04 by `bd393444c`, which
// removed the drawn scrollbar, the turn rail and the scrub-window loader and
// restored the native scrollbar. Their specs are red by design against the
// current tree (they address `[data-scrollbar-thumb]`, which no longer exists).
// This acceptance therefore records the shipped mechanism — the native scrollbar
// and the shared id-addressed window loader — including its serialised,
// latest-wins window reads (the outline-jump arm). It adds no second scrub
// implementation; the ledger records the retired selectors' absence explicitly.

/** ChatMessagesPane's scroll container. */
const PANE = '.chat-messages-pane';
/** Session the seeded transcript belongs to; mirrors playwright.config.ts's own seed. */
const SESSION_ID = 'e2e-transcript-jump';
/** Display name the sidebar renders for it. */
const SESSION_NAME = 'transcript-jump';
/** The project row's accessible name starts with the workspace's basename. */
const PROJECT_NAME = 'transcript-jump-workspace';
/** A short, wide pane, so the first page stands well above the loaded top edge. */
const VIEWPORT = { width: 1200, height: 460 };
/** The control's accessible name, from `session.messages.loadEarlier`. */
const LOAD_EARLIER = 'Load earlier messages';
/** The loaded-window top edge; mirrors `OLDER_PAGE_TOP_EDGE_PX` in the session policy. */
const TOP_EDGE_PX = 120;
/** The anchored row's offset may move by at most this, in CSS pixels. */
const DRIFT_PX = 1.5;
/** A history request's own page floor. */
const PAGE_FLOOR = 50;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const EVIDENCE_DIR = process.env.ACCEPTANCE_EVIDENCE_DIR
  ? path.resolve(process.env.ACCEPTANCE_EVIDENCE_DIR)
  : path.join(APP_ROOT, 'docs', 'evidence', 'transcript-browsing-acceptance');
const RUN_LABEL = resolveRunLabel(process.env.ACCEPTANCE_RUN_LABEL);

/**
 * The source files whose behaviour this acceptance is about. They are fingerprinted
 * from BOTH the checkout and the content-addressed snapshot the client webServer is
 * actually serving, so "fresh source build" is a mechanical equality rather than an
 * assumption. Server files are fingerprinted from the checkout (the e2e server is a
 * content-hashed bundle of exactly this tree).
 */
const CLIENT_SOURCE_FILES = [
  'src/modules/chat-session/scroll/olderPageDispatcher.ts',
  'src/modules/chat-session/scroll/transcriptAnchorPolicy.ts',
  'src/modules/chat-session/scroll/transcriptRestoreAnchor.ts',
  'src/modules/chat-session/scroll/transcriptScrollController.ts',
  'src/modules/chat-session/scroll/transcriptSemanticAnchor.ts',
  'src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts',
  'src/modules/chat-session/store/sessionHistoryOperation.ts',
  'src/modules/chat-session/store/sessionOlderPageRead.ts',
  'src/modules/chat-session/utils/session/history/olderHistoryState.ts',
  'src/modules/chat-session/utils/session/history/sessionMessagePagination.ts',
  'src/modules/chat/transcript/history/OlderHistoryBar.tsx',
  'src/modules/chat/transcript/history/OlderHistoryNotice.tsx',
  'src/modules/chat/transcript/history/useOlderHistoryNotice.ts',
  'src/modules/chat/transcript/rows/LazyMessageRow.tsx',
] as const;

const SERVER_SOURCE_FILES = [
  'server/modules/providers/provider.routes.ts',
  'server/modules/providers/list/claude/sessions/history.ts',
  'server/modules/providers/list/claude/sessions/claude-sessions.provider.ts',
] as const;

type Anchor = { kind: 'message' | 'work-segment-header'; identity: string; offset: number };

type StatusReading = {
  barState: string | null;
  barVisible: boolean | null;
  /** The app's native-anchoring switch: `none` while an app-owned operation is arbitrating. */
  overflowAnchor: string | null;
  notice: {
    kind: string | null;
    source: string | null;
    sticky: string | null;
    text: string | null;
    visible: boolean;
  } | null;
};

type PaneSnapshot = {
  scrollTop: number | null;
  clientHeight: number | null;
  scrollHeight: number | null;
  gap: number | null;
  rows: number;
  measuredRows: number;
  pendingLayoutRows: number;
  inputSequence: number;
  anchor: Anchor | null;
  residual: string | null;
  status: StatusReading;
};

type HistoryRequest = {
  id: number;
  t: number;
  status: number | 'network-error' | null;
  endedAt: number | null;
  limit: number | null;
  offset: number;
  around: string | null;
  at: PaneSnapshot;
};

type PaneWrite = { value: number; t: number; stack: string | null; at: PaneSnapshot };
type InputRecord = { t: number; kind: string; key: string | null; deltaY: number | null; sequence: number };
type Frame = { t: number; scrollTop: number; scrollHeight: number; rows: number; anchor: Anchor | null; status: StatusReading };

type Ledger = {
  pageStartedAt: number;
  inputSequence: number;
  requests: HistoryRequest[];
  writes: PaneWrite[];
  inputs: InputRecord[];
  frames: Frame[];
};

/**
 * The in-page instruments.
 *
 * Installed before the app's first script runs (and again on every reload), so no
 * request, input or scrollTop write escapes it. Nothing is altered: the native fetch
 * and the original `scrollTop` descriptor are called through, and every listener is a
 * passive recorder. The frame sampler only appends a frame when a reading changed.
 */
const installAcceptanceLedger = () => {
  const w = window as unknown as { __transcriptBrowsingLedger?: Ledger };
  if (w.__transcriptBrowsingLedger) return;
  const state: Ledger = {
    pageStartedAt: Math.round(performance.now()),
    inputSequence: 0,
    requests: [],
    writes: [],
    inputs: [],
    frames: [],
  };
  w.__transcriptBrowsingLedger = state;

  const round = (value: number) => Math.round(value * 100) / 100;
  const paneOf = () => document.querySelector('.chat-messages-pane') as HTMLElement | null;
  const parseMembers = (raw: string | undefined): string[] => {
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((member): member is string => typeof member === 'string') : [];
    } catch {
      return raw.split(/\s+/).filter(Boolean);
    }
  };
  const readAnchor = (): Anchor | null => {
    const pane = paneOf();
    if (!pane) return null;
    const paneTop = pane.getBoundingClientRect().top;
    const selected = Array.from(
      pane.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'),
    )
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom >= paneTop)
      .sort((left, right) => left.rect.top - right.rect.top)[0];
    if (!selected) return null;
    const members = parseMembers(selected.element.dataset.transcriptAnchorMembers);
    if (members.length > 0) {
      return {
        kind: 'work-segment-header',
        identity: members[0]!,
        offset: round(selected.rect.top - paneTop),
      };
    }
    const identity = selected.element.dataset.transcriptViewportId;
    return identity ? { kind: 'message', identity, offset: round(selected.rect.top - paneTop) } : null;
  };
  const countRows = (pane: HTMLElement | null): number => {
    if (!pane) return 0;
    return (Array.from(pane.querySelectorAll('[data-message-timestamp]')) as HTMLElement[]).filter(
      (row) => !row.parentElement?.closest('[data-message-timestamp]'),
    ).length;
  };
  const readStatus = (pane: HTMLElement | null): StatusReading => {
    const bar = document.querySelector('[data-older-history]') as HTMLElement | null;
    const notice = document.querySelector('[data-older-history-notice]') as HTMLElement | null;
    let barVisible: boolean | null = null;
    if (pane && bar) {
      const paneBox = pane.getBoundingClientRect();
      const barBox = bar.getBoundingClientRect();
      barVisible = barBox.height > 0 && barBox.bottom > paneBox.top && barBox.top < paneBox.bottom;
    }
    let noticeReading: StatusReading['notice'] = null;
    if (notice) {
      const box = notice.getBoundingClientRect();
      noticeReading = {
        kind: notice.getAttribute('data-older-history-notice'),
        source: notice.getAttribute('data-older-history-notice-source'),
        sticky: notice.getAttribute('data-older-history-notice-sticky'),
        text: notice.textContent?.replace(/\s+/g, ' ').trim() ?? null,
        visible: box.height > 0 && box.bottom > 0 && box.top < window.innerHeight,
      };
    }
    return {
      barState: bar ? bar.getAttribute('data-older-history') : null,
      barVisible,
      overflowAnchor: pane ? pane.style.overflowAnchor || null : null,
      notice: noticeReading,
    };
  };
  const snapshot = (): PaneSnapshot => {
    const pane = paneOf();
    return {
      scrollTop: pane ? round(pane.scrollTop) : null,
      clientHeight: pane ? Math.round(pane.clientHeight) : null,
      scrollHeight: pane ? Math.round(pane.scrollHeight) : null,
      gap: pane ? Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight) : null,
      rows: countRows(pane),
      measuredRows: pane ? pane.querySelectorAll('[data-row-measured="true"]').length : 0,
      pendingLayoutRows: pane ? pane.querySelectorAll('[data-row-layout-state="mounted-pending-layout"]').length : 0,
      inputSequence: state.inputSequence,
      anchor: readAnchor(),
      residual: pane?.dataset.transcriptAnchorResidual ?? null,
      status: readStatus(pane),
    };
  };

  // The app's own history reads, with the loaded-window reading at the moment the
  // fetch was made — the same synchronous step the restore captures its anchor in.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL | null = null;
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      url = new URL(raw, window.location.origin);
    } catch {
      url = null;
    }
    const isHistory = url !== null
      && /\/api\/providers\/sessions\/[^/]+\/messages$/.test(url.pathname)
      && (url.searchParams.get('limit') !== null || url.searchParams.get('around') !== null);
    if (!isHistory) return nativeFetch(input, init);
    const record: HistoryRequest = {
      id: state.requests.length + 1,
      t: round(performance.now()),
      status: null,
      endedAt: null,
      limit: url.searchParams.get('limit') === null ? null : Number(url.searchParams.get('limit')),
      offset: Number(url.searchParams.get('offset') ?? '0'),
      around: url.searchParams.get('around'),
      at: snapshot(),
    };
    state.requests.push(record);
    const pending = nativeFetch(input, init);
    pending.then(
      (response) => {
        record.status = response.status;
        record.endedAt = round(performance.now());
      },
      () => {
        record.status = 'network-error';
        record.endedAt = round(performance.now());
      },
    );
    return pending;
  }) as typeof window.fetch;

  // The one application writer. A wheel, a key and the browser's native anchoring
  // never go through this setter, so a recorded pane write is the app placing the
  // viewport; the stack names which owner path made it.
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (descriptor?.get && descriptor?.set) {
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      enumerable: descriptor.enumerable,
      get(this: Element) {
        return descriptor.get!.call(this);
      },
      set(this: Element, value: number) {
        if (this.classList?.contains('chat-messages-pane')) {
          const stack = (new Error().stack ?? '')
            .split('\n')
            .slice(2, 5)
            .map((line) => line.trim())
            .join(' | ')
            .slice(0, 240);
          state.writes.push({ value: round(value), t: round(performance.now()), stack, at: snapshot() });
        }
        descriptor.set!.call(this, value);
      },
    });
  }

  // Trusted inputs, monotonically sequenced. The sequence is the app's own
  // "newer input takes the pane back" reading.
  const note = (kind: string, event: Event) => {
    state.inputSequence += 1;
    const wheel = kind === 'wheel' ? (event as WheelEvent) : null;
    const key = kind === 'keydown' ? (event as KeyboardEvent) : null;
    state.inputs.push({
      t: round(performance.now()),
      kind,
      key: key?.key ?? null,
      deltaY: wheel ? round(wheel.deltaY) : null,
      sequence: state.inputSequence,
    });
  };
  for (const kind of ['wheel', 'keydown', 'touchstart', 'pointerdown', 'pointerup', 'pointermove']) {
    window.addEventListener(kind, (event) => note(kind, event), { capture: true, passive: true });
  }

  // Frame samples: only a changed reading is appended, so a long case's ledger
  // stays a reading rather than a recording of identical frames.
  const startedAt = performance.now();
  const tick = () => {
    const pane = paneOf();
    const frame: Frame = {
      t: round(performance.now()),
      scrollTop: pane ? round(pane.scrollTop) : 0,
      scrollHeight: pane ? Math.round(pane.scrollHeight) : 0,
      rows: countRows(pane),
      anchor: readAnchor(),
      status: readStatus(pane),
    };
    const last = state.frames[state.frames.length - 1];
    if (
      !last
      || last.scrollTop !== frame.scrollTop
      || last.scrollHeight !== frame.scrollHeight
      || last.rows !== frame.rows
      || JSON.stringify(last.anchor) !== JSON.stringify(frame.anchor)
      || JSON.stringify(last.status) !== JSON.stringify(frame.status)
    ) {
      state.frames.push(frame);
    }
    if (performance.now() - startedAt < 45_000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

/** The ledger as the page has recorded it so far. */
const readLedger = (page: Page): Promise<Ledger> =>
  page.evaluate(() =>
    JSON.parse(JSON.stringify(
      (window as unknown as { __transcriptBrowsingLedger?: Ledger }).__transcriptBrowsingLedger ?? {
        pageStartedAt: 0,
        inputSequence: 0,
        requests: [],
        writes: [],
        inputs: [],
        frames: [],
      },
    )) as Ledger,
  );

/** The rows the pane currently draws, counted the way the store counts persisted rows. */
const readRows = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    return (Array.from(pane.querySelectorAll('[data-message-timestamp]')) as HTMLElement[]).filter(
      (row) => !row.parentElement?.closest('[data-message-timestamp]'),
    ).length;
  });

/** The older-page requests the app has issued, newest last. */
const olderPageRequests = (ledger: Ledger): HistoryRequest[] => ledger.requests.filter((request) => request.offset > 0);

/** The loaded share the in-flow control reports, as a number. */
const readShown = (page: Page) =>
  page.evaluate(() => {
    const marker = document.querySelector('[data-older-history-shown]');
    return marker ? Number(marker.getAttribute('data-older-history-shown')) : null;
  });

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

/** Opens the seeded jump session through the sidebar's own link. */
const openSeededSession = async (page: Page) => {
  const link = page.locator('a[href^="/session/"]').filter({ hasText: SESSION_NAME });
  const projectRow = () => page.getByRole('button', { name: new RegExp(`^${PROJECT_NAME}`) }).first();
  await expect(projectRow(), 'indexing the seeded transcript must register its project').toBeVisible({
    timeout: 30_000,
  });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await link.isVisible().catch(() => false)) break;
    await projectRow().click();
    try {
      await expect(link).toBeVisible({ timeout: 10_000 });
      break;
    } catch {
      // Collapsed again (or the click missed); the loop clicks once more.
    }
  }
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/session/${SESSION_ID}$`));
  await expect(page.locator(`${PANE} .chat-message`).first()).toBeVisible({ timeout: 30_000 });
};

type Geometry = { scrollTop: number; scrollHeight: number; clientHeight: number; gap: number };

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

/** Waits for the pane to stop moving, so a reading is the steady state, not the first sample. */
const waitForSettledPane = async (page: Page): Promise<Geometry> => {
  let previous: Geometry | null = null;
  let stable = 0;
  for (let attempt = 0; attempt < 150; attempt += 1) {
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
    await page.waitForTimeout(70);
  }
  throw new Error('the transcript pane never stopped moving');
};

const pointAtPane = async (page: Page) => {
  const box = await page.locator(PANE).boundingBox();
  if (!box) throw new Error('the transcript pane has no box to aim a gesture at');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};

/** The semantic anchor the pane is reading at its top edge, read live. */
const readTopAnchor = (page: Page): Promise<Anchor | null> =>
  page.evaluate(() => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    const paneTop = pane.getBoundingClientRect().top;
    const parseMembers = (raw: string | undefined): string[] => {
      if (!raw) return [];
      try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((member): member is string => typeof member === 'string') : [];
      } catch {
        return raw.split(/\s+/).filter(Boolean);
      }
    };
    const selected = Array.from(
      pane.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'),
    )
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom >= paneTop)
      .sort((left, right) => left.rect.top - right.rect.top)[0];
    if (!selected) return null;
    const members = parseMembers(selected.element.dataset.transcriptAnchorMembers);
    if (members.length > 0) {
      return {
        kind: 'work-segment-header' as const,
        identity: members[0]!,
        offset: Math.round((selected.rect.top - paneTop) * 100) / 100,
      };
    }
    const identity = selected.element.dataset.transcriptViewportId;
    return identity
      ? { kind: 'message' as const, identity, offset: Math.round((selected.rect.top - paneTop) * 100) / 100 }
      : null;
  });

/** Resolves the same identity now and reads its pane-relative coordinate. */
const readAnchorOffset = (page: Page, anchor: Anchor): Promise<number | null> =>
  page.evaluate((target) => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    const paneTop = pane.getBoundingClientRect().top;
    const parseMembers = (raw: string | undefined): string[] => {
      if (!raw) return [];
      try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((member): member is string => typeof member === 'string') : [];
      } catch {
        return raw.split(/\s+/).filter(Boolean);
      }
    };
    const element = Array.from(
      pane.querySelectorAll<HTMLElement>('[data-transcript-viewport-id], [data-transcript-anchor-members]'),
    ).find((candidate) => (
      target.kind === 'message'
        ? candidate.dataset.transcriptViewportId === target.identity
        : parseMembers(candidate.dataset.transcriptAnchorMembers).includes(target.identity)
    ));
    return element ? Math.round((element.getBoundingClientRect().top - paneTop) * 100) / 100 : null;
  }, anchor);

/** The reading anchor the app's own restore will hold, with its offset at request time. */
const anchorAt = (snapshot: PaneSnapshot): Anchor | null => snapshot.anchor;

/** Grows the boxes above the reading position in place, the direct layout change AC-110's style uses. */
const growRowsAboveViewport = (page: Page, growth: number) =>
  page.evaluate((amount) => {
    const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
    const paneTop = pane.getBoundingClientRect().top;
    const rows = (Array.from(pane.querySelectorAll('[data-message-timestamp]')) as HTMLElement[])
      .filter((row) => !row.parentElement?.closest('[data-message-timestamp]'))
      .filter((row) => row.getBoundingClientRect().bottom <= paneTop)
      .reverse();
    const grown: { before: number; after: number }[] = [];
    let remaining = amount;
    for (const row of rows) {
      if (remaining <= 0) break;
      const before = row.getBoundingClientRect().height;
      const after = before + remaining;
      row.style.height = `${after}px`;
      row.style.minHeight = `${after}px`;
      row.style.overflow = 'hidden';
      grown.push({ before, after });
      remaining = 0;
    }
    return { grown, scrollHeight: pane.scrollHeight };
  }, growth);

/** Waits for the pane's drawn rows to exceed `before`, or fails naming the wait. */
const waitForRowGrowth = async (page: Page, before: number, timeoutMs = 20_000) => {
  const started = Date.now();
  let rows = before;
  while (Date.now() - started < timeoutMs) {
    rows = await readRows(page);
    if (rows > before) return rows;
    await page.waitForTimeout(100);
  }
  throw new Error(`the older page never landed (rows stayed at ${before}; last read ${rows})`);
};

/** A real wheel walk up to the loaded top, stopping as soon as the app asks for an older page. */
const walkUpUntilOlderPage = async (page: Page, step: number, expectedCount: number) => {
  let older: HistoryRequest[] = [];
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await page.mouse.wheel(0, -step);
    // Poll after each gesture without sending another wheel: a wheel that arrives
    // after the request is a newer trusted input and would (correctly) revoke the
    // restore this arm is measuring.
    for (let poll = 0; poll < 12; poll += 1) {
      await page.waitForTimeout(50);
      older = olderPageRequests(await readLedger(page));
      if (older.length >= expectedCount) return older;
    }
  }
  return older;
};

/** The last trusted input of one kind, if any. */
const lastInputOfKind = (ledger: Ledger, kind: string): InputRecord | null => {
  const matches = ledger.inputs.filter((input) => input.kind === kind);
  return matches.length > 0 ? matches[matches.length - 1]! : null;
};

/** Every app scrollTop write at or after `t`. */
const writesSince = (ledger: Ledger, t: number): PaneWrite[] => ledger.writes.filter((write) => write.t >= t);

/** A sha256 over `relPath`'s content under `root`, or null when the file is absent there. */
const fileDigest = (root: string, relPath: string): string | null => {
  const absolute = path.join(root, relPath);
  if (!fs.existsSync(absolute)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
};

type HealthReading = { status: number; body: unknown } | null;

type RunLedger = {
  label: string;
  startedAt: string;
  /** The furthest the run got: an early crash is attributable, not an anonymous empty ledger. */
  stage: 'module' | 'fingerprint' | 'scenarios';
  command: string;
  fingerprint: {
    gitSha: string | null;
    gitDirty: string;
    clientRoot: string | null;
    clientRootIsSnapshot: boolean;
    clientRootKey: string | null;
    servedEqualsCheckout: boolean;
    digest: string;
    files: { path: string; checkout: string | null; served: string | null }[];
    server: { path: string; checkout: string | null }[];
    health: HealthReading;
  } | null;
  scenarios: Record<string, unknown>;
};

const runLedger: RunLedger = {
  label: RUN_LABEL,
  startedAt: new Date().toISOString(),
  stage: 'module',
  command: 'npx playwright test e2e/transcript-browsing-acceptance.spec.ts',
  fingerprint: null,
  scenarios: {},
};

const git = (args: string[]): string => {
  try {
    return execFileSync('git', args, { cwd: APP_ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

const buildFingerprint = (health: HealthReading): NonNullable<RunLedger['fingerprint']> => {
  const clientRoot = process.env.QUAY_E2E_CLIENT_ROOT ?? null;
  const servedRoot = clientRoot !== null && fs.existsSync(clientRoot) ? clientRoot : APP_ROOT;
  const files = CLIENT_SOURCE_FILES.map((relPath) => ({
    path: relPath,
    checkout: fileDigest(APP_ROOT, relPath),
    served: fileDigest(servedRoot, relPath),
  }));
  const server = SERVER_SOURCE_FILES.map((relPath) => ({ path: relPath, checkout: fileDigest(APP_ROOT, relPath) }));
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify({ files: files.map((file) => [file.path, file.served ?? file.checkout]), server }))
    .digest('hex');
  let clientRootKey: string | null = null;
  if (clientRoot !== null) {
    try {
      clientRootKey = fs.readFileSync(path.join(clientRoot, '.quay-e2e-clientroot-key'), 'utf8').trim();
    } catch {
      clientRootKey = null;
    }
  }
  return {
    gitSha: git(['rev-parse', 'HEAD']) || null,
    gitDirty: git(['status', '--porcelain']),
    clientRoot,
    clientRootIsSnapshot: clientRoot !== null && path.basename(path.dirname(clientRoot)).endsWith('-clientroot-cache'),
    clientRootKey,
    servedEqualsCheckout: files.every((file) => file.served === file.checkout),
    digest,
    files,
    server,
    health,
  };
};

test.describe.configure({ timeout: 120_000 });

test.beforeAll(async ({ request }) => {
  let health: { status: number; body: unknown } | null = null;
  try {
    const response = await request.get('/health');
    health = { status: response.status(), body: await response.json().catch(() => null) };
  } catch {
    health = null;
  }
  runLedger.fingerprint = buildFingerprint(health);
  runLedger.stage = 'fingerprint';
  // The served client tree must be this checkout's source, byte for byte. A
  // failure names the stale path instead of letting the run measure a bundle it
  // cannot attribute.
  expect(
    runLedger.fingerprint.clientRoot,
    'playwright.config.ts must publish QUAY_E2E_CLIENT_ROOT to the spec',
  ).not.toBeNull();
  expect(
    runLedger.fingerprint.clientRootIsSnapshot,
    `the served client root must be the run's content-addressed source snapshot (got ${runLedger.fingerprint.clientRoot})`,
  ).toBe(true);
  expect(
    runLedger.fingerprint.servedEqualsCheckout,
    `the served client tree must equal this checkout's source (${JSON.stringify(
      runLedger.fingerprint.files.filter((file) => file.served !== file.checkout),
    )})`,
  ).toBe(true);
});

test.afterAll(() => {
  // Self-check the promotion rule inside the criterion itself (no extra test case, so the
  // acceptance's own "4 passed" contract is unchanged): a complete ledger is promotable,
  // an early-stage ledger is not and lands on its own `.failed.json`.
  const complete = planEvidenceWrite('self-check-complete', {
    scenarios: Object.fromEntries(REQUIRED_SCENARIO_KEYS.map((key) => [key, true])),
  });
  const incomplete = planEvidenceWrite('self-check-incomplete', { scenarios: { topEdge: true } });
  expect(complete.kind, 'a ledger with all four scenarios is promotable').toBe('complete');
  expect(complete.promoteLatest).toBe(true);
  expect(complete.targetName).toBe('self-check-complete.json');
  expect(incomplete.kind, 'an early-stage ledger is not promotable').toBe('incomplete');
  expect(incomplete.promoteLatest).toBe(false);
  expect(incomplete.targetName).toBe('self-check-incomplete.failed.json');
  expect(incomplete.missingScenarioKeys).toContain('outlineJump');

  const plan = writeEvidenceRun(EVIDENCE_DIR, RUN_LABEL, runLedger);
  console.log(`evidence ${JSON.stringify({
    label: RUN_LABEL,
    kind: plan.kind,
    target: plan.targetName,
    promoteLatest: plan.promoteLatest,
    stage: runLedger.stage,
    missingScenarioKeys: plan.missingScenarioKeys,
  })}`);
});

test.describe('transcript browsing acceptance', () => {
  test('top edge paging: the request is issued at the loaded top, the pending status survives the control leaving the pane, and the reading anchor holds', async ({ page }) => {
    runLedger.stage = 'scenarios';
    await page.setViewportSize(VIEWPORT);
    await page.addInitScript(installAcceptanceLedger);
    await ensureSignedIn(page);
    await openSeededSession(page);
    const opened = await waitForSettledPane(page);
    const openedRows = await readRows(page);
    const shownBefore = await readShown(page);
    expect(
      opened.scrollTop,
      `the first screen must open above the top edge (${opened.scrollTop} <= ${TOP_EDGE_PX})`,
    ).toBeGreaterThan(TOP_EDGE_PX);
    expect(shownBefore, 'the control must report the loaded share').not.toBeNull();

    // Hold the automatic older page, so `loading` is a real window rather than a
    // settled state.
    const HOLD_MS = Number(process.env.ACCEPTANCE_HOLD_MS ?? '2200');
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0) {
        await new Promise((resolve) => { setTimeout(resolve, HOLD_MS); });
      }
      await route.continue();
    });

    await pointAtPane(page);
    const step = Math.max(80, Math.round(opened.clientHeight / 3));
    const firstWalk = await walkUpUntilOlderPage(page, step, 1);
    expect(firstWalk.length, 'the walk to the loaded top must ask for exactly one page').toBe(1);
    const first = firstWalk[0]!;
    expect(
      first.at.scrollTop,
      `the page must be asked for at the loaded top edge (asked at ${first.at.scrollTop})`,
    ).toBeLessThanOrEqual(TOP_EDGE_PX + 1);
    expect(first.limit, `the page must ask for at least ${PAGE_FLOOR} rows`).toBeGreaterThanOrEqual(PAGE_FLOOR);
    expect(anchorAt(first.at), 'the request must be made with a row on screen to anchor on').not.toBeNull();

    // The accepted operation is drawn on the pane-level status, not only in the
    // in-flow control.
    const loadingNotice = page.locator('[data-older-history-notice="loading"]');
    await expect(loadingNotice, 'the held read must report loading').toBeVisible({ timeout: 5_000 });
    await expect(loadingNotice).toHaveAttribute('data-older-history-notice-source', 'page');
    await expect(loadingNotice).toHaveAttribute('data-older-history-notice-sticky', 'true');

    // It lands. The in-flow control is visible at the loaded top, so it is itself
    // the success reading (the pane-level success notice is for a control that has
    // left the pane — that arm is exercised by the takeover below).
    const rowsAfterFirst = await waitForRowGrowth(page, openedRows);
    await waitForSettledPane(page);
    await expect(page.locator('[data-older-history]'), 'the landed page must be drawn in the control').toHaveAttribute(
      'data-older-history',
      'page',
    );
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control').toBe(1);
    expect(await readShown(page), 'the landing must grow the loaded share').toBeGreaterThan(shownBefore!);

    // The prepend's restore holds the anchored row's pane-relative coordinate.
    const anchor = anchorAt(first.at)!;
    const anchorAfter = await readAnchorOffset(page, anchor);
    expect(anchorAfter, 'the anchored row must still be resolvable after the prepend').not.toBeNull();
    const prependDrift = Math.abs(anchorAfter! - anchor.offset);
    const ledgerAfterFirst = await readLedger(page);
    const restoreWrites = writesSince(ledgerAfterFirst, first.t);
    console.log(`top-edge landing readings ${JSON.stringify({
      holdMs: HOLD_MS,
      requestAnchor: anchor,
      anchorAfter,
      prependDrift,
      writes: restoreWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
      requests: ledgerAfterFirst.requests.map((request) => ({
        id: request.id,
        t: request.t,
        status: request.status,
        endedAt: request.endedAt,
        offset: request.offset,
        limit: request.limit,
        scrollTop: request.at.scrollTop,
        anchor: request.at.anchor,
        overflowAnchor: request.at.status.overflowAnchor,
      })),
      inputs: ledgerAfterFirst.inputs.slice(-6),
      frames: ledgerAfterFirst.frames.slice(-10),
    })}`);
    runLedger.scenarios.topEdge = {
      phase: 'delayed-landing',
      holdMs: HOLD_MS,
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight), rows: openedRows },
      shownBefore,
      requestAnchor: anchor,
      landingAnchorOffset: anchorAfter,
      prependDriftPx: prependDrift,
      restoreWrites: restoreWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
      requests: ledgerAfterFirst.requests.map((request) => ({
        id: request.id,
        t: request.t,
        status: request.status,
        endedAt: request.endedAt,
        offset: request.offset,
        limit: request.limit,
        scrollTop: request.at.scrollTop,
        anchor: request.at.anchor,
        overflowAnchor: request.at.status.overflowAnchor,
      })),
      landingFrames: ledgerAfterFirst.frames.slice(-10),
    };
    expect(
      prependDrift,
      `the prepend must hold the anchored row (offset ${anchor.offset} → ${anchorAfter}, drift ${prependDrift}px)`,
    ).toBeLessThanOrEqual(DRIFT_PX);
    expect(
      restoreWrites.length,
      `the prepend must be placed by the app's one writer (writes after the fetch: ${JSON.stringify(
        restoreWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
      )})`,
    ).toBeGreaterThan(0);
    expect(olderPageRequests(ledgerAfterFirst).length, 'the one arrival must issue exactly one page').toBe(1);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-top-edge-settled-1200x460.png`) });

    // A direct layout growth above the reading position: ordinary reading uses
    // browser-native anchoring, so the app must not write the pane at all.
    await page.waitForTimeout(400);
    const growthAnchor = await readTopAnchor(page);
    expect(growthAnchor, 'a reading anchor must be on screen before the layout change').not.toBeNull();
    const writesBeforeGrowth = (await readLedger(page)).writes.length;
    const growth = await growRowsAboveViewport(page, 240);
    await page.waitForTimeout(200);
    const growthOffset = await readAnchorOffset(page, growthAnchor!);
    const writesAfterGrowth = (await readLedger(page)).writes.length;
    const growthDrift = growthOffset === null ? null : Math.abs(growthOffset - growthAnchor!.offset);
    expect(
      growthOffset,
      `the anchored row must survive the layout growth (it left the pane; grew ${JSON.stringify(growth.grown)})`,
    ).not.toBeNull();
    expect(
      growthDrift,
      `native anchoring must hold the row (offset ${growthAnchor!.offset} → ${growthOffset}, drift ${growthDrift}px)`,
    ).toBeLessThanOrEqual(DRIFT_PX);
    expect(
      writesAfterGrowth - writesBeforeGrowth,
      'an ordinary layout change must not make the app write the viewport',
    ).toBe(0);

    // The second arm: the same pending operation with the reader taking the pane
    // back while it is in flight. The held request must not pull the viewport
    // back when it lands; native anchoring holds the row the reader chose.
    await page.unroute('**/api/providers/sessions/*/messages*');
    const HOLD_TAKEOVER_MS = 3_500;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0) {
        await new Promise((resolve) => { setTimeout(resolve, HOLD_TAKEOVER_MS); });
      }
      await route.continue();
    });
    await pointAtPane(page);
    const rowsBeforeSecond = await readRows(page);
    const shownBeforeSecond = await readShown(page);
    const secondWalk = await walkUpUntilOlderPage(page, step, 2);
    expect(secondWalk.length, 'the second walk must issue one more page').toBe(2);
    const second = secondWalk[1]!;
    await expect(page.locator('[data-older-history-notice="loading"]'), 'the second read must report loading').toBeVisible({
      timeout: 5_000,
    });

    // Take the pane back while the read is still in flight.
    await page.mouse.wheel(0, 640);
    await page.waitForTimeout(250);
    const takeoverLedger = await readLedger(page);
    const takeoverInput = lastInputOfKind(takeoverLedger, 'wheel');
    expect(takeoverInput, 'the takeover gesture must be recorded').not.toBeNull();
    const takeoverAnchor = await readTopAnchor(page);
    const barVisibleAtTakeover = await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
      const bar = document.querySelector('[data-older-history]') as HTMLElement | null;
      if (!bar) return false;
      const paneBox = pane.getBoundingClientRect();
      const barBox = bar.getBoundingClientRect();
      return barBox.height > 0 && barBox.bottom > paneBox.top && barBox.top < paneBox.bottom;
    });
    expect(barVisibleAtTakeover, 'the scroll must carry the in-flow control out of the pane').toBe(false);
    await expect(
      page.locator('[data-older-history-notice="loading"]'),
      'the pending status must stay readable after the control leaves the pane',
    ).toBeInViewport({ timeout: 5_000 });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-top-edge-loading-offscreen-1200x460.png`) });

    const rowsAfterSecond = await waitForRowGrowth(page, rowsBeforeSecond);
    const takeoverSuccess = page.locator('[data-older-history-notice="page"]');
    await expect(
      takeoverSuccess,
      'the landing must report its success reading while the in-flow control is off-pane',
    ).toBeVisible({ timeout: 15_000 });
    await expect(takeoverSuccess).toContainText('Showing');
    await waitForSettledPane(page);
    const afterTakeover = await readLedger(page);
    const staleWrites = writesSince(afterTakeover, takeoverInput!.t);
    const takeoverOffset = takeoverAnchor === null ? null : await readAnchorOffset(page, takeoverAnchor);
    const takeoverDrift = takeoverAnchor === null || takeoverOffset === null
      ? null
      : Math.abs(takeoverOffset - takeoverAnchor.offset);
    expect(
      takeoverDrift,
      `native anchoring must hold the reader's chosen row across the stale landing (drift ${takeoverDrift}px)`,
    ).not.toBeNull();
    expect(takeoverDrift, `the reader's row must not move (drift ${takeoverDrift}px)`).toBeLessThanOrEqual(DRIFT_PX);
    expect(
      staleWrites.length,
      `a newer input must revoke the restore: no app pane write after the takeover gesture (${JSON.stringify(
        staleWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
      )})`,
    ).toBe(0);
    expect(rowsAfterSecond, 'the older page must still commit its data').toBeGreaterThan(rowsBeforeSecond);
    expect(await readShown(page), 'the committed data must advance the loaded share').toBeGreaterThan(
      shownBeforeSecond!,
    );
    expect(olderPageRequests(afterTakeover).length, 'no retry storm: the second arrival issues one page').toBe(2);
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control after takeover').toBe(
      1,
    );
    expect(
      await page.evaluate(() => (document.querySelector('.chat-messages-pane') as HTMLElement).dataset.transcriptAnchorResidual ?? null),
      'a stale restore must not leave an unresolved residual',
    ).toBeNull();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-top-edge-takeover-1200x460.png`) });

    const finalLedger = await readLedger(page);
    runLedger.scenarios.topEdge = {
      opened: { scrollTop: Math.round(opened.scrollTop), clientHeight: Math.round(opened.clientHeight), rows: openedRows },
      shownBefore,
      firstRequest: {
        t: first.t,
        offset: first.offset,
        limit: first.limit,
        scrollTop: first.at.scrollTop,
        anchor: first.at.anchor,
      },
      loadingStatus: {
        kind: 'loading',
        source: 'page',
        sticky: 'true',
        barVisibleAtTakeover,
      },
      landing: { rowsAfterFirst, shownAfterFirst: await readShown(page) },
      prependDriftPx: prependDrift,
      restoreWrites: restoreWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
      layoutGrowth: {
        grew: growth.grown,
        anchorOffsetBefore: growthAnchor!.offset,
        anchorOffsetAfter: growthOffset,
        driftPx: growthDrift,
        appWrites: writesAfterGrowth - writesBeforeGrowth,
      },
      takeover: {
        input: takeoverInput,
        barVisible: barVisibleAtTakeover,
        anchorOffsetAtTakeover: takeoverAnchor?.offset ?? null,
        anchorOffsetAfterLanding: takeoverOffset,
        driftPx: takeoverDrift,
        appWritesAfterInput: staleWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
        rowsAfterSecond,
        olderRequests: olderPageRequests(finalLedger).map((request) => ({
          id: request.id,
          t: request.t,
          offset: request.offset,
          limit: request.limit,
          scrollTop: request.at.scrollTop,
          anchor: request.at.anchor,
        })),
        paneWrites: finalLedger.writes.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
        inputSequence: finalLedger.inputSequence,
        residual: null,
      },
    };
  });

  test('persistent failure: the cursor latches, passive top-edge scroll cannot retry it, and the explicit Retry is one bounded chain', async ({ page }) => {
    runLedger.stage = 'scenarios';
    await page.setViewportSize(VIEWPORT);
    await page.addInitScript(installAcceptanceLedger);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);

    const shownBefore = await readShown(page);
    const rowsBefore = await readRows(page);
    let attempts = 0;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      const isOlderPage = url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0;
      if (isOlderPage) {
        attempts += 1;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: 'acceptance: injected older-page failure' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: LOAD_EARLIER }).click();
    const bar = page.locator('[data-older-history]');
    await expect(bar, 'an exhausted 5xx must surface as an error').toHaveAttribute('data-older-history', 'error', {
      timeout: 15_000,
    });
    expect(attempts, 'a transient 5xx gets exactly one automatic retry (2 attempts)').toBe(2);
    const errorNotice = page.locator('[data-older-history-notice="error"]');
    await expect(errorNotice, 'the failure must be visible on the pane-level status').toBeVisible();
    await expect(errorNotice, 'the failure must name its source').toHaveAttribute(
      'data-older-history-notice-source',
      'older',
    );
    await expect(errorNotice.locator('button'), 'the unresolved failure must offer the manual Retry').toBeVisible();
    expect(await readShown(page), 'a failure must keep the last loaded count').toBe(shownBefore);
    expect(await readRows(page), 'a failure must not change the drawn rows').toBe(rowsBefore);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-failure-latched-1200x460.png`) });

    // Passive top-edge reports at the same cursor must not reopen it.
    await pointAtPane(page);
    await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement | null;
      if (pane) pane.scrollTop = 0;
    });
    const attemptsAtFailure = attempts;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.mouse.wheel(0, -360);
      await page.waitForTimeout(180);
    }
    await page.waitForTimeout(700);
    expect(attempts, 'a latched cursor must not be retried by passive top-edge scroll').toBe(attemptsAtFailure);
    await expect(errorNotice, 'the failure must survive ordinary scrolling').toBeVisible();

    // The explicit Retry opens exactly one new, successful chain.
    await page.unroute('**/api/providers/sessions/*/messages*');
    let retryAttempts = 0;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('limit') !== null && Number(url.searchParams.get('offset') ?? '0') > 0) {
        retryAttempts += 1;
      }
      await route.continue();
    });
    await errorNotice.locator('button').click();
    await expect(bar, 'a successful retry leaves the error state').not.toHaveAttribute('data-older-history', 'error', {
      timeout: 20_000,
    });
    await expect(page.locator('[data-older-history-notice="error"]'), 'the failure reading is replaced').toHaveCount(0);
    const rowsAfterRetry = await waitForRowGrowth(page, rowsBefore);
    expect(retryAttempts, 'the explicit Retry opens exactly one request chain (one landing attempt)').toBe(1);
    expect(rowsAfterRetry, 'the retry must actually load the older page').toBeGreaterThan(rowsBefore);
    expect(await page.locator('[data-older-history]').count(), 'exactly one older-history control after Retry').toBe(1);
    const finalLedger = await readLedger(page);
    expect(
      await page.evaluate(() => (document.querySelector('.chat-messages-pane') as HTMLElement).dataset.transcriptAnchorResidual ?? null),
      'a recovered read must leave no unresolved anchor residual',
    ).toBeNull();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-failure-retry-resolved-1200x460.png`) });

    runLedger.scenarios.persistentFailure = {
      shownBefore,
      rowsBefore,
      attemptsToExhaust: attempts,
      latchedAttemptsAtWheelStorm: attemptsAtFailure,
      errorStatus: {
        barState: 'error',
        noticeSource: 'older',
        retryVisible: true,
      },
      retryAttempts,
      rowsAfterRetry,
      requests: finalLedger.requests.map((request) => ({
        id: request.id,
        t: request.t,
        status: request.status,
        endedAt: request.endedAt,
        offset: request.offset,
        limit: request.limit,
      })),
    };
  });

  test('reload and workspace-tab reactivation keep a real reading position', async ({ page }) => {
    runLedger.stage = 'scenarios';
    await page.setViewportSize(VIEWPORT);
    await page.addInitScript(installAcceptanceLedger);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);

    // Move to a genuine mid-transcript reading position with trusted gestures.
    await pointAtPane(page);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.mouse.wheel(0, -520);
      await page.waitForTimeout(160);
    }
    await waitForSettledPane(page);
    const beforeReload = await readTopAnchor(page);
    expect(beforeReload, 'the reload arm needs a reading anchor on screen').not.toBeNull();
    const preReloadLedger = await readLedger(page);
    const preReload = await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
      return {
        url: window.location.pathname,
        scrollTop: Math.round(pane.scrollTop),
        visibleRows: (Array.from(pane.querySelectorAll('[data-message-timestamp]')) as HTMLElement[]).filter(
          (row) => !row.parentElement?.closest('[data-message-timestamp]'),
        ).length,
      };
    });

    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/session/${SESSION_ID}$`));
    await expect(page.locator(`${PANE} .chat-message`).first()).toBeVisible({ timeout: 30_000 });
    const reopened = await waitForSettledPane(page);
    const reloadLedger = await readLedger(page);
    const reloadAnchor = await readTopAnchor(page);
    const reloadReading = await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
      return {
        url: window.location.pathname,
        scrollTop: Math.round(pane.scrollTop),
        residual: pane.dataset.transcriptAnchorResidual ?? null,
        barCount: document.querySelectorAll('[data-older-history]').length,
        barState: document.querySelector('[data-older-history]')?.getAttribute('data-older-history') ?? null,
        loadingNotice: document.querySelector('[data-older-history-notice="loading"]') !== null,
      };
    });
    expect(reloadLedger.requests.length, 'a reload must read the first page again from the real server').toBeGreaterThan(0);
    expect(reloadReading.url, 'the reload must stay on the same session').toBe(`/session/${SESSION_ID}`);
    expect(reloadReading.barCount, 'the reopened transcript carries exactly one older-history control').toBe(1);
    expect(reloadReading.loadingNotice, 'no stale operation may still be drawn loading after the reopen settles').toBe(false);
    expect(reloadReading.residual, 'a reopen must not leave an unresolved anchor residual').toBeNull();
    expect(reopened.clientHeight, 'the reopened pane must have a real viewport').toBeGreaterThan(100);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-reload-reopened-1200x460.png`) });

    // The app's own reactivation lifecycle: leave the Chat view for the Shell
    // view (the transcript unmounts from layout but keeps its reading state) and
    // return. The captured semantic anchor must be re-resolved at the same
    // pane-relative coordinate.
    await pointAtPane(page);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await page.mouse.wheel(0, -520);
      await page.waitForTimeout(160);
    }
    await waitForSettledPane(page);
    const beforeSwitch = await readTopAnchor(page);
    expect(beforeSwitch, 'the reactivation arm needs a reading anchor on screen').not.toBeNull();
    const writesBeforeSwitch = (await readLedger(page)).writes.length;
    const shellTab = page.locator('[data-workspace-tab="shell"]');
    await expect(shellTab, 'the workspace must offer the Shell view').toBeVisible({ timeout: 10_000 });
    await shellTab.click();
    await expect(page.locator('[data-workspace-view="shell"]'), 'the Shell view must render').toBeVisible({
      timeout: 15_000,
    });
    await page.waitForTimeout(350);
    await page.locator('[data-workspace-tab="chat"]').click();
    await expect(page.locator(PANE), 'the Chat view must return').toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(700);
    await waitForSettledPane(page);
    const afterSwitchOffset = await readAnchorOffset(page, beforeSwitch!);
    const switchLedger = await readLedger(page);
    const switchWrites = writesSince(switchLedger, switchLedger.inputs[switchLedger.inputs.length - 1]?.t ?? 0);
    const reactivationDrift = afterSwitchOffset === null ? null : Math.abs(afterSwitchOffset - beforeSwitch!.offset);
    const switchReading = await page.evaluate(() => {
      const pane = document.querySelector('.chat-messages-pane') as HTMLElement;
      return {
        scrollTop: Math.round(pane.scrollTop),
        scrollHeight: Math.round(pane.scrollHeight),
        clientHeight: Math.round(pane.clientHeight),
        residual: pane.dataset.transcriptAnchorResidual ?? null,
      };
    });
    console.log(`reactivation reading ${JSON.stringify({
      beforeSwitch,
      afterSwitchOffset,
      reactivationDrift,
      switchReading,
      writes: switchWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
    })}`);
    runLedger.scenarios.reloadAndReactivation = {
      beforeReload: { anchor: beforeReload, ...preReload, requests: preReloadLedger.requests.length },
      afterReload: {
        anchor: reloadAnchor,
        ...reloadReading,
        requests: reloadLedger.requests.map((request) => ({
          id: request.id,
          t: request.t,
          status: request.status,
          offset: request.offset,
          limit: request.limit,
          around: request.around,
        })),
      },
      reactivation: {
        anchorBefore: beforeSwitch,
        anchorOffsetAfter: afterSwitchOffset,
        driftPx: reactivationDrift,
        switchReading,
        appWritesDuringSwitch: switchWrites.map((write) => ({ value: write.value, t: write.t, stack: write.stack })),
        writesBeforeSwitch,
      },
    };
    expect(afterSwitchOffset, 'the captured anchor must resolve after reactivation').not.toBeNull();
    expect(
      reactivationDrift,
      `reactivation must hold the reading coordinate (offset ${beforeSwitch!.offset} → ${afterSwitchOffset}, `
      + `scrollTop ${switchReading.scrollTop}, app writes ${JSON.stringify(
        switchWrites.map((write) => ({ value: write.value, stack: write.stack })),
      )})`,
    ).toBeLessThanOrEqual(DRIFT_PX);
    expect(
      switchReading.residual,
      'a reactivation must not leave an unresolved anchor residual',
    ).toBeNull();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-reactivation-restored-1200x460.png`) });
  });

  test('outline jump and rapid re-targeting: the latest target wins and window reads stay serialised', async ({ page }) => {
    runLedger.stage = 'scenarios';
    await page.setViewportSize(VIEWPORT);
    await page.addInitScript(installAcceptanceLedger);
    await ensureSignedIn(page);
    await openSeededSession(page);
    await waitForSettledPane(page);

    // The current tree's scroll surface. AC-218/AC-219's drawn scrubber was
    // retired with its mechanism; this reading is the acceptance's negative
    // control that no second scrub implementation was added.
    const scrollSurface = await page.evaluate(() => ({
      drawnThumb: document.querySelector('[data-scrollbar-thumb]') !== null,
      drawnTrack: document.querySelector('[data-scrollbar-track]') !== null,
      overflowY: getComputedStyle(document.querySelector('.chat-messages-pane') as HTMLElement).overflowY,
    }));
    expect(scrollSurface.drawnThumb, 'the retired drawn scrubber must not be reintroduced').toBe(false);
    expect(scrollSurface.drawnTrack, 'the retired drawn track must not be reintroduced').toBe(false);
    expect(['auto', 'scroll'], `the pane must use the native scroll surface (${scrollSurface.overflowY})`).toContain(
      scrollSurface.overflowY,
    );

    const outline = await page.evaluate(async (id) => {
      const response = await fetch(`/api/providers/sessions/${encodeURIComponent(id)}/outline`, {
        headers: { Authorization: `Bearer ${window.localStorage.getItem('auth-token') ?? ''}` },
      });
      return { status: response.status, body: await response.text() };
    }, SESSION_ID);
    expect(outline.status, `GET /outline did not answer: ${outline.body.slice(0, 300)}`).toBe(200);
    const turns = (JSON.parse(outline.body) as { data?: { turns?: { id: string; index: number }[] } }).data?.turns ?? [];
    expect(turns.length, 'the shared fixture must expose every user turn').toBeGreaterThan(100);
    const earlier = turns[Math.floor(turns.length * 0.3)]!;
    const later = turns[Math.floor(turns.length * 0.75)]!;

    // Hold each jump's window read, so the first jump is still in flight when the
    // second target is chosen.
    const JUMP_DELAY_MS = 1_500;
    await page.route('**/api/providers/sessions/*/messages*', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('around') !== null) {
        await new Promise((resolve) => { setTimeout(resolve, JUMP_DELAY_MS); });
      }
      await route.continue();
    });

    const handle = page.locator('[data-input-outline-handle]');
    await expect(handle, 'the input outline handle must be offered').toBeVisible({ timeout: 15_000 });
    await handle.click();
    const entry = (id: string) => page.locator(`[data-input-outline-entry="${id}"]`);
    await expect(entry(earlier.id), 'the outline must list the earlier target').toBeVisible({ timeout: 15_000 });
    await entry(earlier.id).click();
    await page.waitForTimeout(250);
    await handle.click();
    await expect(entry(later.id), 'the reopened outline must list the later target').toBeVisible({ timeout: 15_000 });
    await entry(later.id).click();

    // The second target must win, and its window must be the one held on screen.
    await expect(page.locator(`[data-message-anchor-id="${later.id}"]`), 'the latest target must land').toBeInViewport({
      timeout: 30_000,
    });
    const earlierVisible = await page
      .locator(`[data-message-anchor-id="${earlier.id}"]`)
      .evaluateAll((rows) => rows.some((row) => {
        const box = row.getBoundingClientRect();
        return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
      }))
      .catch(() => false);
    expect(earlierVisible, 'the superseded target must not be pulled back into the viewport').toBe(false);
    await page.waitForTimeout(900);
    await expect(
      page.locator(`[data-message-anchor-id="${later.id}"]`),
      'the latest target must stay placed after the superseded read settles',
    ).toBeInViewport();

    const jumpLedger = await readLedger(page);
    const aroundRequests = jumpLedger.requests.filter((request) => request.around !== null);
    expect(aroundRequests.length, 'the two targets must issue two window reads').toBeGreaterThanOrEqual(2);
    // Serialised: no second window read starts before the previous one ended.
    const jumps = aroundRequests.filter((request) => request.around === earlier.id || request.around === later.id);
    expect(jumps.length, 'both addressed targets must appear in the request log').toBeGreaterThanOrEqual(2);
    const ordered = [...jumps].sort((left, right) => left.t - right.t);
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1]!;
      const current = ordered[index]!;
      expect(previous.endedAt, 'each window read must have an end stamp').not.toBeNull();
      expect(
        current.t,
        `window reads must be serialised (request ${current.id} started at ${current.t}, previous ended at ${previous.endedAt})`,
      ).toBeGreaterThanOrEqual(previous.endedAt!);
    }
    const topAnchorAfterJumps = await readTopAnchor(page);
    expect(topAnchorAfterJumps, 'the landed window must expose a semantic reading anchor').not.toBeNull();
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${RUN_LABEL}-outline-jump-latest-1200x460.png`) });

    runLedger.scenarios.outlineJump = {
      scrollSurface,
      targets: { earlier, later },
      aroundRequests: aroundRequests.map((request) => ({
        id: request.id,
        t: request.t,
        endedAt: request.endedAt,
        around: request.around,
        status: request.status,
      })),
      serialised: true,
      topAnchorAfterJumps,
      requests: jumpLedger.requests.length,
    };
  });
});
