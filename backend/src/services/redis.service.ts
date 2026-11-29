import { Redis } from 'ioredis';
import { config } from '../config/index.js';
import { Poll } from '../types/protocol.js';
import { getLogger } from './logger.service.js';

const logger = getLogger();

export class RedisService {
    private static instance: RedisService;
    private redis: Redis | null = null;
    private isConnected = false;
    private fallbackPolls: Map<string, Poll> = new Map();
    private fallbackViews: Map<string, number> = new Map();

    private constructor() {
        this.initializeRedis();
    }

    private initializeRedis() {
        try {
            this.redis = new Redis({
                host: config.redisHost || 'localhost',
                port: config.redisPort || 6379,
                password: config.redisPassword || undefined,
                db: config.redisDb || 0,
                connectTimeout: 1000,
                maxRetriesPerRequest: 1,
                enableOfflineQueue: false,
                // Redis is optional outside the production Compose stack. Do not keep a
                // process alive forever when it is unavailable; callers fall back to
                // the in-memory store after this bounded connection attempt window.
                retryStrategy: (attempt) => {
                    if (attempt > 3) {
                        logger.warn(
                            { attempts: attempt },
                            'Redis remained unavailable; retrying has been stopped'
                        );
                        return null;
                    }
                    return Math.min(attempt * 200, 1000);
                },
            });

            this.redis.on('error', (err) => {
                logger.warn(
                    { error: err instanceof Error ? err.message : String(err) },
                    'Redis connection error, falling back to in-memory storage'
                );
                this.isConnected = false;
            });

            this.redis.on('connect', () => {
                logger.info('Connected to Redis');
                this.isConnected = true;
            });

            this.redis.on('close', () => {
                this.isConnected = false;
            });

            this.redis.on('reconnecting', () => {
                this.isConnected = false;
            });
        } catch (err) {
            console.warn(
                'Failed to initialize Redis, falling back to in-memory storage:',
                err instanceof Error ? err.message : String(err)
            );
            this.isConnected = false;
        }
    }

    static getInstance(): RedisService {
        if (!RedisService.instance) {
            RedisService.instance = new RedisService();
        }
        return RedisService.instance;
    }

    static async shutdown(): Promise<void> {
        if (RedisService.instance) {
            await RedisService.instance.disconnect();
        }
    }

    // Polls operations
    async setPoll(pollId: string, poll: Poll): Promise<void> {
        if (this.isConnected && this.redis) {
            try {
                await this.redis.set(`poll:${pollId}`, JSON.stringify(poll));
                return;
            } catch (err) {
                console.warn(
                    'Failed to set poll in Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }
        // Fallback to in-memory storage
        this.fallbackPolls.set(pollId, poll);
    }

    async getPoll(pollId: string): Promise<Poll | null> {
        if (this.isConnected && this.redis) {
            try {
                const data = await this.redis.get(`poll:${pollId}`);
                if (data) {
                    return JSON.parse(data);
                }
            } catch (err) {
                console.warn(
                    'Failed to get poll from Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }
        // Fallback to in-memory storage
        return this.fallbackPolls.get(pollId) || null;
    }

    async deletePoll(pollId: string): Promise<void> {
        if (this.isConnected && this.redis) {
            try {
                await this.redis.del(`poll:${pollId}`);
                return;
            } catch (err) {
                console.warn(
                    'Failed to delete poll from Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }
        // Fallback to in-memory storage
        this.fallbackPolls.delete(pollId);
    }

    // Views operations
    async incrementViews(messageId: string): Promise<number> {
        if (this.isConnected && this.redis) {
            try {
                return await this.redis.incr(`views:${messageId}`);
            } catch (err) {
                console.warn(
                    'Failed to increment views in Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }
        // Fallback to in-memory storage
        const current = this.fallbackViews.get(messageId) || 0;
        const updated = current + 1;
        this.fallbackViews.set(messageId, updated);
        return updated;
    }

    /**
     * Raise the view counter of many messages in one round trip.
     *
     * Reading a chat can mark dozens of messages as read at once; a pipeline
     * keeps that to a single request instead of one request per message.
     *
     * Returns the sum of the counters after the increment.
     */
    async incrementViewsBatch(messageIds: string[]): Promise<number> {
        if (messageIds.length === 0) return 0;

        if (this.isConnected && this.redis) {
            try {
                const pipeline = this.redis.pipeline();
                for (const id of messageIds) {
                    pipeline.incr(`views:${id}`);
                }
                const results = await pipeline.exec();
                let total = 0;
                for (const entry of results ?? []) {
                    const [error, value] = entry;
                    if (!error && typeof value === 'number') total += value;
                }
                return total;
            } catch (err) {
                console.warn(
                    'Failed to increment views in Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }

        // Fallback to in-memory storage
        let total = 0;
        for (const id of messageIds) {
            const updated = (this.fallbackViews.get(id) || 0) + 1;
            this.fallbackViews.set(id, updated);
            total += updated;
        }
        return total;
    }

    async getViews(messageId: string): Promise<number> {
        if (this.isConnected && this.redis) {
            try {
                const views = await this.redis.get(`views:${messageId}`);
                return views ? parseInt(views, 10) : 0;
            } catch (err) {
                console.warn(
                    'Failed to get views from Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }
        // Fallback to in-memory storage
        return this.fallbackViews.get(messageId) || 0;
    }

    /**
     * Fetch many view counters in a single round trip.
     *
     * The chat list formats two messages per chat, so reading the counters one
     * at a time turned a single `GET /api/chats` into hundreds of sequential
     * Redis round trips.
     */
    async getViewsBatch(messageIds: string[]): Promise<Map<string, number>> {
        const views = new Map<string, number>();
        if (messageIds.length === 0) return views;

        if (this.isConnected && this.redis) {
            try {
                const values = await this.redis.mget(
                    ...messageIds.map((id) => `views:${id}`)
                );
                messageIds.forEach((id, index) => {
                    const raw = values[index];
                    views.set(id, raw ? parseInt(raw, 10) : 0);
                });
                return views;
            } catch (err) {
                console.warn(
                    'Failed to get views from Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }

        // Fallback to in-memory storage
        for (const id of messageIds) {
            views.set(id, this.fallbackViews.get(id) || 0);
        }
        return views;
    }

    async setViews(messageId: string, views: number): Promise<void> {
        if (this.isConnected && this.redis) {
            try {
                await this.redis.set(`views:${messageId}`, views.toString());
                return;
            } catch (err) {
                console.warn(
                    'Failed to set views in Redis, using fallback:',
                    err instanceof Error ? err.message : String(err)
                );
                this.isConnected = false;
            }
        }
        // Fallback to in-memory storage
        this.fallbackViews.set(messageId, views);
    }

    // Close connection
    async disconnect(): Promise<void> {
        if (this.redis) {
            this.redis.disconnect();
            this.redis = null;
        }
        this.isConnected = false;
    }

    // For testing - check if using fallback
    isUsingFallback(): boolean {
        return !this.isConnected;
    }
}
