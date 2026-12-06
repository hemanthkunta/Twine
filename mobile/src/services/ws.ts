import { WsFrame } from '../types';
import { isSessionGoneError } from './api';
import { resolveWsUrl } from './endpoints';

type MessageHandler = (frame: WsFrame) => void;

/**
 * Hands out an access token that is valid right now.
 *
 * The access token is short-lived, so a reconnect needs a fresh one: the
 * server closes the handshake of a client whose token has expired
 * (`4001 Unauthorized`), and reconnecting with the same dead token would be
 * refused over and over again.
 */
type TokenProvider = () => Promise<string>;

/**
 * Describe a socket event for the log.
 *
 * A close event carries the code and the reason (`4001 Unauthorized` is
 * the server's refusal of the handshake); an error event carries a message
 * on some runtimes and the same code/reason on others. Whatever is there is
 * printed — the token and the URL are never part of it.
 */
function describeSocketEvent(event: unknown): string {
  if (!event || typeof event !== 'object') return 'unknown error';
  const { code, reason, message } = event as {
    code?: number;
    reason?: string;
    message?: string;
  };
  const parts: string[] = [];
  if (typeof code === 'number') parts.push(`code=${code}`);
  if (reason) parts.push(`reason=${reason}`);
  if (message) parts.push(`message=${message}`);
  return parts.length > 0 ? parts.join(' ') : 'unknown error';
}

class WebSocketService {
  private ws: WebSocket | null = null;
  private url: string;
  private token: string | null = null;
  private deviceId: string | null = null;
  private e2eeDeviceId: number | null = null;
  private handlers: Map<string, Set<MessageHandler>> = new Map();
  private seq: number = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts: number = 0;
  /**
   * Counts the "connection epochs" of this service.
   *
   * A reconnect has to ask the session for a fresh token first, and that
   * await takes time. If the user signs out in the meantime, the reconnect
   * must not wake up later and open a socket nobody owns — a live,
   * authenticated socket that no one can close.
   *
   * `disconnect()` starts a new epoch. A reconnect remembers the epoch it
   * was started in and gives up when the epoch has moved on.
   */
  private generation: number = 0;
  private isConnected: boolean = false;
  private onConnectCallbacks: (() => void)[] = [];
  private onDisconnectCallbacks: ((error?: string) => void)[] = [];
  private onSessionExpiredCallbacks: ((reason: Error) => void)[] = [];
  private tokenProvider: TokenProvider | null = null;

  /**
   * @param url The socket URL. It defaults to the shared endpoint
   *   resolution, so the socket and the REST API cannot end up on
   *   different hosts (on a phone, `localhost` is the phone itself) and an
   *   explicitly configured `EXPO_PUBLIC_WS_URL` always wins.
   */
  constructor(url: string = resolveWsUrl()) {
    this.url = url;
  }

  /** Provide the function that hands out a valid access token. */
  setTokenProvider(provider: TokenProvider | null) {
    this.tokenProvider = provider;
  }

  /**
   * Register a callback for "the session is gone and cannot be renewed".
   *
   * The socket stops reconnecting in that case: retrying with a dead session
   * would only hammer the server. The app sends the user back to the sign-in
   * screen instead.
   */
  onSessionExpired(cb: (reason: Error) => void) {
    this.onSessionExpiredCallbacks.push(cb);
    return () => {
      this.onSessionExpiredCallbacks = this.onSessionExpiredCallbacks.filter(
        (c) => c !== cb,
      );
    };
  }

  /**
   * Open a socket from scratch.
   *
   * This is the *manual* way in (a sign-in, a resume): the backoff starts
   * over and anything the service had scheduled on its own is dropped —
   * otherwise a pending automatic reconnect would open a second socket
   * next to this one.
   */
  connect(token: string, deviceId: string, e2eeDeviceId: number) {
    this.generation++;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    this.open(token, deviceId, e2eeDeviceId);
  }

  private open(token: string, deviceId: string, e2eeDeviceId: number) {
    this.token = token;
    this.deviceId = deviceId;
    // A device id of 0 means "not resolved yet" (the registration failed).
    // The server rejects a non-positive id, so it is left out of the
    // handshake instead of being sent as 0.
    this.e2eeDeviceId = e2eeDeviceId > 0 ? e2eeDeviceId : null;
    this.ws = new WebSocket(this.url);

    this.ws.onopen = () => {
      this.isConnected = true;
      // The backoff is *not* reset here. An open socket only means that the
      // TCP connection was accepted — the server can still refuse the
      // handshake right afterwards (`4001 Unauthorized`), and a refused
      // handshake must keep the delay growing instead of hammering the
      // server with the shortest delay forever.
      // Send auth handshake (backend expects auth:handshake)
      this.send('auth:handshake', {
        token,
        device_id: this.deviceId ?? undefined,
        device_type: 'mobile',
        // The Signal device id of this installation. Presence uses it to mark
        // the exact device as live, so a peer can choose a reachable target.
        e2ee_device_id: this.e2eeDeviceId ?? undefined,
      });
      this.onConnectCallbacks.forEach((cb) => cb());
    };

    this.ws.onmessage = (event) => {
      try {
        const frame: WsFrame = JSON.parse(event.data);

        // `auth:ack` is the server's proof that the handshake succeeded.
        // Only then is the connection really usable, and only then may the
        // backoff start over (the browser client does the same).
        if (frame.type === 'auth:ack') {
          this.reconnectAttempts = 0;
        }

        const handlers = this.handlers.get(frame.type) || [];
        handlers.forEach((h) => h(frame));

        // Also notify wildcard handlers
        const wildcardHandlers = this.handlers.get('*') || [];
        wildcardHandlers.forEach((h) => h(frame));
      } catch (e) {
        console.warn('Failed to parse WS frame:', e);
      }
    };

    this.ws.onclose = (event) => {
      this.isConnected = false;
      // The close code is the diagnosis: `4001 Unauthorized` means the
      // server refused the handshake (an expired or revoked token), any
      // other code is a network problem. Without it a refused handshake is
      // indistinguishable from a flaky network.
      const detail = describeSocketEvent(event);
      console.warn(`[WS] closed: ${detail}`);
      this.onDisconnectCallbacks.forEach((cb) => cb(`closed: ${detail}`));
      this.scheduleReconnect();
    };

    this.ws.onerror = (event) => {
      // The error event carries the close code and the reason on some
      // runtimes and only a message on others — print whatever is there so
      // a refused handshake (`4001`) is visible in the log.
      const detail = describeSocketEvent(event);
      console.warn(`[WS] error${detail ? `: ${detail}` : ''}`);
      this.onDisconnectCallbacks.forEach((cb) => cb('error'));
    };
  }

