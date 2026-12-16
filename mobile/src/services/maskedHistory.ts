import type {Message} from '../types';

export function maskedHistory(messages: Message[], chatId:string) {
  const aliases = new Map<string,string>();
  const rows = messages.filter(m=>m.chat_id===chatId && !m.is_deleted && !m.expires_at && m.content_text)
    .map(m=>{
      if (!aliases.has(m.sender_id)) aliases.set(m.sender_id,'Participant '+(aliases.size+1));
      return {
        sender:aliases.get(m.sender_id),
        text:m.content_text!.replace(/\S+/gu, token=>token.includes('@')?'[email]':token)
          .replace(/(?:\+|\()?\p{Nd}(?:[ .()\-]*\p{Nd}){6,}/gu,'[number]'),
      };
    });
  return rows.length ? JSON.stringify(rows,null,2) : '';
}
