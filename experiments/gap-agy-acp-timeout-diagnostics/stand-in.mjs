#!/usr/bin/env node
/**
 * Minimal ACP stdio stand-in for the gap-agy-acp-timeout-diagnostics DoD probe.
 *
 * It speaks the real newline-delimited JSON-RPC dialect the production
 * `AgyAcpConnection` drives, but is deliberately predictable about the one verb
 * the DoD needs: `session/prompt` is never answered, so a watchdog that measures
 * silence (or total time) is what ends the turn.
 *
 *   · default            — stay silent after the prompt (idle window fires).
 *   · prompt text CHATTY — emit a `session/update` every 300ms forever, keeping
 *                          the idle window alive so only the ceiling can fire.
 *
 * Handshake/create verbs answer at once so the driver reaches the prompt.
 */
import readline from 'node:readline';

const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);

const reader = readline.createInterface({ input: process.stdin });
let streamer = null;

const stopStreaming = () => {
  if (streamer) {
    clearInterval(streamer);
    streamer = null;
  }
};

const update = () => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: {
    sessionId: 'standin-session-1',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '.' },
    },
  },
});

reader.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let frame;
  try {
    frame = JSON.parse(trimmed);
  } catch {
    return;
  }
  const method = typeof frame.method === 'string' ? frame.method : '';
  if (method === 'session/cancel') {
    stopStreaming();
    return;
  }
  if (frame.id === undefined || frame.id === null) return;

  if (method === 'initialize' || method === 'authenticate') {
    write({ jsonrpc: '2.0', id: frame.id, result: {} });
    return;
  }
  if (method === 'session/new' || method === 'session/load') {
    write({ jsonrpc: '2.0', id: frame.id, result: { sessionId: 'standin-session-1' } });
    return;
  }
  if (method === 'session/close') {
    write({ jsonrpc: '2.0', id: frame.id, result: {} });
    return;
  }
  if (method === 'session/prompt') {
    if (JSON.stringify(frame.params ?? {}).includes('CHATTY')) {
      stopStreaming();
      streamer = setInterval(() => write(update()), 300);
    }
    // Never answer: the watchdog under test is what ends the turn.
    return;
  }
  write({ jsonrpc: '2.0', id: frame.id, result: {} });
});

process.stdin.on('end', () => process.exit(0));
