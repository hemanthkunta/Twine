import { expect, it } from 'vitest';
import type { Message } from '../src/types';
import { HistoryChanges } from '../src/services/historyChanges';

const row=(id:string,body:string) => ({
    id,chat_id:'chat',created_at:'2026-12-15 01:00:00',content_text:body
} as Message);

it('retains a confirmed outgoing or live incoming message tied with a delayed history page',()=>{
    const pending=new HistoryChanges('chat');
    const page=[row('system','Group created')];
    const outgoing=row('confirmed','first');
    const incoming=row('incoming','second');
    pending.delivered('chat',outgoing.id);
    pending.delivered('chat',incoming.id);
    pending.delivered('elsewhere','foreign');
    expect(outgoing.created_at).toBe(page[0].created_at);
    expect([outgoing,incoming,row('foreign','other'),row('cached','old')].filter(m=>pending.keep(m)))
        .toEqual([outgoing,incoming]);
});

it('does not undo a live revision or resurrect a deletion when a stale page resolves',()=>{
    const pending=new HistoryChanges('chat');
    const revised=row('a','after');
    pending.edited(revised);
    pending.delivered('chat','b');
    pending.deleted('chat','b');
    pending.edited(row('b','late decrypt'));
    pending.deleted('other','a');
    expect(pending.reconcile([row('a','before'),row('b','removed')])).toEqual([revised]);
    expect(pending.keep(row('b','removed'))).toBe(false);
});
