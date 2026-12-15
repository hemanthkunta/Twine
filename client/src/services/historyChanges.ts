import type { Message } from '../types';

// SQLite timestamps have second resolution. A send can be committed after
// the history query and still tie the last row in the response.
export class HistoryChanges {
    private live = new Set<string>();
    private revisions = new Map<string, Message | null>();

    constructor(readonly chatId: string) {}

    delivered(chatId: string, id: string) {
        if (chatId === this.chatId) this.live.add(id);
    }

    edited(message: Message) {
        if (message.chat_id === this.chatId && this.revisions.get(message.id) !== null) {
            this.revisions.set(message.id, message);
        }
    }

    deleted(chatId: string, id: string) {
        if (chatId === this.chatId) this.revisions.set(id, null);
    }

    reconcile(rows: Message[]) {
        return rows.flatMap(row => {
            const revision = this.revisions.get(row.id);
            return revision === null ? [] : [revision ?? row];
        });
    }

    keep(row: Message) {
        return this.live.has(row.id) && this.revisions.get(row.id) !== null;
    }
}
