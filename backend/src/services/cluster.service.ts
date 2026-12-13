import { EventEmitter } from 'node:events';
import { Redis, type RedisOptions } from 'ioredis';

export interface ClusterEvent<P = unknown> {
  channel: string;
  senderNodeId: string;
  type: string;
  payload: P;
  timestamp: number;
}

type EventListener<P = unknown> = (event: ClusterEvent<P>) => void;

/**
 * PubSubClusterBroker
 * 
 * Enables multi-node horizontal scaling for WebSocket gateways and real-time event distribution.
 * In a multi-replica deployment (Kubernetes / ECS / Nomad), nodes publish events across the cluster
 * so any user connected to Pod A receives messages sent from Pod B.
 * 
 * Supports both high-speed local In-Memory clustering and Redis Pub/Sub cluster adapters.
 */
export class PubSubClusterBroker {
  private static instance: PubSubClusterBroker;
  private nodeId: string;
  private emitter: EventEmitter;
  private subscriptions: Map<string, Set<EventListener>>;
  private publisher?: Redis;
  private subscriber?: Redis;
  private topic = '';

  async connect(options: RedisOptions, namespace: string): Promise<void> {
    if (this.publisher) throw Error('Cluster broker already connected');
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(namespace)) throw Error('Invalid cluster namespace');
    this.topic = 'twine:gateway:' + namespace;
    const publisher = new Redis({ ...options, lazyConnect: true, enableOfflineQueue: false });
    const subscriber = publisher.duplicate();
    this.publisher = publisher;
    this.subscriber = subscriber;
    for (const peer of [publisher, subscriber]) {
      peer.on('error', () => console.warn('Gateway Redis connection unavailable'));
    }
    subscriber.on('message', (topic, body) => {
      if (topic !== this.topic) return;
      try {
        const event: ClusterEvent = JSON.parse(body);
        if (event.senderNodeId !== this.nodeId && event.channel === 'delivery') {
          this.emitter.emit('delivery', event);
        }
      } catch { console.warn('Unable to deliver cluster frame'); }
    });
    try {
      await Promise.all([publisher.connect(), subscriber.connect()]);
      await subscriber.subscribe(this.topic);
    } catch (error) {
      this.disconnect();
      throw error;
    }
  }

  disconnect(): void {
    this.subscriber?.disconnect();
    this.publisher?.disconnect();
    this.subscriber = this.publisher = undefined;
  }

  constructor() {
    this.nodeId = `node_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(1000);
    this.subscriptions = new Map();
  }

  static getInstance(): PubSubClusterBroker {
    if (!PubSubClusterBroker.instance) {
      PubSubClusterBroker.instance = new PubSubClusterBroker();
    }
    return PubSubClusterBroker.instance;
  }

  getNodeId(): string {
    return this.nodeId;
  }

  /**
   * Publish an event to the distributed cluster channel
   */
  publish(channel: string, type: string, payload: unknown): void {
    const event: ClusterEvent<unknown> = {
      channel,
      senderNodeId: this.nodeId,
      type,
      payload,
      timestamp: Date.now(),
    };

    // 1. In-process dispatch
    this.emitter.emit(channel, event);

    if (this.publisher && channel === 'delivery') {
      this.publisher.publish(this.topic, JSON.stringify(event))
        .catch(() => console.warn('Gateway publish failed. Local delivery continues.'));
    }
  }

  /**
   * Subscribe to a cluster channel
   */
  subscribe<P = unknown>(channel: string, listener: EventListener<P>): () => void {
    if (!this.subscriptions.has(channel)) {
      this.subscriptions.set(channel, new Set());
    }
    this.subscriptions.get(channel)!.add(listener as EventListener);
    this.emitter.on(channel, listener as EventListener);

    return () => {
      this.unsubscribe(channel, listener as EventListener);
    };
  }

  /**
   * Unsubscribe from a cluster channel
   */
  unsubscribe(channel: string, listener: EventListener): void {
    const set = this.subscriptions.get(channel);
    if (set) {
      set.delete(listener);
      if (set.size === 0) {
        this.subscriptions.delete(channel);
      }
    }
    this.emitter.removeListener(channel, listener);
  }

  /**
   * Publish to specific user across any cluster node
   */
  publishToUser<P = unknown>(userId: string, type: string, payload: P): void {
    this.publish(`user:${userId}`, type, payload);
  }

  /**
   * Publish to specific chat channel across any cluster node
   */
  publishToChat<P = unknown>(chatId: string, type: string, payload: P): void {
    this.publish(`chat:${chatId}`, type, payload);
  }
}

export const clusterBroker = PubSubClusterBroker.getInstance();
