import { WSFrame } from '../types/index';
import { ApiService } from './api';
import { DeviceService } from './device';
import { E2EEService } from './e2ee';

type EventHandler<T = any> = (payload: T, frame: WSFrame<T>) => unknown;
type SendReference = {temp_id:string;chat_id:string;request_id:string;expires:number};

class RealtimeSocketClient {
  private owner?: string;
  private replayAcks = false;
  private sendStatus = false;
  private pendingSends = new Map<string, SendReference>();

  get sendOwner() {
    return this.isAuthenticated && this.socket?.readyState === WebSocket.OPEN ? this.owner : undefined;
  }

  private checkpoint() {
    try {
      sessionStorage.setItem('twine.pending.v1', JSON.stringify({
        owner:this.owner, refs:[...this.pendingSends.values()],
      }));
    } catch { /* Same-page recovery remains available. */ }
  }

  private checkLater(ref: SendReference, delay: number) {
    const connection = this.socket;
    setTimeout(() => {
      if (this.pendingSends.get(ref.temp_id) !== ref) return;
      if (ref.expires <= Date.now()) {
        this.pendingSends.delete(ref.temp_id);
        this.checkpoint();
      } else if (connection === this.socket && this.sendOwner && this.sendStatus) {
        const {temp_id,chat_id,request_id} = ref;
        this.send('chat:send_status',{temp_id,chat_id,request_id});
      }
    }, delay);
  }

  private recoverSends() {
    try {
      const saved = JSON.parse(sessionStorage.getItem('twine.pending.v1') || 'null');
      if (saved?.owner === this.owner && Array.isArray(saved.refs)) {
        for (const ref of saved.refs.slice(-32)) {
          if (ref?.expires > Date.now() && ref.expires <= Date.now()+300000 &&
              [ref.temp_id,ref.chat_id,ref.request_id].every(value=>typeof value==='string')) {
            this.pendingSends.set(ref.temp_id,ref);
          }
        }
      }
    } catch { /* Ignore invalid browser storage. */ }
    let delay = 0;
    for (const ref of this.pendingSends.values()) this.checkLater(ref,delay+=100);
    this.checkpoint();
  }
  private socket: WebSocket | null = null;
  private isConnected = false;
  private isAuthenticated = false;
  private reconnectTimer: any = null;
  private heartbeatInterval: any = null;
  private listeners = new Map<string, Set<EventHandler>>();
  private pendingQueue: WSFrame[] = [];
  private seq = 0;
  private reconnectAttempts = 0;
  private readonly MAX_QUEUE_SIZE = 50;
  /** Identity slot to publish before the socket becomes reachable. */
  private identityUserId: string | null = null;
  private identityDeviceId = 1;
  private identityPreparing = false;
  private isReady = false;

  /**
   * Connect, publishing this client's pre-key bundle first.
   *
   * A peer seals to whatever bundle the directory serves, so a client that is
   * already authenticated (and therefore already a delivery target) while its
   * bundle is still the previous session's will receive ciphertext sealed under
   * an identity key it no longer holds. Publishing ahead of the handshake closes
   * that window: `auth:ack` — the moment peers can address us — only arrives
   * after the directory holds the key this session will actually use.
   *
   * `deviceId` is the Signal device id of *this installation*. It is part of
   * the Signal address, so it has to be the id the server allocated for this
   * profile — every browser profile of an account is a separate device.
   */
  connect(userId?: string, deviceId?: number | null) {
    const token = ApiService.getToken();
    if (!token) {
      console.warn('Cannot connect WebSocket: No auth token');
      return;
    }

    if (userId) {
      this.identityUserId = userId;
      if (typeof deviceId === 'number') {
        this.identityDeviceId = deviceId;
      }
    }

    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (this.identityPreparing) return;

    const targetUserId = this.identityUserId;
    if (!targetUserId) {
      this.openSocket();
      return;
    }

    this.identityPreparing = true;
    this.setReady(false);

    // Resolve the device id of this installation before anything is
    // published: the id is part of the Signal address, so publishing under
    // the wrong one would write the key material into another installation's
    // slot.
    DeviceService.ensureDevice(targetUserId)
      .then((deviceId) => {
        this.identityDeviceId = deviceId;
        DeviceService.setCurrentDeviceId(deviceId);
      })
      .catch((err) => {
        console.warn('E2EE: could not resolve the device id', err);
      })
      .then(() => E2EEService.ensureIdentityPublished(targetUserId, this.identityDeviceId))
      .catch((err) => {
        // Never wedge reconnection on key publication: the auth:ack path retries.
        console.warn('E2EE: could not publish identity key before connecting', err);
      })
      .finally(() => {
        this.identityPreparing = false;
        this.openSocket();
      });
  }

