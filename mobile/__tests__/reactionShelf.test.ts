import {it, expect} from '@jest/globals';
import {reactionShelf} from '../src/services/reactionShelf';
import {reactions} from '../src/services/reactionPack';

it('isolates favorite and recent picks by account and filters each collection',()=>{
  const a = reactionShelf('alice');
  a.toggle('joy.gif');
  expect(reactionShelf('alice').list('Favorites','smile GIF').map(r=>r.id)).toEqual(['joy.gif']);
  reactions.forEach(r=>a.select(r.id));
  a.select('joy.gif');
  a.select('joy.gif');
  const ids = a.list('Recent','').map(r=>r.id);
  expect(ids[0]).toBe('joy.gif');
  expect(new Set(ids).size).toBe(6);
  expect(ids.length).toBe(6);
  expect(reactionShelf('bob').list('Recent','')).toEqual([]);
  expect(reactionShelf('bob').list('Favorites','')).toEqual([]);
  a.toggle('joy.gif');
  expect(a.list('Favorites','')).toEqual([]);
});
