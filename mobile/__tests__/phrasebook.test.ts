import {it,expect} from '@jest/globals';
import {translatedHighlights} from '../src/services/phrasebook';
import {deviceDigest} from '../src/services/deviceDigest';

it('translates English, Hindi and Telugu phrases without exposing excluded rows',()=>{
  const row = (content_text:string)=>({chat_id:'c',sender_id:'a',content_text});
  const digest = deviceDigest([
    {...row('No'),is_deleted:true}, {...row('Yes'),expires_at:'2099-01-01'},
    {...row('Good morning'),chat_id:'other'}, row('Do not say hello'),
    row('Please call me.'),row('ధన్యవాదాలు'),row('नमस्ते!'),
  ],'c','b');
  const result = translatedHighlights(digest);
  expect(result.split('\n\n')).toHaveLength(3);
  expect(result).toContain('English · Hello');
  expect(result).toContain('తెలుగు · నమస్కారం');
  expect(result).toContain('English · Thank you');
  expect(result).toContain('हिन्दी · कृपया मुझे फ़ोन करें');
  expect(translatedHighlights(deviceDigest([row('Not okay')],'c','b'))).toContain('No matching');
});
