import {it,expect} from '@jest/globals';
import {readBoard} from '../src/services/useBoard';
function row(sender_id:string,stroke:string,t=1) {
  return {chat_id:'r',sender_id,content_text:'[Twine board v1] '+JSON.stringify(['r',t,stroke])};
}
it('merges simultaneous strokes independently of delivery order and retry',()=>{
  const a=row('a','0:1,1'), b=row('b','2:2,3'), c=row('a','3:3,4',2);
  const first=readBoard('r',[a,b,c]);
  expect(first.preview).toBe('[Twine sketch v1] 0:1,1;2:2,3;3:3,4');
  expect(readBoard('r',[c,b,a,b])).toEqual(first);
  expect(readBoard('r',[a,b,c,{...a,is_deleted:true},{...b,expires_at:'later'},
      row('d','2:401,0'),row('e','0:0,0<script>')])).toEqual(first);
  expect(readBoard('x',[{...a,chat_id:'x'}]).clock).toBe(0);
});
it('bounds the visible canvas',()=>{
  const result=readBoard('r',Array.from({length:500},(_,i)=>row('u','0:1,2',i+1)));
  expect(result.trimmed).toBe(true);
  expect(result.preview.split(';')).toHaveLength(384);
});
