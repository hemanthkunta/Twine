import { WsFrame } from '../types';

type MessageHandler = (frame: WsFrame) => void;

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

  constructor(url: string) {
    this.url = url;
  }

  connect(token: string, deviceId: string, e2eeDeviceId: number) {
    this.token = token;
    this.deviceId = deviceId;
    // A device id of 0 means "not resolved yet" (the registration failed).
    // The server rejects a non-positive id, so it is left out of the
    // handshake instead of being sent as 0.
    this.e2eeDeviceId = e2eeDeviceId > 0 ? e2eeDeviceId : null;
    this.reconnectAttempts = 0;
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

  private getJitteredDelay(): number {
    const baseAttempts = [1, 2, 4, 8];
    const cappedIndex = Math.min(this.reconnectAttempts, baseAttempts.length - 1);
    const baseDelay = baseAttempts[cappedIndex] ?? 30;
    const jitter = Math.random() * 0.5 * baseDelay; // ±50% jitter
    return Math.min(baseDelay + jitter, 30);
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAttempts++;
      if (this.token) {
        this.connect(
          this.token,
          this.deviceId ?? 'mobile',
          // 0 means "not resolved yet". The reconnect must not fall back to a
          // made-up id: the server registers presence for the id it is given,
          // so guessing would mark a *different* installation of this account
          // as the live one. `connect` turns 0 into "omit the field".
          this.e2eeDeviceId ?? 0,
        );
      } else {
        this.scheduleReconnect();
      }
    }, this.getJitteredDelay());
  }
}

export default WebSocketService;
