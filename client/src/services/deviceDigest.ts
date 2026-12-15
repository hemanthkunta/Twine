// Kept identical in the two client builds. No storage, network or model dependencies.
type Row = {
  chat_id: string; sender_id: string; content_text?: string | null;
  is_deleted?: boolean | number; expires_at?: string | null; type?: string;
};
const request = /\b(?:please|could you|can you|remember to|need to|due by|deadline|todo|follow up)\b/i;
const decision = /\b(?:agreed|decided|confirmed|approved|cancelled|scheduled|rescheduled|tomorrow|today|tonight)\b|\d{1,2}:\d{2}/i;

function replies(text: string) {
  if (/\b(?:thanks|thank you|thx)\b/i.test(text)) return ["You're welcome!", 'Happy to help.'];
  if (/\b(?:meet|available|free|schedule|call)\b/i.test(text)) return ['What time works for you?', 'Let me check my schedule.'];
  if (request.test(text)) return ["I'll take a look.", 'When do you need it?'];
  if (text.includes('?')) return ['Let me check.', 'Could you clarify?'];
  if (/^(?:hi|hey|hello)\b/i.test(text)) return ['Hey!', 'How are you?'];
  return ['Got it.', 'Thanks for the update.'];
}

export function deviceDigest(rows: readonly Row[], chat: string, viewer: string) {
  const recent = rows.slice(-100).filter(row => row.chat_id === chat && !row.is_deleted &&
    !row.expires_at && (!row.type || row.type === 'TEXT') && row.content_text?.trim() &&
    !/^\[(Encrypted|Unable|Untrusted|No envelope)/i.test(row.content_text.trim()));
  const last = recent[recent.length - 1];
  const unique = new Set<string>();
  const lines = recent.map(row => row.content_text!.trim().replace(/\s+/g,' ')).reverse()
    .filter(line => {
      const key = line.toLowerCase();
      if (unique.has(key)) return false;
      unique.add(key);
      return true;
    });
  const excerpt = (s: string) => s.length > 200 ? Array.from(s).slice(0,197).join('') + '…' : s;
  const tasks = lines.filter(line => request.test(line)).slice(0,4);
  const highlights = lines.map((line,index) => ({line,index,
    score: (decision.test(line) ? 6 : 0) + (line.includes('?') ? 2 : 0) + Math.min(3,line.length / 25)
  })).filter(item => !tasks.includes(item.line))
    .sort((a,b) => b.score - a.score || a.index - b.index).slice(0,4).sort((a,b) => b.index - a.index);
  return {
    summary: last ? 'Latest · ' + excerpt(last.content_text!.trim()) : 'No eligible messages opened here yet.',
    keyPoints: highlights.map(item => excerpt(item.line)),
    actionItems: tasks.reverse().map(excerpt),
    replies: last && viewer && last.sender_id !== viewer ? replies(last.content_text!) : [],
  };
}
export type DeviceDigest = ReturnType<typeof deviceDigest>;
