import {it,expect} from '@jest/globals';
import {maskedHistory} from '../src/services/maskedHistory';
import type {Message} from '../src/types';

it('exports only scoped durable text with per-export aliases and no metadata',()=>{
  const row = {chat_id:'a',sender_id:'mine',content_text:'me@example.org +91 98765-43210',created_at:'today'} as Message;
  const other = {...row,sender_id:'peer',content_text:'Call १२३४५६७८९०'};
  const skipped = [{...row,chat_id:'b'},{...row,is_deleted:true},{...row,expires_at:'2099-01-01'}];
  expect(maskedHistory(skipped,'a')).toBe('');
  expect(JSON.parse(maskedHistory([...skipped,row,other,row],'a'))).toEqual([
    {sender:'Participant 1',text:'[email] [number]'},
    {sender:'Participant 2',text:'Call [number]'},
    {sender:'Participant 1',text:'[email] [number]'},
  ]);
  expect(JSON.parse(maskedHistory([other],'a'))[0].sender).toBe('Participant 1');
});
