import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { WebSocket } from 'ws';

import { attachActivityHeartbeat } from '@/modules/websocket/services/activity-heartbeat.service.js';
import { activityStore } from '@/modules/websocket/services/activity-protocol.service.js';
import { attachActivityFeed } from '@/modules/websocket/services/dispatch/chat-websocket.service.js';
import { onSocketTeardown } from '@/modules/websocket/services/socket-teardown.service.js';
import { attachWebSocketHeartbeat } from '@/modules/websocket/services/transport/websocket-server.service.js';

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    pingCount: number;
    terminateCount: number;
    ping: () => void;
    terminate: () => void;
  };
  socket.readyState = WebSocket.OPEN;
  socket.pingCount = 0;
  socket.terminateCount = 0;
  socket.ping = () => {
    socket.pingCount += 1;
  };
  socket.terminate = () => {
    socket.terminateCount += 1;
  };
  return socket;
}

/**
 * A stand-in socket for the teardown-registry legs: an EventEmitter is enough
 * for `on`/`off`/`listenerCount`/`emit`, and `send` records any frame the
 * heartbeat or feed path writes so a stopped subscription can be shown silent.
 */
function createTeardownSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: string[];
    send: (raw: string) => void;
  };
  socket.readyState = WebSocket.OPEN;
  socket.frames = [];
  socket.send = (raw: string) => {
    socket.frames.push(raw);
  };
  return socket;
}

function createScheduler() {
  let callback: (() => void) | null = null;
  let wasCleared = false;

  return {
    setInterval(nextCallback: () => void) {
      callback = nextCallback;
      return 1 as unknown as NodeJS.Timeout;
    },
    clearInterval() {
      wasCleared = true;
    },
    tick() {
      callback?.();
    },
    cleared() {
      return wasCleared;
    },
  };
}

test('heartbeat terminates an open socket that does not answer its ping', () => {
  const socket = createFakeSocket();
  const scheduler = createScheduler();
  attachWebSocketHeartbeat(socket as never, 30_000, scheduler);

  scheduler.tick();
  assert.equal(socket.pingCount, 1);
  assert.equal(socket.terminateCount, 0);

  scheduler.tick();
  assert.equal(socket.terminateCount, 1);
  assert.equal(scheduler.cleared(), true);
});

test('heartbeat keeps responsive sockets open and stops after close', () => {
  const socket = createFakeSocket();
  const scheduler = createScheduler();
  attachWebSocketHeartbeat(socket as never, 30_000, scheduler);

  scheduler.tick();
  socket.emit('pong');
  scheduler.tick();

  assert.equal(socket.pingCount, 2);
  assert.equal(socket.terminateCount, 0);

  socket.emit('close');
  assert.equal(scheduler.cleared(), true);
});

test('one socket keeps one close/error pair for any number of teardown stops', () => {
  const socket = createTeardownSocket();
  const calls: number[] = [];
  for (let index = 0; index < 12; index += 1) {
    onSocketTeardown(socket as never, () => {
      calls.push(index);
    });
  }

  const closeListeners = socket.listenerCount('close');
  const errorListeners = socket.listenerCount('error');
  console.log(
    `socket-teardown: registrations=12 closeListeners=${closeListeners} errorListeners=${errorListeners}`,
  );
  assert.ok(closeListeners <= 2, `12 teardown registrations left ${closeListeners} close listeners (must be <= 2)`);
  assert.ok(errorListeners <= 2, `12 teardown registrations left ${errorListeners} error listeners (must be <= 2)`);

  // The `error` event drains the same pair: it must not be only `close` that
  // reaches the stops.
  socket.emit('error');
  console.log(`socket-teardown: afterError stopsExecuted=${calls.length} closeListeners=${socket.listenerCount('close')} errorListeners=${socket.listenerCount('error')}`);
  assert.deepEqual(calls, Array.from({ length: 12 }, (_, index) => index));
  assert.equal(socket.listenerCount('close'), 0);
  assert.equal(socket.listenerCount('error'), 0);

  // Exactly once: a later `close` cannot re-run the stops.
  socket.emit('close');
  assert.equal(calls.length, 12);
});