  private openSocket() {
    const token = ApiService.getToken();
    if (!token) {
      console.warn('Cannot connect WebSocket: No auth token');
      return;
    }

    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Use VITE_WS_URL if set, otherwise fall back to same host
    const wsHost = import.meta.env.VITE_WS_URL || window.location.host;
    const wsUrl = `${protocol}//${wsHost}/ws`;

    try {
      const current = this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        if (current !== this.socket) return;
        this.isConnected = true;
        console.log('⚡ WebSocket Connected. Sending auth:handshake...');
        this.sendHandshake(token);
        this.startHeartbeat();
      };

      this.socket.onmessage = (event) => {
        if (current !== this.socket) return;
        try {
          const frame: WSFrame = JSON.parse(event.data);
          void this.handleFrame(frame).catch(() => console.warn('Socket event could not be processed'));
        } catch (err) {
          console.error('Failed to parse WS frame:', err);
        }
      };

      this.socket.onclose = async (event) => {
        if (current !== this.socket) return;
        this.isConnected = false;
        this.isAuthenticated = false;
        this.setReady(false);
        this.stopHeartbeat();

        // If closed due to unauthorized (4001), try silent token refresh
        if (event.code === 4001) {
          console.warn('WebSocket auth rejected (4001). Attempting session refresh...');
          const refreshed = await ApiService.refreshSession();
          if (refreshed) {
            console.log('Session refreshed. Reconnecting WebSocket with new token...');
            this.reconnectAttempts = 0;
            this.connect();
            return;
          }
          console.warn('Session refresh failed. Halting reconnect.');
          this.clearPendingQueue();
          return;
        }

        console.log(`WebSocket closed (code ${event.code}). Scheduling reconnect...`);
        this.scheduleReconnect();
      };

      this.socket.onerror = (err) => {
        console.error('WebSocket Error:', err);
      };
    } catch (err) {
      console.error('Failed to construct WebSocket:', err);
      this.scheduleReconnect();
    }
  }

  private sendHandshake(token: string) {
    this.send('auth:handshake', {
      token,
      device_id: `web_client_${navigator.userAgent.slice(0, 20)}`,
      device_type: 'web',
      encrypted_edits: true,
      replay_acks: true,
      // The Signal device id of this installation. The server uses it to
      // mark the device as live, so a peer can tell which of the recipient's
      // installations is actually reachable.
      e2ee_device_id: this.identityDeviceId,
    });
  }

  private async handleFrame(frame: WSFrame) {
    const connection = this.socket;
    const frameOwner = this.sendOwner;
    if (frame.type === 'auth:ack') {
      if (this.owner !== frame.payload?.user?.id) this.pendingSends.clear();
      this.owner = frame.payload?.user?.id;
      this.replayAcks = frame.payload?.replay_acks === true;
      this.sendStatus = frame.payload?.send_status === true;
      this.isAuthenticated = true;
      if (this.owner && this.sendStatus) this.recoverSends();
      this.reconnectAttempts = 0;
      console.log('✅ WebSocket Authenticated successfully:', frame.payload?.user?.display_name);
      
      // Publish identity key for E2EE. Normally `connect()` already did this
      // before the handshake; repeating it is idempotent and covers reconnects.
      try {
        const userId = frame.payload?.user?.id;
        if (userId) {
          await E2EEService.ensureIdentityPublished(userId, this.identityDeviceId);
          console.log('🔐 E2EE identity key published for user:', userId, 'device', this.identityDeviceId);
        }
      } catch (err) {
        console.warn('E2EE: could not publish identity key', err);
      } finally {
        if (connection !== this.socket || !this.isAuthenticated) return;
        this.setReady(true);
      }
      
      // Flush pending queue
      while (this.pendingQueue.length > 0) {
        const item = this.pendingQueue.shift();
        if (item) this.rawSend(item);
      }
    }

    if (frame.type === 'error' && frame.payload?.code === 'UNAUTHORIZED') {
      console.warn('WebSocket auth failed: unauthorized token. Attempting session refresh...');
      const refreshed = await ApiService.refreshSession();
      if (refreshed) {
        this.disconnect();
        this.connect();
        return;
      }
      this.disconnect();
      return;
    }

    if (frame.type === 'chat:message_ack') {
      const ref = this.pendingSends.get(frame.payload?.temp_id);
      if (ref && ref.chat_id === frame.payload.chat_id) {
        this.pendingSends.delete(ref.temp_id);
        this.checkpoint();
      }
    }
    const handlers = this.listeners.get(frame.type);
    if (handlers) {
      const results = await Promise.all([...handlers].map(handler => handler(frame.payload, frame)));
      const phase = frame.type === 'chat:new_message' ? 'message' :
        frame.type === 'chat:receipt_update' ? 'receipt' : undefined;
      const replay_id = frame.payload?.replay_id;
      if (phase && this.replayAcks && connection === this.socket && frameOwner && frameOwner === this.sendOwner &&
          typeof replay_id === 'string' && /^replay_[a-f0-9-]{36}$/.test(replay_id) && results.includes(true)) {
        this.send('chat:replay_ack',{replay_id,phase});
      }
    }
  }

  confirmEdit(edit: {message_id:string; chat_id:string; ciphertext_payload?:string; content_text?:string}): Promise<boolean> {
    const transport = this.socket;
    if (!this.sendOwner || !this.getIsConnected() || transport?.readyState !== WebSocket.OPEN) {
      return Promise.resolve(false);
    }
    const request = crypto.randomUUID();
    return new Promise(resolve => {
      const finish = (accepted: boolean) => {
        clearTimeout(timeout);
        transport.removeEventListener('close', disconnected);
        stopEdit();
        stopError();
        resolve(accepted);
      };
      const stopEdit = this.on('chat:message_edited', payload => {
        const message = payload?.message;
        if (message?.id !== edit.message_id || message.chat_id !== edit.chat_id) return;
        if (edit.ciphertext_payload
            ? message.ciphertext_payload === edit.ciphertext_payload
            : !message.ciphertext_payload && message.content_text === edit.content_text) finish(true);
      });
      const stopError = this.on('error', (_payload, frame) => {
        if (frame.correlation_id === request) finish(false);
      });
      const timeout = setTimeout(() => finish(false), 10000);
      // A replacement connection cannot confirm the outcome of this save.
      const disconnected = () => finish(false);
      transport.addEventListener('close', disconnected, {once:true});
      try {
        this.send('chat:edit_message',edit,request);
      } catch { finish(false); }
    });
  }

  send(type: string, payload: any, correlationId?: string) {
    this.seq++;
    const frame: WSFrame = {
      seq: this.seq,
      type,
      payload,
      correlation_id: correlationId,
      timestamp: Date.now(),
    };

    if (this.isConnected && (type === 'auth:handshake' || this.isAuthenticated)) {
      this.rawSend(frame);
    } else {
      if (this.pendingQueue.length >= this.MAX_QUEUE_SIZE) {
        this.pendingQueue.shift(); // Evict oldest frame
      }
      this.pendingQueue.push(frame);
    }
  }

  private rawSend(frame: WSFrame) {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      if (frame.type === 'chat:send_message' && this.sendStatus && this.sendOwner && frame.payload?.temp_id) {
        const {temp_id, chat_id} = frame.payload;
        const request_id = frame.payload.request_id || crypto.randomUUID();
        const ref = {temp_id,chat_id,request_id,expires:Date.now()+300000};
        this.pendingSends.set(temp_id,ref);
        while (this.pendingSends.size > 32) this.pendingSends.delete(this.pendingSends.keys().next().value!);
        this.checkpoint();
        this.checkLater(ref,5000);
        this.checkLater(ref,300000);
        frame = {...frame,payload:{...frame.payload,request_id}};
      }
      this.socket.send(JSON.stringify(frame));
    }
  }

  on<T = any>(type: string, handler: EventHandler<T>): () => void {
    let handlers = this.listeners.get(type);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(type, handlers);
    }
    handlers.add(handler);

    return () => {
      handlers?.delete(handler);
    };
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatInterval = setInterval(() => {
      if (this.isConnected && this.isAuthenticated) {
        this.send('presence:heartbeat', { status: 'online' });
      }
    }, 25000);
  }

  private stopHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectAttempts++;
    // Exponential backoff with jitter: 1s, 1.5s, 2.25s, ... capped at 30s
    const delay = Math.min(30000, 1000 * Math.pow(1.5, Math.min(this.reconnectAttempts, 8))) + Math.random() * 500;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  clearPendingQueue() {
    this.pendingQueue = [];
  }

  /**
   * Durable "safe to address me" flag for test harnesses and UI gating.
   *
   * `isAuthenticated` alone is not readiness: the server accepts frames before
   * the pre-key bundle lands in the directory. The data attribute survives
   * re-renders and can be polled without racing a CustomEvent.
   */
  private setReady(ready: boolean) {
    if (this.isReady === ready) {
      if (!ready) document.documentElement.dataset.wsReady = 'false';
      return;
    }
    this.isReady = ready;
    document.documentElement.dataset.wsReady = ready ? 'true' : 'false';
    window.dispatchEvent(new CustomEvent(ready ? 'ws:ready' : 'ws:not-ready'));
  }

  getIsReady(): boolean {
    return this.isReady;
  }

  disconnect() {
    this.pendingSends.clear();
    this.owner = undefined;
    this.replayAcks = this.sendStatus = false;
    this.checkpoint();
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearPendingQueue();
    this.setReady(false);
    if (this.socket) {
      // Avoid calling close handler reconnect logic
      const sock = this.socket;
      this.socket = null;
      sock.onclose = null;
      sock.onerror = null;
      sock.close();
    }
    this.isConnected = false;
    this.isAuthenticated = false;
    this.reconnectAttempts = 0;
  }

  getIsConnected(): boolean {
    return this.isConnected && this.isAuthenticated;
  }
}

export const wsClient = new RealtimeSocketClient();
