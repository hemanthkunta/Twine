import type { DatabaseSync } from 'node:sqlite';
import type { WSFrame } from '../types/protocol.js';
import { BaseService } from './base.service.js';
import { MessageService } from './message.service.js';

type Entry = { seq: number; message_id: string; origin: string };
const PAGE = 64;

// A process owns only its live sockets. New processes start at the current
// high-water mark. Reconnecting clients load older messages through history.
export class RelayJournal {
    private cursor: number;
    private running?: Promise<void>;
    private stopped = false;
    private requested = false;
    private readonly timer: NodeJS.Timeout;
    private readonly cleanup: NodeJS.Timeout;
    private failures = 0;
    private delivered = 0;

    constructor(private readonly namespace: string, private readonly origin: string,
                private readonly ready: () => boolean,
                private readonly deliver: (users: string[], frame: WSFrame) => boolean) {
        this.cursor = BaseService.queryOne<{ seq: number }>(
            'SELECT coalesce(max(seq),0) AS seq FROM relay_messages WHERE namespace=?', [namespace]
        )!.seq;
        // Poll even without a Redis wakeup: the sender may die after commit.
        this.timer = setInterval(() => this.wake(), 1000);
        this.timer.unref();
        this.cleanup = setInterval(() => {
            try {
                BaseService.execute(`DELETE FROM relay_messages WHERE seq IN (
                    SELECT seq FROM relay_messages WHERE created_at < datetime('now','-1 hour')
                    ORDER BY created_at LIMIT 5000)`, []);
            } catch (error) {
                this.failures++;
                console.error('[relay journal] cleanup failed', error);
            }
        }, 60000);
        this.cleanup.unref();
    }

    // Called inside the message transaction. Store roster row IDs, never a
    // second copy of the message. A later join cannot acquire an old event.
    record(conn: DatabaseSync, messageId: string, chatId: string) {
        conn.prepare(`INSERT INTO relay_messages(namespace, origin, message_id, members)
            SELECT ?, ?, ?, json_group_array(id) FROM chat_members WHERE chat_id = ?`)
            .run(this.namespace, this.origin, messageId, chatId);
    }

    wake() {
        if (this.stopped || !this.ready()) return;
        if (this.running) {
            this.requested = true;
            return this.running;
        }
        this.running = this.drain().catch(error => {
            this.failures++;
            console.error('[relay journal] catch-up failed', error);
        }).finally(() => { this.running = undefined; });
        return this.running;
    }

    private async drain() {
        while (!this.stopped && this.ready()) {
            this.requested = false;
            const entries = BaseService.query<Entry>(`
                SELECT seq, message_id, origin FROM relay_messages
                WHERE namespace = ? AND seq > ? AND created_at >= datetime('now','-1 hour')
                ORDER BY seq LIMIT ?`, [this.namespace, this.cursor, PAGE]);
            if (!entries.length) return;
            const remote = entries.filter(e => e.origin !== this.origin);
            const messages = await MessageService.getMessagesByIds(remote.map(e => e.message_id));
            for (const entry of entries) {
                if (this.stopped || !this.ready()) return;
                const message = messages.get(entry.message_id);
                if (message && !message.is_deleted) {
                    // Check the current roster and deletion state after async formatting.
                    const members = BaseService.query<{ user_id: string }>(`
                        SELECT cm.user_id FROM relay_messages r
                        JOIN messages m ON m.id = r.message_id
                        JOIN json_each(r.members) original
                        JOIN chat_members cm ON cm.id = original.value AND cm.chat_id = m.chat_id
                        WHERE r.seq = ? AND m.is_deleted = 0
                          AND (m.expires_at IS NULL OR m.expires_at > datetime('now'))
                          AND (cm.cleared_at IS NULL OR m.created_at > cm.cleared_at)`, [entry.seq]);
                    if (members.length && this.deliver(members.map(m => m.user_id), {
                        type: 'chat:new_message',
                        payload: { message, chat_id: message.chat_id },
                        timestamp: Date.now(),
                    })) this.delivered++;
                }
                this.cursor = entry.seq;
            }
            if (entries.length < PAGE && !this.requested) return;
            await new Promise<void>(resolve => setImmediate(resolve));
        }
    }

    metrics() {
        return `aerogram_relay_journal_errors_total ${this.failures}\naerogram_relay_journal_delivered_total ${this.delivered}\n`;
    }

    close() {
        this.stopped = true;
        clearInterval(this.timer);
        clearInterval(this.cleanup);
        return this.running;
    }
}
