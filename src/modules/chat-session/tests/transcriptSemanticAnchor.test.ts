import { beforeEach, describe, expect, it } from 'vitest';

import { captureScrollRestoreState } from '@/modules/chat-session/scroll/transcriptScrollGeometry';

function mountedTranscriptRow(options: { id: string; timestamp: string; paneTop: number; wrapperTop: number; messageTop: number }) {
  const pane = document.createElement('div');
  pane.getBoundingClientRect = () => ({
    top: options.paneTop,
    bottom: options.paneTop + 500,
    height: 500,
  }) as DOMRect;
  Object.defineProperty(pane, 'scrollHeight', { value: 2400, configurable: true });
  Object.defineProperty(pane, 'clientHeight', { value: 500, configurable: true });
  Object.defineProperty(pane, 'scrollTop', { value: 600, configurable: true, writable: true });

  const wrapper = document.createElement('div');
  wrapper.dataset.messageAnchorId = options.id;
  wrapper.dataset.transcriptViewportId = options.id;
  wrapper.dataset.messageTimestamp = options.timestamp;
  wrapper.getBoundingClientRect = () => ({
    top: options.wrapperTop,
    bottom: options.wrapperTop + 160,
    height: 160,
  }) as DOMRect;
  const message = document.createElement('div');
  message.className = 'chat-message';
  message.getBoundingClientRect = () => ({
    top: options.messageTop,
    bottom: options.messageTop + 80,
    height: 80,
  }) as DOMRect;
  wrapper.append(message);
  pane.append(wrapper);
  return { pane, wrapper, message };
}

describe('semantic transcript anchor capture', () => {
  beforeEach(() => document.body.replaceChildren());

  it('captures the permanent semantic wrapper and its coordinate, not the nested content node', () => {
    const { pane, wrapper, message } = mountedTranscriptRow({
      id: 'row:42:message:0',
      timestamp: '2026-10-01T12:00:00.000Z',
      paneTop: 100,
      wrapperTop: 108,
      messageTop: 120,
    });

    const captured = captureScrollRestoreState(pane);

    // The wrapper survives LazyMessageRow content unmount/remount and is the
    // semantic geometry reference. Capturing the nested .chat-message gives a
    // different offset and later timestamp lookup can resolve a different node.
    expect(captured.semanticAnchor).toEqual({
      kind: 'message',
      identity: 'row:42:message:0',
      offset: 8,
    });
    expect(captured.capturedInputSequence).toBe(0);
    expect(message.parentElement).toBe(wrapper);
  });
});
