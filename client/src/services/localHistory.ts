import type { Message } from '../types/index';

export function localHistory(messages: Message[], chatId: string, query = '', now = Date.now()) {
    const needle = query.trim().toLowerCase();
    return messages.filter(m => m.chat_id === chatId && !m.is_deleted &&
        (!m.expires_at || Date.parse(m.expires_at) > now) &&
        m.content_text && m.content_text.toLowerCase().includes(needle));
}

export function exportRows(messages: Message[], chatId: string) {
    return localHistory(messages, chatId).filter(m => !m.expires_at).map(m => ({
        sender: m.sender_id, sent: m.created_at, text: m.content_text,
    }));
}

export function maskedRows(messages: Message[], chatId: string) {
    const aliases = new Map<string, string>();
    return exportRows(messages, chatId).map(({sender, text}) => {
        if (!aliases.has(sender)) aliases.set(sender, 'Participant ' + (aliases.size + 1));
        // Omit timestamps and mask common contact formats. Free text can still identify people.
        return {
            sender: aliases.get(sender),
            text: text.replace(/\S+/gu, token => token.includes('@') ? '[email]' : token)
                .replace(/(?:\+|\()?\p{Nd}(?:[ .()\-]*\p{Nd}){6,}/gu, '[number]'),
        };
    });
}

export function downloadHistory(messages: Message[], chatId: string, masked = false) {
    const rows = masked ? maskedRows(messages, chatId) : exportRows(messages, chatId);
    const file = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = (masked ? 'twine-masked-' : 'twine-chat-') + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
