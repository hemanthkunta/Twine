import { expect, it } from 'vitest';
import type { Message } from '../src/types/index';
import { localHistory, exportRows, maskedRows } from '../src/services/localHistory';

it('masks contact details, omits timestamps and assigns aliases within each export', () => {
    const row = { chat_id:'a', sender_id:'user1', created_at:'yesterday',
        content_text:'Contact me+work@example.org or +91 98765-43210' } as Message;
    const peer = { ...row, sender_id:'user2', content_text:'Call (555) 123-4567 or १२३४५६७८९०' };
    expect(maskedRows([row, peer, row, { ...peer, is_deleted:true }, { ...peer, chat_id:'b' },
        {...peer, expires_at:new Date(Date.now()+60000).toISOString()}], 'a')).toEqual([
        { sender:'Participant 1', text:'Contact [email] or [number]' },
        { sender:'Participant 2', text:'Call [number] or [number]' },
        { sender:'Participant 1', text:'Contact [email] or [number]' },
    ]);
    expect(maskedRows([peer], 'a')[0].sender).toBe('Participant 1');
});

it('keeps local results in scope and excludes disappearing text and protocol data from export', () => {
    const row = { chat_id: 'a', content_text: 'Tea', sender_id: 'me', created_at: 'today', ciphertext_payload: 'opaque' } as Message;
    const rows = [row, { ...row, chat_id: 'b' }, { ...row, is_deleted: true },
        { ...row, expires_at: new Date(1).toISOString() },
        { ...row, expires_at: new Date(Date.now() + 60000).toISOString() }];
    expect(localHistory(rows, 'a', ' TEA ')).toHaveLength(2);
    expect(exportRows(rows, 'a')).toEqual([{ sender: 'me', sent: 'today', text: 'Tea' }]);
});
