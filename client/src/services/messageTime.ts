// SQLite datetime('now') writes UTC without a timezone. Optimistic and
// offset-aware ISO messages already carry their own timezone.
export function messageDate(value: string) {
    const raw = value.trim();
    const sqlite = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw);
    return new Date(sqlite ? raw.replace(' ', 'T') + 'Z' : raw);
}

export function formatDateHeader(value: string, now = new Date()) {
    const date = messageDate(value);
    if (!Number.isFinite(date.getTime())) return 'Unknown date';
    if (date.toDateString() === now.toDateString()) return 'Today';
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
}
