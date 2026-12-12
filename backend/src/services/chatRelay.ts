import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { config } from '../config/index.js';
import type { WSFrame } from '../types/protocol.js';

const events = new Set([
    'chat:new_message', 'chat:message_edited', 'chat:message_deleted',
    'chat:messages_deleted', 'chat:reaction_updated', 'chat:receipt_update',
]);
type Delivery = (users: string[], frame: WSFrame) => void;

// Redis Pub/Sub ignores database numbers. Every deployment must choose a
// distinct namespace, even when its ordinary Redis keys use separate DBs.
export class ChatRelay {
    private readonly origin = randomUUID();
    private readonly publisher: Redis;
    private readonly subscriber: Redis;
    private readonly channel: string;
    private subscribed = false;

    constructor(namespace: string, deliver: Delivery) {
        this.channel = 'twine:' + namespace + ':chat:v1';
        const options = {
            host: config.redisHost, port: config.redisPort, password: config.redisPassword,
            enableOfflineQueue: false, autoResubscribe: false, maxRetriesPerRequest: 1,
            connectTimeout: 3000,
        };
        this.publisher = new Redis(options);
        this.subscriber = new Redis(options);
        for (const connection of [this.publisher, this.subscriber]) {
            connection.on('error', error => console.warn('[chat relay]', error.message));
        }
        this.subscriber.on('close', () => { this.subscribed = false; });
        this.subscriber.on('ready', () => {
            this.subscriber.subscribe(this.channel).then(() => {
                this.subscribed = true;
            }).catch(() => this.subscriber.disconnect(true));
        });
        this.subscriber.on('message', (channel, data) => {
            try {
                const { origin, users, frame } = JSON.parse(data);
                if (channel !== this.channel || origin === this.origin || !events.has(frame?.type)) return;
                if (!Array.isArray(users) || !users.every(id => typeof id === 'string')) return;
                deliver(users, frame);
            } catch (error) {
                console.error('[chat relay] delivery failed', error);
            }
        });
    }

    get ready() {
        return this.subscribed && this.subscriber.status === 'ready' && this.publisher.status === 'ready';
    }

    publish(users: string[], frame: WSFrame) {
        if (!events.has(frame.type) || !users.length) return;
        const data = JSON.stringify({ origin: this.origin, users, frame });
        void this.publisher.publish(this.channel, data).catch(error =>
            console.error('[chat relay] publish failed', error.message)
        );
    }

    close() {
        this.subscriber.disconnect();
        this.publisher.disconnect();
    }
}
