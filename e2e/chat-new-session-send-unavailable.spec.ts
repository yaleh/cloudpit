/**
 * A composer send that cannot reach the server — what it is allowed to leave behind.
 *
 * The defect (task `gap-composer-unavailable-send-ghost-session`). The first send of a brand-new
 * conversation allocates a session row through `POST /api/providers/sessions` and navigates to it
 * BEFORE the websocket frame is handed over. When the app's socket is known to be closed the send
 * path stopped short of `chat.send` — but only after the allocation, so the row stayed: a conversation
 * with no provider id, no transcript and a name taken from the message that never went out. The fix
 * declares the closed-socket branch before the allocation, and this file is the criterion that the
 * branch really is that early.
 *
 * What each arm reads, and why it is read from the server rather than the DOM.
 *
 *   (a) KNOWN PRE-SEND DISCONNECTION. The app's `/ws` is refused for the page's whole life, so
 *       `isConnected` is false before the submit. The assertion that matters is the one a client-only
 *       fix cannot fake: `POST /api/providers/sessions` was never made, and the session listing the
 *       server returns carries no conversation named after the draft. The composer still holds the
 *       draft, no `chat.send` frame was produced, and the URL is still the new-session entry.
 *
 *   (b) POSITIVE CONTROL. With the socket open, the same first send allocates exactly ONE session,
 *       hands over exactly ONE `chat.send`, and is answered by exactly ONE `chat.send.accepted` carrying
 *       the client's own `deliveryId` — and the created conversation is in the server's listing. Without
 *       this arm "no ghost row" would score the same for a composer that never sends at all.
 *
 *   (c) AMBIGUOUS ACK. Inside an open socket the `chat.send` frame is recorded and dropped, so the
 *       server may or may not have taken it and only the acceptance deadline expires. The client must
 *       stay conservative: the draft is kept, the session is NOT deleted, and the frame is NOT replayed
 *       on its own. The user's retry is the only thing that sends again, and it renders exactly ONE
 *       user row for the message.
 *
 * The one seam is the transport: `window.WebSocket` is wrapped before the app boots so this file can
 * read the frames the app produced and, in the ambiguity arm, withhold one. Nothing above the transport
 * is stubbed — the account is created through the wizard, the project is the run's own seeded workspace,
 * and every session reading below is a server response.
 */

import path from 'node:path';

import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

/** The project the run seeds for its composer specs; its basename is the sidebar row's name. */
const WORKSPACE = () => path.join(process.env.QUAY_E2E_DATA_DIR!, 'mobile-send-key-workspace');

/** The composer's textarea, the same slot the sibling composer specs address. */
const COMPOSER = '[data-slot="prompt-input-textarea"]';
/** A settled user turn — the row a retried message must appear as exactly once. */
const USER_TURN = '[data-message-style="user"]';

const AUTH_TOKEN_KEY = 'auth-token';
const USERNAME = 'e2euser';
const PASSWORD = 'e2epassword';

/** The two drafts. Unique per arm, so listing and transcript readings name their own message. */
const DRAFT_UNSENT = 'this draft must never become a conversation';
const DRAFT_CONNECTED = 'the connected first send allocates one conversation';
const DRAFT_AMBIGUOUS = 'the ambiguous send keeps its session and waits for my retry';

/** How long the client is given to answer before the first navigation is attempted. */
const CLIENT_READY_MS = 20_000;
/** How long a composer send is given to allocate its session row (the sibling specs' budget). */
const SESSION_READY_MS = 20_000;
/** The shipped acceptance deadline (5s) plus a margin, read from `sendDelivery.ts`. */
const ACCEPTANCE_DEADLINE_SETTLE_MS = 6_500;

type Probe = {
  sockets: WebSocket[];
  sent: string[];
  received: string[];
  /** While true, `chat.send` / `chat.edit-send` frames are recorded and NOT transmitted. */
  dropChatSend: boolean;
};

/**
 * Wraps `window.WebSocket` before the app boots: every frame the app produces and every frame it is
 * handed is recorded, and the ambiguity arm can withhold a send.
 *
 * `blockAppSocket` is the KNOWN-DISCONNECTION arm: the replacement socket never opens (it stays
 * `CONNECTING` for the page's whole life), so `isConnected` is false from the first render and stays
 * false. A refused real connection would be the other way to get there, but its failure is
 * asynchronous — the page-side socket reads `OPEN` in the window before the close lands, and the
 * app's 3 s reconnect re-opens that window — so a submit could race it. A transport that cannot open
 * has no such window, which is what "known before the send" has to mean for this reading.
 *
 * The open arm is a subclass, so every static the app reads (`WebSocket.OPEN`) still resolves:
 * `sendMessage` refuses to transmit unless `readyState` compares equal to exactly that constant.
 */
