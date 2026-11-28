import { WsFrame } from '../types';
import { isSessionGoneError } from './api';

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

const WS_BASE = process.env.EXPO_PUBLIC_WS_URL || 'ws://localhost:4000/ws';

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
  private isConnected: boolean = false;
  private onConnectCallbacks: (() => void)[] = [];
  private onDisconnectCallbacks: ((error?: string) => void)[] = [];
  private onSessionExpiredCallbacks: ((reason: Error) => void)[] = [];
  private tokenProvider: TokenProvider | null = null;

  constructor(url: string) {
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

  connect(token: string, deviceId: string, e2eeDeviceId: number) {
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
      this.reconnectAttempts = 0;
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
      this.onDisconnectCallbacks.forEach((cb) => cb('closed: ' + event.code));
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      console.warn('WebSocket error');
      this.onDisconnectCallbacks.forEach((cb) => cb('error'));
    };
  }

  disconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.onclose = null; // prevent reconnect
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
  }

  send(type: string, payload: any = {}, correlation_id?: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('WS not open, cannot send:', type);
      return;
    }
    const frame: WsFrame = {
      seq: ++this.seq,
      type,
      payload,
      correlation_id,
      timestamp: new Date().toISOString(),
    };
    this.ws.send(JSON.stringify(frame));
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
   * The base delays are seconds — the browser client uses the same shape
   * (`1000 * 1.5^attempts`, capped at 30 s). Returning the raw number would
   * reconnect every 1–30 *milliseconds*, which hammers the server when the
   * connection keeps failing.
   */
  private getJitteredDelay(): number {
    const baseAttempts = [1, 2, 4, 8];
    const cappedIndex = Math.min(this.reconnectAttempts, baseAttempts.length - 1);
    const baseDelay = baseAttempts[cappedIndex] ?? 30;
    const jitter = Math.random() * 0.5 * baseDelay; // ±50% jitter
    return Math.min(baseDelay + jitter, 30) * 1000;
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAttempts++;
      void this.reconnect();
    }, this.getJitteredDelay());
  }

  /**
   * Reconnect with a token that is valid right now.
   *
   * A token that has expired is renewed first — otherwise the server closes
   * the handshake with `4001 Unauthorized` and every retry repeats it. If the
   * session cannot be renewed at all (it was revoked, or the refresh token
   * is gone), the client stops retrying and tells the app.
   */
  private async reconnect() {
    let token = this.token;

    if (this.tokenProvider) {
      try {
        const fresh = await this.tokenProvider();
        if (fresh) token = fresh;
      } catch (err) {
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

    if (!token) return;

    // `open` (not `connect`): the backoff counter must survive a failed
    // attempt, otherwise every retry uses the shortest delay again.
    this.open(token, this.deviceId ?? 'mobile', this.e2eeDeviceId ?? 0);
  }
}

export default WebSocketService;
