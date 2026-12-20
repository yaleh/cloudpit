/** The `ui.hello` identity announcement the page sends once per connection. */
import { readDeviceName } from '@/shared/settings/userSettings';
import type { UiHelloFrame } from '@/shared/types';
import { getDeviceId, getTabId } from '@/shared/utils/deviceIdentity';

/**
 * Announces this browser on the socket it just opened. Called from `onopen`
 * only, so it fires exactly once per connection — including every reconnect,
 * because the server's identity lives only as long as its connection does.
 */
export function sendUiHello(socket: WebSocket): void {
  if (socket.readyState !== WebSocket.OPEN) return;
  const frame: UiHelloFrame = {
    type: 'ui.hello',
    deviceId: getDeviceId(),
    tabId: getTabId(),
    deviceName: readDeviceName(),
  };
  socket.send(JSON.stringify(frame));
}