const installSocketProbe = ({ blockAppSocket = false }: { blockAppSocket?: boolean } = {}) => {
  const page = window as unknown as { __socketProbe: Probe };
  page.__socketProbe = { sockets: [], sent: [], received: [], dropChatSend: false };
  const probe = page.__socketProbe;

  if (blockAppSocket) {
    class BlockedSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;
      /** Never advances: the connection cannot be established at all. */
      readyState = 0;
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;

      constructor(_url: string | URL, _protocols?: string | string[]) {
        probe.sockets.push(this as unknown as WebSocket);
      }

      addEventListener(): void {}
      removeEventListener(): void {}
      dispatchEvent(): boolean { return true; }
      send(data: unknown): void { probe.sent.push(String(data)); }
      close(): void { this.readyState = 3; }
    }
    window.WebSocket = BlockedSocket as unknown as typeof WebSocket;
    return;
  }

  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      probe.sockets.push(this as WebSocket);
      this.addEventListener('message', (event) => {
        if (typeof event.data === 'string') probe.received.push(event.data);
      });
    }

    send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      if (typeof data === 'string') {
        probe.sent.push(data);
        if (probe.dropChatSend && /"chat\.(send|edit-send)"/.test(data)) {
          return;
        }
      }
      super.send(data as never);
    }
  } as unknown as typeof WebSocket;
};

/** The client's own base URL, as this run published it. */
const clientBaseURL = (): string => {
  const port = process.env.QUAY_E2E_CLIENT_PORT;
  if (!port) {
    throw new Error('QUAY_E2E_CLIENT_PORT is unset — playwright.config.ts must publish the run\'s client port');
  }
  return `http://127.0.0.1:${port}`;
};

/**
 * Polls the client's root until it answers, so a dependency re-optimisation window is waited out here
 * rather than landed on as a Chromium error page. Same helper as the sibling resident specs.
 */
