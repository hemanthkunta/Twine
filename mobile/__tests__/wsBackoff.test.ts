/**
 * The reconnect backoff of the mobile WebSocket client.
 *
 * A phone loses its network all the time — in a lift, on a train, behind a
 * firewall. The client has to reconnect, and it has to do it *politely*:
 * every failed attempt lengthens the delay, so a server that is down is not
 * hammered with a reconnect per second.
 *
 * Two defects are pinned down here:
 *
 *  1. The backoff was reset in `onopen` — as soon as the TCP connection was
 *     accepted. The server can still refuse the handshake right afterwards
 *     (`4001 Unauthorized`), and a refused handshake then started over with
 *     the shortest delay, forever. The reset belongs on the server's
 *     `auth:ack`, the only proof that the connection is really usable
 *     (the browser client does the same).
 *
 *  2. A reconnect that was waiting for a fresh token could not be
 *     cancelled: the user signed out during the await, the reconnect woke
 *     up and opened a socket nobody owns — a live, authenticated socket
 *     that also made the app report "your session ended" right after a
 *     deliberate logout.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '../src/services/api';
import WebSocketService from '../src/services/ws';

/** The parts of a socket event the client looks at. */
interface SocketEvent {
  code?: number;
  reason?: string;
  message?: string;
}

/**
 * A WebSocket that the test drives by hand.
 *
 * The real socket opens, answers and closes on its own; here the test
 * decides when each of those happens, so a handshake refusal or a dead
 * network can be replayed exactly.
 */
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState: number = FakeWebSocket.CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  sent: string[] = [];
  closed = false;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }

  /* --- what the server does to the socket --- */

  serverOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }

  serverClose(code = 1006, reason = '') {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  serverError(detail: SocketEvent = {}) {
    this.onerror?.(detail);
  }

  serverMessage(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

const realWebSocket = (globalThis as any).WebSocket;

/** Everything the client logged while the test ran. */
const warnings: string[] = [];

/** The log of the client, as one text. */
function logged(): string {
  return warnings.join('\n');
}

describe('the reconnect backoff', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    warnings.length = 0;
    (globalThis as any).WebSocket = FakeWebSocket;
    jest.useFakeTimers();
    // No jitter: the delays are exactly 1.5 s, 2.25 s, 3.375 s, … — the
    // sequence the browser client uses (`1000 * 1.5^attempts`).
    jest.spyOn(Math, 'random').mockReturnValue(0);
    jest.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map((part) => String(part)).join(' '));
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    (globalThis as any).WebSocket = realWebSocket;
  });

  it('grows the delay while the server refuses the handshake (4001)', async () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);

    // The TCP connection is accepted, the handshake is refused.
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(4001, 'Unauthorized');

    // First retry: after 1.5 s.
    await jest.advanceTimersByTimeAsync(1499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // Second refusal: the delay grows to 2.25 s.
    const second = FakeWebSocket.instances[1];
    second.serverOpen();
    second.serverClose(4001, 'Unauthorized');
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // Third refusal: 3.375 s.
    const third = FakeWebSocket.instances[2];
    third.serverOpen();
    third.serverClose(4001, 'Unauthorized');
    await jest.advanceTimersByTimeAsync(3374);
    expect(FakeWebSocket.instances).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it('grows the delay when the connection itself fails (no socket at all)', async () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);

    // The network is gone: the socket never opens, it only errors and closes.
    const first = FakeWebSocket.instances[0];
    first.serverError({ message: 'Network request failed' });
    first.serverClose(1006, '');

    await jest.advanceTimersByTimeAsync(1499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // The second attempt fails as well — the delay has to grow.
    FakeWebSocket.instances[1].serverClose(1006, '');
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it('starts the delay over only after the server acknowledges the handshake', async () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);

    // Two failures without an acknowledgement: the delay grows 1.5 s → 2.25 s.
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');
    await jest.advanceTimersByTimeAsync(1500);

    const second = FakeWebSocket.instances[1];
    second.serverOpen();
    second.serverClose(1006, 'Network error');
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // Now the server acknowledges the handshake.
    const third = FakeWebSocket.instances[2];
    third.serverOpen();
    third.serverMessage({ seq: 1, type: 'auth:ack', payload: { user: { id: 'usr_1' } } });
    third.serverClose(1006, 'Network error');

    // The delay starts over: 1.5 s instead of 3.375 s.
    await jest.advanceTimersByTimeAsync(1499);
    expect(FakeWebSocket.instances).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it('logs the close code and the reason of a refused handshake', () => {
    const service = new WebSocketService('ws://test/ws');
    const disconnects: (string | undefined)[] = [];
    service.onDisconnect((reason) => disconnects.push(reason));

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(4001, 'Unauthorized');

    expect(logged()).toContain('4001');
    expect(logged()).toContain('Unauthorized');
    expect(disconnects.join(' ')).toContain('4001');
    // The token must never end up in the log.
    expect(logged()).not.toContain('token');
  });
  it('logs the code of an error event', () => {
    const service = new WebSocketService('ws://test/ws');
    service.connect('token', 'device-1', 1);
    FakeWebSocket.instances[0].serverError({ code: 4001, reason: 'Unauthorized' });

    expect(logged()).toContain('4001');
    expect(logged()).toContain('Unauthorized');
  });

  it('does not open a socket when the service is disconnected during the token renewal', async () => {
    const service = new WebSocketService('ws://test/ws');
    let release: (token: string) => void = () => {};
    service.setTokenProvider(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');

    // The reconnect starts and waits for a fresh token.
    await jest.advanceTimersByTimeAsync(1500);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // The user signs out while the token is being renewed.
    service.disconnect();
    release('a-fresh-token');
    await jest.advanceTimersByTimeAsync(0);

    // No socket may be opened after the logout.
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('does not report an expired session when the logout happened during the renewal', async () => {
    const service = new WebSocketService('ws://test/ws');
    let fail: (reason: Error) => void = () => {};
    service.setTokenProvider(
      () =>
        new Promise<string>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const expired: Error[] = [];
    service.onSessionExpired((reason) => expired.push(reason));

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');

    await jest.advanceTimersByTimeAsync(1500);

    // The user signs out, and the renewal then fails with a 401.
    service.disconnect();
    fail(new ApiError('Invalid or revoked refresh token', 401));
    await jest.advanceTimersByTimeAsync(0);

    expect(expired).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('keeps retrying when the network fails but the session is alive', async () => {
    const service = new WebSocketService('ws://test/ws');
    let renewals = 0;
    service.setTokenProvider(() => {
      renewals++;
      // The first renewal fails with a temporary problem, the second works.
      if (renewals === 1) return Promise.reject(new ApiError('Bad Gateway', 502));
      return Promise.resolve('a-fresh-token');
    });
    const expired: Error[] = [];
    service.onSessionExpired((reason) => expired.push(reason));

    service.connect('token', 'device-1', 1);
    const first = FakeWebSocket.instances[0];
    first.serverOpen();
    first.serverClose(1006, 'Network error');

    await jest.advanceTimersByTimeAsync(1500);

    // A temporary problem is not the end of the session — and the client
    // keeps trying (the next attempt is 2.25 s later).
    expect(expired).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2249);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});
