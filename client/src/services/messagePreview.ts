import type { Message, MessageType } from '../types';

const labels: Record<MessageType, string> = {
    TEXT: 'Message',
    IMAGE: '📷 Photo',
    VIDEO: 'Video',
    AUDIO: 'Audio',
    VOICE: '🎙️ Voice message',
    FILE: 'File',
    SYSTEM: 'System message',
    LOCATION: 'Location',
    POLL: 'Poll',
};

export function messagePreview(message?: Pick<Message, 'type' | 'content_text' | 'media_metadata'> | null) {
    if (!message) return 'No messages yet';
    if (message.content_text?.trim()) return message.content_text;
    if (message.type === 'VIDEO' && message.media_metadata?.video_note) return 'Video note';
    return labels[message.type] ?? 'Message';
}
