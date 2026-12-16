import {it, expect} from 'vitest';
import {reactions} from '../src/services/reactionPack';
import {matchesReaction} from '../src/services/reactionSearch';
import {reactionShelf} from '../src/services/reactionShelf';

it('filters favorites and recent selections separately per account',()=>{
  const a = reactionShelf('alice');
  a.toggle('joy.gif');
  expect(reactionShelf('alice').list('Favorites','smile')).toHaveLength(1);
  expect(a.list('Favorites','sticker')).toHaveLength(0);
  for (const r of reactions) a.select(r.id);
  a.select('joy.gif');
  a.select('joy.gif');
  expect(a.list('Recent','')).toHaveLength(6);
  expect(a.list('Recent','')[0].id).toBe('joy.gif');
  expect(reactionShelf('bob').list('Recent','')).toHaveLength(0);
  expect(reactionShelf('bob').saved('joy.gif')).toBe(false);
  a.toggle('joy.gif');
  expect(a.saved('joy.gif')).toBe(false);
});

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
