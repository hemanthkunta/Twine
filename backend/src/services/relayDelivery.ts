import { ChatRelay } from './chatRelay.js';
import { PresenceService } from './presence.service.js';
import { MessageService } from './message.service.js';

export function startChatRelay(namespace: string) {
    const relay = new ChatRelay(namespace, (users, frame) => {
        // Do not republish incoming frames. Only a newly recorded delivery
        // creates a separate receipt for the sender's devices.
        const delivered = PresenceService.deliverLocal(users, frame);
        if (frame.type !== 'chat:new_message') return delivered.size > 0;
        const message = frame.payload.message;
        for (const userId of delivered) {
            if (userId === message.sender_id) continue;
            const receipt = MessageService.updateReceipt(message.id, userId, 'DELIVERED');
            if (!receipt.updated) continue;
            PresenceService.broadcastToUsers([message.sender_id], {
                type: 'chat:receipt_update',
                payload: {
                    message_id: message.id, chat_id: receipt.chat_id, user_id: userId,
                    status: 'DELIVERED', timestamp: new Date().toISOString(),
                },
                timestamp: Date.now(),
            });
        }
        return delivered.size > 0;
    }, () => PresenceService.localUsers(), (id, online) => {
        if (!PresenceService.isLocal(id)) PresenceService.notifyPresence(id, online);
    });
    PresenceService.relay = relay;
    return relay;
}
