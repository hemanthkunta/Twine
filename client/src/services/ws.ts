import { WSFrame } from '../types/index';
import { ApiService } from './api';
import { DeviceService } from './device';
import { E2EEService } from './e2ee';

type EventHandler<T = any> = (payload: T, frame: WSFrame<T>) => void;

class RealtimeSocketClient {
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
      this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        this.isConnected = true;
        console.log('⚡ WebSocket Connected. Sending auth:handshake...');
        this.sendHandshake(token);
        this.startHeartbeat();
      };

      this.socket.onmessage = (event) => {
        try {
          const frame: WSFrame = JSON.parse(event.data);
          this.handleFrame(frame);
        } catch (err) {
          console.error('Failed to parse WS frame:', err);
        }
      };

      this.socket.onclose = async (event) => {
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
      // The Signal device id of this installation. The server uses it to
      // mark the device as live, so a peer can tell which of the recipient's
      // installations is actually reachable.
      e2ee_device_id: this.identityDeviceId,
    });
  }

  private async handleFrame(frame: WSFrame) {
    if (frame.type === 'auth:ack') {
      this.isAuthenticated = true;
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

    const handlers = this.listeners.get(frame.type);
    if (handlers) {
      for (const handler of handlers) {
        handler(frame.payload, frame);
      }
    }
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
