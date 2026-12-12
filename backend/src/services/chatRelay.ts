import { RelayJournal } from './relayJournal.js';
import { PeerPresence } from './peerPresence.js';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { config } from '../config/index.js';
import type { WSFrame } from '../types/protocol.js';

const events = new Set([
    'chat:user_typing', 'chat:new_message', 'chat:message_edited', 'chat:message_deleted',
    'chat:messages_deleted', 'chat:reaction_updated', 'chat:receipt_update',
]);
const signals = new Set([
    'webrtc:incoming_call', 'webrtc:call_accepted', 'webrtc:ice_candidate',
    'webrtc:call_ended', 'webrtc:renegotiate',
]);
type Delivery = (users: string[], frame: WSFrame) => boolean;

// Redis Pub/Sub ignores database numbers. Every deployment must choose a
// distinct namespace, even when its ordinary Redis keys use separate DBs.
export class ChatRelay {
    private readonly origin = randomUUID();
    private readonly publisher: Redis;
    private readonly subscriber: Redis;
    private readonly channel: string;
    private subscribed = false;
    readonly journal: RelayJournal;
    private publishFailures = 0;
    private deliveryFailures = 0;

    metrics() {
        return [
            '# TYPE aerogram_relay_ready gauge',
            'aerogram_relay_ready ' + Number(this.ready),
            '# TYPE aerogram_relay_publish_errors_total counter',
            'aerogram_relay_publish_errors_total ' + this.publishFailures,
            '# TYPE aerogram_relay_delivery_errors_total counter',
            'aerogram_relay_delivery_errors_total ' + this.deliveryFailures,
            '',
        ].join('\n') + this.journal.metrics();
    }

    readonly peers: PeerPresence;
    private readonly heartbeat: NodeJS.Timeout;
    private readonly pending = new Map<string, NodeJS.Timeout>();

    constructor(namespace: string, deliver: Delivery, localUsers: () => string[],
                notify: (id: string, online: boolean) => void) {
        this.peers = new PeerPresence(notify);
        this.journal = new RelayJournal(namespace, this.origin, () => this.ready, deliver);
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
        const announce = (join = false) => {
            if (this.ready) this.send({ kind: 'snapshot', users: localUsers(), join });
        };
        this.heartbeat = setInterval(() => {
            this.peers.expire();
            announce();
        }, 10000);
        this.heartbeat.unref();
        this.publisher.on('ready', () => announce(true));
        this.subscriber.on('close', () => { this.subscribed = false; });
        this.subscriber.on('ready', () => {
            this.subscriber.subscribe(this.channel).then(() => {
                this.subscribed = true;
                announce(true);
            }).catch(() => this.subscriber.disconnect(true));
        });
        this.subscriber.on('message', (channel, data) => {
            try {
                const { origin, users, frame, kind, id, online, join, request } = JSON.parse(data);
                if (channel !== this.channel || typeof origin !== 'string' || origin === this.origin) return;
                if (kind === 'messages') return this.journal.wake();
                if (kind === 'presence') {
                    if (typeof id === 'string' && typeof online === 'boolean') this.peers.update(origin, id, online);
                    return;
                }
                if (kind === 'ack') {
                    clearTimeout(this.pending.get(request));
                    this.pending.delete(request);
                    return;
                }
                if (!Array.isArray(users) || !users.every(id => typeof id === 'string')) return;
                if (kind === 'snapshot') {
                    this.peers.replace(origin, users);
                    if (join) announce();
                    return;
                }
                if (!events.has(frame?.type) && !signals.has(frame?.type)) return;
                if (deliver(users, frame) && request) this.send({ kind: 'ack', request });
            } catch (error) {
                this.deliveryFailures++;
                console.error('[chat relay] delivery failed', error);
            }
        });
    }

    get ready() {
        return this.subscribed && this.subscriber.status === 'ready' && this.publisher.status === 'ready';
    }

    publish(users: string[], frame: WSFrame) {
        if (!events.has(frame.type) || !users.length) return;
        if (frame.type === 'chat:new_message') {
            if (this.ready) this.send({ kind: 'messages' });
            return;
        }
        this.send({ users, frame });
    }

    presence(id: string, online: boolean) {
        if (this.ready) this.send({ kind: 'presence', id, online });
    }

    signal(id: string, frame: WSFrame, onMiss?: () => void) {
        if (!this.ready || !signals.has(frame.type)) return onMiss?.();
        // A Redis subscriber count does not tell us whether a socket received
        // the offer. Wait for a positive response from any peer gateway.
        const request = onMiss ? randomUUID() : undefined;
        if (request && onMiss) {
            const timer = setTimeout(() => {
                this.pending.delete(request);
                onMiss();
            }, 1500);
            this.pending.set(request, timer);
        }
        this.send({ users: [id], frame, request });
    }

    private send(packet: object) {
        const data = JSON.stringify({ origin: this.origin, ...packet });
        void this.publisher.publish(this.channel, data).catch(error => {
            this.publishFailures++;
            console.error('[chat relay] publish failed', error.message);
        });
    }

    close() {
        clearInterval(this.heartbeat);
        for (const timer of this.pending.values()) clearTimeout(timer);
        this.pending.clear();
        this.subscriber.disconnect();
        this.publisher.disconnect();
        return this.journal.close();
    }
}