test('deregistering one teardown stop leaves every other stop attached', () => {
  const socket = createTeardownSocket();
  const calls: string[] = [];
  const detachers: Array<() => void> = [];
  for (let index = 0; index < 12; index += 1) {
    detachers.push(onSocketTeardown(socket as never, () => {
      calls.push(`stop-${index}`);
    }));
  }

  detachers[5]?.();
  assert.equal(socket.listenerCount('close'), 1);
  socket.emit('close');
  console.log(`socket-teardown: deregistered=stop-5 stopsExecuted=${calls.length} stops=${calls.join(',')}`);
  assert.equal(calls.length, 11);
  assert.ok(!calls.includes('stop-5'), 'the deregistered stop must not run on close');

  // The last deregistration is what removes the pair.
  for (const [index, detach] of detachers.entries()) {
    if (index !== 5) {
      detach();
    }
  }
  assert.equal(socket.listenerCount('close'), 0);
  assert.equal(socket.listenerCount('error'), 0);
});

test('12 heartbeat subscriptions on one socket share one pair and every timer stops on close', () => {
  const socket = createTeardownSocket();
  const liveTimers = new Set<ReturnType<typeof setInterval>>();
  const clearedTimers: Array<ReturnType<typeof setInterval>> = [];
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  globalThis.setInterval = ((handler: () => void) => {
    const timer = { unref: () => undefined, handler } as unknown as ReturnType<typeof setInterval>;
    liveTimers.add(timer);
    return timer;
  }) as typeof setInterval;
  globalThis.clearInterval = ((timer: ReturnType<typeof setInterval>) => {
    clearedTimers.push(timer);
    liveTimers.delete(timer);
  }) as typeof clearInterval;

  try {
    for (let index = 0; index < 12; index += 1) {
      attachActivityHeartbeat(socket as never, `session-${index}`, () => false);
    }

    const closeListeners = socket.listenerCount('close');
    const errorListeners = socket.listenerCount('error');
    console.log(
      `socket-teardown: heartbeats=12 closeListeners=${closeListeners} errorListeners=${errorListeners} liveTimers=${liveTimers.size}`,
    );
    assert.ok(closeListeners <= 2, `12 heartbeats left ${closeListeners} close listeners (must be <= 2)`);
    assert.ok(errorListeners <= 2, `12 heartbeats left ${errorListeners} error listeners (must be <= 2)`);
    assert.equal(liveTimers.size, 12);

    socket.emit('close');
    console.log(
      `socket-teardown: heartbeatsAfterClose clearedTimers=${clearedTimers.length} liveTimers=${liveTimers.size} closeListeners=${socket.listenerCount('close')} errorListeners=${socket.listenerCount('error')}`,
    );
    assert.equal(clearedTimers.length, 12);
    assert.equal(liveTimers.size, 0);
    assert.equal(socket.listenerCount('close'), 0);
    assert.equal(socket.listenerCount('error'), 0);
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
});

test('12 activity feeds on one socket share one pair and every subscription is released on close', () => {
  const socket = createTeardownSocket();
  const originalSubscribe = activityStore.subscribe;
  const activeSubscriptions = new Set<object>();
  let releasedSubscriptions = 0;
  activityStore.subscribe = () => {
    const token = {};
    activeSubscriptions.add(token);
    return () => {
      if (activeSubscriptions.delete(token)) {
        releasedSubscriptions += 1;
      }
    };
  };

  try {
    for (let index = 0; index < 12; index += 1) {
      attachActivityFeed(socket as never, `feed-session-${index}`);
    }

    const closeListeners = socket.listenerCount('close');
    const errorListeners = socket.listenerCount('error');
    console.log(
      `socket-teardown: feeds=12 closeListeners=${closeListeners} errorListeners=${errorListeners} activeSubscriptions=${activeSubscriptions.size}`,
    );
    assert.ok(closeListeners <= 2, `12 feeds left ${closeListeners} close listeners (must be <= 2)`);
    assert.ok(errorListeners <= 2, `12 feeds left ${errorListeners} error listeners (must be <= 2)`);
    assert.equal(activeSubscriptions.size, 12);

    socket.emit('close');
    console.log(
      `socket-teardown: feedsAfterClose releasedSubscriptions=${releasedSubscriptions} activeSubscriptions=${activeSubscriptions.size} closeListeners=${socket.listenerCount('close')} errorListeners=${socket.listenerCount('error')}`,
    );
    assert.equal(releasedSubscriptions, 12);
    assert.equal(activeSubscriptions.size, 0);
    assert.equal(socket.listenerCount('close'), 0);
    assert.equal(socket.listenerCount('error'), 0);
  } finally {
    activityStore.subscribe = originalSubscribe;
  }
});
