import { expect, it } from 'vitest';
import type { Message } from '../src/types/index';
import { localHistory, exportRows } from '../src/services/localHistory';

it('keeps local results in scope and excludes disappearing text and protocol data from export', () => {
    const row = { chat_id: 'a', content_text: 'Tea', sender_id: 'me', created_at: 'today', ciphertext_payload: 'opaque' } as Message;
    const rows = [row, { ...row, chat_id: 'b' }, { ...row, is_deleted: true },
        { ...row, expires_at: new Date(1).toISOString() },
        { ...row, expires_at: new Date(Date.now() + 60000).toISOString() }];
    expect(localHistory(rows, 'a', ' TEA ')).toHaveLength(2);
    expect(exportRows(rows, 'a')).toEqual([{ sender: 'me', sent: 'today', text: 'Tea' }]);
});