const waitForClient = async (budgetMs = CLIENT_READY_MS): Promise<void> => {
  const url = `${clientBaseURL()}/`;
  const deadline = Date.now() + budgetMs;
  let lastFailure = 'no attempt completed';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
      lastFailure = `HTTP ${response.status}`;
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the client at ${url} never answered within ${budgetMs}ms (last: ${lastFailure})`);
};

/** Signs in, creating the account on the first run of the fixture database. */
const ensureSignedIn = async (page: Page) => {
  const createAccount = page.getByRole('button', { name: 'Create Account' });
  const settings = page.getByRole('button', { name: 'Settings' }).first();
  const arrived = createAccount.or(settings).or(page.locator('#username')).first();

  await waitForClient();

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.goto('/').catch(() => undefined);
    if (page.url().startsWith('chrome-error://')) {
      lastError = new Error(`the navigation landed on ${page.url()} — the client did not answer it`);
      await page.waitForTimeout(500);
      continue;
    }
    try {
      await expect(arrived).toBeVisible({ timeout: 15_000 });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(1_000);
    }
  }
  if (lastError !== null) {
    const body = await page.locator('body').innerText().catch(() => '<unreadable>');
    throw new Error(
      `the app never reached a sign-in, onboarding or signed-in screen at ${page.url()}: `
        + `${body.replace(/\s+/g, ' ').trim().slice(0, 400) || '<empty body>'}`,
    );
  }

  if (await createAccount.count()) {
    await page.locator('#username').fill(USERNAME);
    await page.locator('input[type=password]').nth(0).fill(PASSWORD);
    await page.locator('input[type=password]').nth(1).fill(PASSWORD);
    await createAccount.click();
    await page.getByPlaceholder('John Doe').fill('E2E User');
    await page.getByPlaceholder('john@example.com').fill('e2e@example.com');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('button', { name: 'Complete Setup' }).click();
    await expect(settings).toBeVisible({ timeout: 15_000 });
  } else if (await page.locator('#username').count()) {
    await page.locator('#username').fill(USERNAME);
    await page.locator('input[type=password]').first().fill(PASSWORD);
    await page.locator('form button[type=submit]').click();
    await expect(settings).toBeVisible({ timeout: 15_000 });
  }
};

/** The signed-in token, read off the page the app stored it on. */
const readAuthToken = async (page: Page): Promise<string> => {
  const token = (await page.evaluate((key) => window.localStorage.getItem(key), AUTH_TOKEN_KEY)) ?? '';
  if (!token) throw new Error('onboarding completed but no auth token was stored — the reads below cannot authenticate');
  return token;
};

/** The seeded workspace's sidebar row, whichever of the sidebar's two designs is on screen. */
const projectRow = (page: Page) => {
  const name = path.basename(WORKSPACE());
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByRole('heading', { name })
    .or(page.getByRole('button', { name: new RegExp(`^${escaped}`) }))
    .first();
};

/**
 * Opens the composer bound to the seeded project through the app's own "New Session" entry point.
 *
 * Same loop as the sibling composer specs: the project row is a toggle, so a click landing mid-render
 * can leave it collapsed and the entry point unrendered.
 */
const openComposer = async (page: Page) => {
  const textarea = page.locator(COMPOSER);
  const row = projectRow(page);
  const newSession = page.getByRole('button', { name: 'New Session' }).first();

  await expect(row).toBeVisible({ timeout: CLIENT_READY_MS }).catch(() => undefined);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await textarea.isVisible().catch(() => false)) return;

    if (!(await page.getByRole('button', { name: 'Close sidebar' }).isVisible().catch(() => false))) {
      const menu = page.getByRole('button', { name: 'Open menu' });
      if (await menu.isVisible().catch(() => false)) {
        await menu.click().catch(() => undefined);
        await page.waitForTimeout(400);
      }
    }

    if (!(await newSession.isVisible().catch(() => false))) {
      await row.click().catch(() => undefined);
      await page.waitForTimeout(500);
    }
    if (await newSession.isVisible().catch(() => false)) {
      await newSession.click().catch(() => undefined);
      await page.waitForTimeout(500);
    }
  }
  await expect(textarea).toBeVisible({ timeout: 15_000 });
};

/** Every frame the app has handed to its socket so far, parsed. */
const readSentFrames = (page: Page): Promise<Array<Record<string, unknown>>> =>
  page.evaluate(() =>
    (window as unknown as { __socketProbe: Probe }).__socketProbe.sent.map(
      (raw) => JSON.parse(raw) as Record<string, unknown>,
    ),
  );

/** Every frame the app has been handed so far, parsed. */
const readReceivedFrames = (page: Page): Promise<Array<Record<string, unknown>>> =>
  page.evaluate(() =>
    (window as unknown as { __socketProbe: Probe }).__socketProbe.received.map(
      (raw) => JSON.parse(raw) as Record<string, unknown>,
    ),
  );

/** Withholds (or releases) the app's next `chat.send` frames. */
const setDropChatSend = (page: Page, drop: boolean): Promise<void> =>
  page.evaluate((value) => {
    (window as unknown as { __socketProbe: Probe }).__socketProbe.dropChatSend = value;
  }, drop);

/** True while the app's own socket is open — the reading the composer's `isConnected` comes from. */
const socketOpen = (page: Page): Promise<boolean> =>
  page.evaluate(() =>
    (window as unknown as { __socketProbe: Probe }).__socketProbe.sockets
      .some((socket) => socket.readyState === 1),
  );

/** One conversation as `GET /api/providers/sessions/recent` projects it. */
type Conversation = { sessionId: string; sessionTitle: string | null; provider: string };

/** The server's own session listing — the "ghost row" reading, not the sidebar's DOM. */
const readRecentConversations = async (request: APIRequestContext, token: string): Promise<Conversation[]> => {
  const response = await request.get('/api/providers/sessions/recent?limit=100', {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `GET /api/providers/sessions/recent answered ${response.status()}`).toBe(true);
  const body = (await response.json()) as { data?: { conversations?: Conversation[] } };
  return body.data?.conversations ?? [];
};

/** The creation requests the page has made so far, in order. */
const watchSessionCreations = (page: Page): string[] => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    if (new URL(request.url()).pathname === '/api/providers/sessions') posts.push(request.url());
  });
  return posts;
};

test.describe.configure({ mode: 'serial' });

test('a known pre-send disconnection allocates no conversation and leaves the draft in the composer', async ({ page, request }) => {
  // The app's transport cannot open for this page's whole life: `isConnected` is false from the first
  // render, which is the "known pre-send disconnection" the branch is for. Every connection attempt is
  // refused at the transport seam rather than at the network, so no reconnect can re-open it mid-reading.
  await page.addInitScript(installSocketProbe, { blockAppSocket: true });

  const posts = watchSessionCreations(page);

  await ensureSignedIn(page);
  const token = await readAuthToken(page);
  await openComposer(page);

  expect(
    await socketOpen(page),
    'the arm is about a KNOWN disconnection; if the app socket is open the reading below would be about something else',
  ).toBe(false);

  const textarea = page.locator(COMPOSER);
  const draftMarker = 'never-become-a-conversation';
  await textarea.fill(`${DRAFT_UNSENT} (${draftMarker})`);
  const draft = await textarea.inputValue();

  await textarea.press('Enter');
  // Any allocation the send path made would have left the page by now; this is the settle window, not
  // a wait for something that should happen.
  await page.waitForTimeout(1_500);

  expect(posts, 'a send that cannot leave the browser must not POST a conversation allocation').toEqual([]);
  expect(
    new URL(page.url()).pathname,
    'the composer must not navigate to a conversation it never started',
  ).toBe('/');

  const sentFrames = await readSentFrames(page);
  expect(
    sentFrames.filter((frame) => frame.type === 'chat.send' || frame.type === 'chat.edit-send'),
    'nothing may be handed to a socket that is not open',
  ).toEqual([]);

  const conversations = await readRecentConversations(request, token);
  expect(
    conversations.filter((conversation) => (conversation.sessionTitle ?? '').includes(draftMarker)),
    'the definitely-unsent attempt must leave no ordinary unbound conversation carrying its text',
  ).toEqual([]);

  expect(await textarea.inputValue(), 'the draft is exactly what the user typed').toBe(draft);
  console.log(`[e2e] unavailable.allocations=${posts.length} unavailable.conversations=${conversations.length} draftKept=true`);
});

test('a connected first send allocates exactly one conversation and one correlated acceptance; an unanswered send is retried without duplicating its row', async ({ page, request }) => {
  await page.addInitScript(installSocketProbe);

  const posts = watchSessionCreations(page);

  await ensureSignedIn(page);
  const token = await readAuthToken(page);
  await openComposer(page);

  expect(await socketOpen(page), 'the positive control needs the app socket open').toBe(true);
  const textarea = page.locator(COMPOSER);

  // ── (b) The positive control: one allocation, one frame, one correlated acceptance ─────────────
  const connectedMarker = 'connected-first-send-marker';
  await textarea.fill(`${DRAFT_CONNECTED} (${connectedMarker})`);
  await textarea.press('Enter');

  await expect
    .poll(() => new URL(page.url()).pathname, {
      timeout: SESSION_READY_MS,
      message: 'the connected send must reach /session/<id>',
    })
    .toMatch(/^\/session\/[^/]+$/);
  const connectedSessionId = new URL(page.url()).pathname.split('/').pop() as string;

  const sentAfterConnected = await readSentFrames(page);
  const connectedSends = sentAfterConnected.filter((frame) => frame.type === 'chat.send');
  expect(connectedSends, 'the connected first send must hand over exactly one chat.send').toHaveLength(1);
  const deliveryId = connectedSends[0].deliveryId;
  expect(typeof deliveryId, 'chat.send must carry a client deliveryId').toBe('string');

  await expect
    .poll(async () => (await readReceivedFrames(page))
      .filter((frame) => frame.kind === 'chat.send.accepted' && frame.deliveryId === deliveryId).length, {
      timeout: SESSION_READY_MS,
      message: 'exactly one chat.send.accepted must carry this send\'s deliveryId',
    })
    .toBe(1);
  expect(posts, 'the first connected send allocates exactly one session').toHaveLength(1);

  await expect
    .poll(async () => (await readRecentConversations(request, token))
      .filter((conversation) => conversation.sessionId === connectedSessionId).length, {
      timeout: SESSION_READY_MS,
      message: 'the created conversation must remain visible in the server\'s session listing',
    })
    .toBe(1);

  await expect(
    page.locator(USER_TURN).filter({ hasText: connectedMarker }),
    'the connected first send renders exactly one user row',
  ).toHaveCount(1);
  console.log(`[e2e] connected.allocations=${posts.length} connected.deliveryId=${String(deliveryId)}`);

  // ── (c) Ambiguous ack: the frame is withheld, the deadline expires, nothing is replayed ────────
  //
  // The session is allocated over REST and opened directly, so this arm is about a send whose row
  // ALREADY exists: the interesting reading is that an expired acceptance deadline neither deletes
  // the conversation nor retransmits the frame. (In a brand-new conversation the navigation onto the
  // freshly allocated scope would move the composer away from the draft, which is a different reading
  // — about the allocation — and is what arm (b) above measures.)
  const ambiguousMarker = 'ambiguous-ack-marker';
  const created = await request.post('/api/providers/sessions', {
    headers: { authorization: `Bearer ${token}` },
    data: { provider: 'claude', projectPath: WORKSPACE(), initialMessage: `${DRAFT_AMBIGUOUS} (${ambiguousMarker})` },
  });
  expect(created.ok(), `POST /api/providers/sessions answered ${created.status()}`).toBe(true);
  const ambiguousSessionId = ((await created.json()) as { data?: { sessionId?: string } }).data?.sessionId;
  expect(typeof ambiguousSessionId, 'the ambiguity arm needs a session row to send into').toBe('string');

  await page.goto(`/session/${ambiguousSessionId!}`);
  await expect(textarea).toBeVisible({ timeout: CLIENT_READY_MS });
  const postsBeforeAmbiguous = posts.length;
  await textarea.fill(`${DRAFT_AMBIGUOUS} (${ambiguousMarker})`);
  await setDropChatSend(page, true);
  await textarea.press('Enter');

  // The server never answers this frame; the acceptance deadline is the only thing that ends it.
  await page.waitForTimeout(ACCEPTANCE_DEADLINE_SETTLE_MS);

  const ambiguousSends = (await readSentFrames(page)).filter((frame) => frame.type === 'chat.send'
    && typeof frame.deliveryId === 'string'
    && frame.content === `${DRAFT_AMBIGUOUS} (${ambiguousMarker})`);
  expect(
    ambiguousSends,
    'an expired acceptance deadline must NOT replay the frame on its own — only the user may send again',
  ).toHaveLength(1);
  expect(posts, 'the ambiguity arm allocates nothing: the session already exists').toHaveLength(postsBeforeAmbiguous);
  expect(
    (await readRecentConversations(request, token)).some(
      (conversation) => conversation.sessionId === ambiguousSessionId,
    ),
    'the client must not delete a session the server may have accepted',
  ).toBe(true);
  expect(await textarea.inputValue(), 'the draft is kept while the send is ambiguous').toBe(
    `${DRAFT_AMBIGUOUS} (${ambiguousMarker})`,
  );

  // ── The user's retry: one more frame, one row ─────────────────────────────────────────────────
  await setDropChatSend(page, false);
  await textarea.press('Enter');
  const retriedSends = (await readSentFrames(page)).filter(
    (frame) => frame.type === 'chat.send' && frame.content === `${DRAFT_AMBIGUOUS} (${ambiguousMarker})`,
  );
  expect(retriedSends, 'the user\'s retry hands over exactly one more frame').toHaveLength(2);
  const retryDeliveryId = retriedSends[1].deliveryId;
  await expect
    .poll(async () => (await readReceivedFrames(page)).filter(
      (frame) => frame.kind === 'chat.send.accepted' && frame.deliveryId === retryDeliveryId,
    ).length, {
      timeout: SESSION_READY_MS,
      message: 'the user\'s retry must be accepted by the server',
    })
    .toBe(1);
  await expect(
    page.locator(USER_TURN).filter({ hasText: ambiguousMarker }),
    'a retry of a previously undelivered row still renders exactly one user row',
  ).toHaveCount(1);
  // Give the persisted turn time to arrive; a duplicate local row would show up as a second one.
  await page.waitForTimeout(1_500);
  await expect(
    page.locator(USER_TURN).filter({ hasText: ambiguousMarker }),
    'the persisted turn may not add a second row beside the retried one',
  ).toHaveCount(1);
  console.log(`[e2e] ambiguous.allocations=${posts.length} ambiguous.sessionKept=true retry.rows=1`);
});