  /**
   * Close the socket and stop reconnecting.
   *
   * This is also what a sign-out does, so it has to invalidate everything
   * that is still running:
   *
   *  - the pending reconnect timer is cleared,
   *  - the *generation* is bumped, so a reconnect that is already waiting
   *    for a token gives up instead of opening a socket after the logout
   *    (which would be a live, authenticated socket nobody owns),
   *  - the token is dropped, so no later reconnect can reuse it.
   */
  disconnect() {
    this.generation++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.onclose = null; // prevent reconnect
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.token = null;
  }

  /**
   * Hand a frame to the socket.
   *
   * The answer says whether the frame actually left the device: `false`
   * means the socket was not open and the frame went nowhere.
   *
   * The caller has to know. A frame that was dropped on the floor is a
   * message that was never sent, and a bubble that spins for ever in front
   * of such a message is a lie: the phone used to `console.warn` and carry
   * on, so a send during a socket outage vanished without a word.
   */
  send(type: string, payload: any = {}, correlation_id?: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('WS not open, cannot send:', type);
      return false;
    }
    const frame: WsFrame = {
      seq: ++this.seq,
      type,
      payload,
      correlation_id,
      timestamp: new Date().toISOString(),
    };
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  on(type: string, handler: MessageHandler) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(handler);
    return () => this.handlers.get(type)?.delete(handler);
  }

  onConnect(cb: () => void) {
    this.onConnectCallbacks.push(cb);
    return () => {
      this.onConnectCallbacks = this.onConnectCallbacks.filter((c) => c !== cb);
    };
  }

  onDisconnect(cb: (error?: string) => void) {
    this.onDisconnectCallbacks.push(cb);
    return () => {
      this.onDisconnectCallbacks = this.onDisconnectCallbacks.filter((c) => c !== cb);
    };
  }

  get connected(): boolean {
    return this.isConnected;
  }

  /**
   * The delay before the next reconnect attempt, in milliseconds.
   *
   * Browser parity: `1000 * 1.5^attempts`, capped at 30 s, plus a jitter of
   * up to half a second. The two clients have to behave the same way — a
   * phone and a laptop on the same flaky network should not hammer the
   * server on different schedules.
   *
   * The delays are **seconds**: returning a raw number would reconnect every
   * 1–30 *milliseconds*, which hammers the server when the connection keeps
   * failing.
   */
  private getReconnectDelay(): number {
    const exponent = Math.min(this.reconnectAttempts, 8);
    return (
      Math.min(30000, 1000 * Math.pow(1.5, exponent)) + Math.random() * 500
    );
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    // The counter is raised **before** the delay is computed, so the first
    // retry waits 1.5 s — the same sequence the browser client uses.
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnect();
    }, this.getReconnectDelay());
  }

  /**
   * Reconnect with a token that is valid right now.
   *
   * A token that has expired is renewed first — otherwise the server closes
   * the handshake with `4001 Unauthorized` and every retry repeats it. If the
   * session cannot be renewed at all (it was revoked, or the refresh token
   * is gone), the client stops retrying and tells the app.
   *
   * The renewal is asynchronous, and the user can sign out while it is
   * running. The generation captured here tells this reconnect whether it
   * is still wanted: if the service was disconnected in the meantime, the
   * reconnect gives up — it neither opens a socket nor reports an expired
   * session (a deliberate logout must not look like a broken session).
   */
  private async reconnect() {
    const generation = this.generation;
    let token = this.token;

    if (this.tokenProvider) {
      try {
        const fresh = await this.tokenProvider();
        // The user may have disconnected while the token was renewed.
        if (generation !== this.generation) return;
        if (fresh) token = fresh;
      } catch (err) {
        // Same here: a logout during the renewal must not be reported as
        // an expired session.
        if (generation !== this.generation) return;
        const reason = err instanceof Error ? err : new Error(String(err));
        if (isSessionGoneError(reason)) {
          console.warn(
            '[WS] reconnect aborted — the session could not be renewed:',
            reason.message,
          );
          this.onSessionExpiredCallbacks.forEach((cb) => cb(reason));
          return;
        }
        // The credentials are fine, the network is not: keep retrying. The
        // user is still signed in, and the socket has to come back when the
        // phone finds the network again.
        console.warn('[WS] reconnect postponed:', reason.message);
        this.scheduleReconnect();
        return;
      }
    }

    if (generation !== this.generation) return;
    if (!token) return;

    // `open` (not `connect`): the backoff counter must survive a failed
    // attempt, otherwise every retry uses the shortest delay again.
    this.open(token, this.deviceId ?? 'mobile', this.e2eeDeviceId ?? 0);
  }
}

export default WebSocketService;
