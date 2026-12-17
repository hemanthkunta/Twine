import { expect, it } from 'vitest';
import { messagePreview } from '../src/services/messagePreview';

it('reserves the empty chat label for chats without a last message', () => {
    expect(messagePreview(null)).toBe('No messages yet');
    expect(messagePreview({ type: 'VIDEO', content_text: '', media_metadata: { video_note: true } })).toBe('Video note');
    expect(messagePreview({ type: 'VIDEO', content_text: ' ' })).toBe('Video');
    expect(messagePreview({ type: 'FILE', content_text: 'Notes' })).toBe('Notes');
    expect(messagePreview({ type: 'POLL', content_text: '' })).toBe('Poll');
});
