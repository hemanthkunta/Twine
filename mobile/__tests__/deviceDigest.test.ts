import { it, expect } from '@jest/globals';
import { deviceDigest } from '../src/services/deviceDigest';

const row = (content_text: string) => ({chat_id:'team',sender_id:'peer',content_text});
it('extracts decisions and requests only from readable in-scope permanent messages', () => {
  const digest = deviceDigest([
    {...row('private'),chat_id:'another'}, {...row('removed'),is_deleted:true},
    {...row('temporary'),expires_at:'2100-01-01'}, row('[Unable to decrypt]'),
    row('Meeting confirmed for tomorrow'), row('Please send the agenda'), row('Please send the agenda'),
  ], 'team', 'me');
  expect(digest.keyPoints).toEqual(['Meeting confirmed for tomorrow']);
  expect(digest.actionItems).toEqual(['Please send the agenda']);
  expect(digest.replies).toContain('When do you need it?');
});
it('limits the window and avoids suggesting replies to yourself', () => {
  const result = deviceDigest([row('old'), ...Array.from({length:100},()=>row('Thanks'))], 'team','peer');
  expect(result.keyPoints).toEqual(['Thanks']);
  expect(result.replies).toEqual([]);
});
