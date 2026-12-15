import { WsFrame } from '../types';
import { isSessionGoneError } from './api';
import { uploadReference } from './mediaSource';
import { resolveWsUrl } from './endpoints';
import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { pendingSendKey as checkpointKey } from './session';
const lifetime = 300_000;

type MessageHandler = (frame: WsFrame) => unknown;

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
  private requestReplayAcks = false;
  private statusOwner?: string;
  private statusReady = false;
  private pendingSends = new Map<string, {
    ref: {chat_id:string; temp_id:string; request_id:string};
    expires:number;
    timer?:ReturnType<typeof setTimeout>;
  }>();

  // Commit before socket handoff so a process exit cannot race an async write.
  // Keep only the newest references that fit a small native storage item.
  private checkpoint() {
    if (!this.statusOwner) return;
    try {
      const rows: unknown[] = [];
      let snapshot = '';
      for (const {ref, expires} of Array.from(this.pendingSends.values()).reverse()) {
        rows.unshift([ref.chat_id, ref.temp_id, ref.request_id, expires]);
        const value = JSON.stringify([this.url, this.statusOwner, this.deviceId, rows]);
        if (encodeURIComponent(value).replace(/%../g, '_').length > 1800) break;
        snapshot = value;
      }
      SecureStore.setItem(checkpointKey, snapshot);
    } catch {
      // In-memory reconciliation still works when native storage is unavailable.
    }
  }

  private restoreCheckpoint() {
    try {
      const raw = SecureStore.getItem(checkpointKey);
      if (!raw) return;
      const [url, owner, device, rows] = JSON.parse(raw);
      if (url !== this.url || owner !== this.statusOwner || device !== this.deviceId ||
          !Array.isArray(rows)) return;
      const now = Date.now();
      for (const row of rows.slice(-32)) {
        if (!Array.isArray(row)) continue;
        const [chat_id, temp_id, request_id, expires] = row;
        if (![chat_id, temp_id, request_id].every(x => typeof x === 'string' && x.length > 0) ||
            !Number.isSafeInteger(expires) || expires <= now || expires > now + lifetime) continue;
        this.pendingSends.set(temp_id, {ref: {chat_id, temp_id, request_id}, expires});
      }
    } catch {
      // A damaged checkpoint must never prevent authentication.
    } finally {
      this.checkpoint();
    }
  }

  private forgetSend(temp: string, save = true) {
    const item = this.pendingSends.get(temp);
    if (item?.timer) clearTimeout(item.timer);
    if (this.pendingSends.delete(temp) && save) this.checkpoint();
  }

  private clearPendingSends() {
    for (const temp of this.pendingSends.keys()) this.forgetSend(temp, false);
    this.checkpoint();
    this.statusOwner = undefined;
    this.statusReady = false;
  }

  // A lost acknowledgement is ambiguous. Only ask about the original
  // submission. Do not retain plaintext, seal again or repeat the send.
  private checkLater(temp:string, delay:number) {
    const item = this.pendingSends.get(temp);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    item.timer = setTimeout(() => {
      if (this.pendingSends.get(temp) !== item) return;
      if (Date.now() >= item.expires) return this.forgetSend(temp);
      this.checkLater(temp, item.expires - Date.now());
      if (this.statusReady && this.ws?.readyState === WebSocket.OPEN) {
        try {
          this.send('chat:send_status',item.ref);
        } catch {
          // A closing socket can reject the write. Recheck on reconnect.
        }
      }
    },delay);
  }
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
  connect(token: string, deviceId: string, e2eeDeviceId: number, replayAcks = false) {
    this.requestReplayAcks = replayAcks;
    this.clearPendingSends();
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
    this.statusReady = false;
    const current = this.ws = new WebSocket(this.url);
    let replayEnabled = false;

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
        ...(this.requestReplayAcks ? { replay_acks: true } : {}),
        // The Signal device id of this installation. Presence uses it to mark
        // the exact device as live, so a peer can choose a reachable target.
        e2ee_device_id: this.e2eeDeviceId ?? undefined,
      });
      this.onConnectCallbacks.forEach((cb) => cb());
    };

    this.ws.onmessage = (event) => {
      if (current !== this.ws) return;
      try {
        const frame: WsFrame = JSON.parse(event.data);

        // `auth:ack` is the server's proof that the handshake succeeded.
        // Only then is the connection really usable, and only then may the
        // backoff start over (the browser client does the same).
        if (frame.type === 'auth:ack') {
          this.reconnectAttempts = 0;
          const owner = frame.payload?.user?.id;
          replayEnabled = this.requestReplayAcks && !!owner && frame.payload?.replay_acks === true;
          const first = !this.statusOwner;
          if (owner !== this.statusOwner) this.clearPendingSends();
          this.statusOwner = owner;
          this.statusReady = !!owner && frame.payload?.send_status === true;
          if (this.statusReady) {
            if (first) this.restoreCheckpoint();
            let delay = 0;
            for (const temp of this.pendingSends.keys()) this.checkLater(temp,delay += 100);
          }
        } else if (frame.type === 'chat:message_ack') {
          const temp = frame.payload?.temp_id;
          if (this.pendingSends.get(temp)?.ref.chat_id === frame.payload?.chat_id) this.forgetSend(temp);
        }

        const handlers = this.handlers.get(frame.type) || [];
        const phase = frame.type === 'chat:new_message' ? 'message' :
          frame.type === 'chat:receipt_update' ? 'receipt' : undefined;
        const replay_id = frame.payload?.replay_id;
        const owner = this.statusOwner;
        const results = [...handlers].map(handler => handler(frame));
        // Only an explicit acceptance from the inbox can retire a queued
        // frame. Never carry a late confirmation onto another connection.
        void Promise.all(results).then(accepted => {
          if (phase && replayEnabled && typeof replay_id === 'string' && replay_id.startsWith('replay_') &&
              accepted.includes(true) && current === this.ws && current.readyState === WebSocket.OPEN &&
              owner === this.statusOwner) {
            this.send('chat:replay_ack', { replay_id, phase });
          }
        }).catch(() => console.warn('Socket event handling failed. Delivery remains unconfirmed.'));

        // Also notify wildcard handlers
        const wildcardHandlers = this.handlers.get('*') || [];
        wildcardHandlers.forEach((h) => h(frame));
      } catch (e) {
        console.warn('Failed to parse WS frame:', e);
      }
    };

    this.ws.onclose = (event) => {
      if (current !== this.ws) return;
      replayEnabled = false;
      this.statusReady = false;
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
    this.clearPendingSends();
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

  // Keep the draft until the gateway echoes the exact replacement.
  confirmEdit(edit: {message_id:string; chat_id:string; ciphertext_payload?:string; content_text?:string}): Promise<boolean> {
    if (!this.connected) return Promise.resolve(false);
    const request = randomUUID();
    return new Promise(resolve => {
      const finish = (accepted: boolean) => {
        clearTimeout(timeout);
        stopEdit();
        stopError();
        stopDisconnect();
        resolve(accepted);
      };
      const stopEdit = this.on('chat:message_edited', frame => {
        const message = (frame.payload as {message?: {id:string; chat_id:string; ciphertext_payload?:string; content_text?:string}})?.message;
        if (message?.id !== edit.message_id || message.chat_id !== edit.chat_id) return;
        if (edit.ciphertext_payload
            ? message.ciphertext_payload === edit.ciphertext_payload
            : !message.ciphertext_payload && message.content_text === edit.content_text) finish(true);
      });
      const stopError = this.on('error', frame => {
        if (frame.correlation_id === request) finish(false);
      });
      const stopDisconnect = this.onDisconnect(() => finish(false));
      const timeout = setTimeout(() => finish(false), 10000);
      try {
        if (!this.send('chat:edit_message',edit,request)) finish(false);
      } catch { finish(false); }
    });
  }

  send(type: string, payload: any = {}, correlation_id?: string): boolean {
    if (type === 'chat:send_message' && payload?.media_url) {
      try { payload = {...payload, media_url: uploadReference(payload.media_url)}; }
      catch { return false; }
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('WS not open, cannot send:', type);
      return false;
    }
    const ref = type === 'chat:send_message' && this.statusReady && payload?.temp_id && payload?.chat_id
      ? {temp_id:payload.temp_id,chat_id:payload.chat_id,request_id:randomUUID()} : undefined;
    const frame: WsFrame = {
      seq: ++this.seq,
      type,
      payload:ref ? {...payload,request_id:ref.request_id} : payload,
      correlation_id,
      timestamp: new Date().toISOString(),
    };
    const encoded = JSON.stringify(frame);
    if (ref) {
      this.forgetSend(ref.temp_id, false);
      if (this.pendingSends.size >= 32) this.forgetSend(this.pendingSends.keys().next().value!, false);
      this.pendingSends.set(ref.temp_id,{ref,expires:Date.now()+lifetime});
      this.checkpoint();
      this.checkLater(ref.temp_id,5000);
    }
    try {
      this.ws.send(encoded);
    } catch {
      if (ref) this.forgetSend(ref.temp_id);
      return false;
    }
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
          this.clearPendingSends();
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
