import {it, expect} from 'vitest';
import {reactions} from '../src/services/reactionPack';
import {matchesReaction} from '../src/services/reactionSearch';

it('searches the bundled images by format and mood',()=>{
  expect(reactions.filter(r=>matchesReaction(r,' smile GIF ')).map(r=>r.id)).toEqual(['joy.gif']);
  expect(reactions.filter(r=>matchesReaction(r,'sticker'))).toHaveLength(6);
  expect(reactions.filter(r=>matchesReaction(r,'missing'))).toHaveLength(0);
  for(const r of reactions) {
    const bytes = atob(r.data);
    if(r.mime==='image/gif') {
      expect(bytes.startsWith('GIF89a')).toBe(true);
      expect(bytes).toContain('NETSCAPE2.0');
    } else expect(bytes.slice(1,4)).toBe('PNG');
  }
});
